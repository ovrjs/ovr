import { type Context as ContextType, RequestState } from "../context/index.js";
import { Cache, Codec, Time } from "../util/index.js";
import type { Auth } from "./index.js";
import { Issue } from "./issue.js";
import type { Storage } from "./storage.js";
import { Token } from "./token.js";

export namespace State {
	/** Session persistence and signing configuration used by internal request state. */
	export type Options = Pick<
		Auth.Options,
		"secret" | "origin" | "idle" | "lifetime"
	> &
		Pick<Storage, "challenges" | "sessions">;
	/** Internal capabilities needed for request-local authentication state. */
	export type Context = Pick<Auth.Context, "url" | "cookie" | "res">;
}

/** Internal authentication state for exactly one service and request. */
export class State {
	/** Cookie holding the signed session ID */
	static readonly #cookie = "__Host-auth-session";

	/** Cookie binding a ceremony to the browser that started it */
	static readonly #binding = "__Host-auth-browser";

	/** Cookie holding the path to return to after signing in */
	static readonly #return = "__Host-auth-return";

	/** Request context */
	readonly #c: State.Context;

	/** The browser's binding, once read or created */
	#browser: string | undefined;

	/** The session, read once for the request */
	#session: Promise<Auth.Session | null> | undefined;

	/** Whether the session's user allows an agent with a passkey, once read */
	#passkey: boolean | undefined;

	/** Normalized authentication configuration. */
	readonly options;

	/**
	 * Create authentication helpers for the current request.
	 *
	 * @param c Request context
	 * @param options Session and signing configuration
	 */
	constructor(c: State.Context, options: State.Options) {
		this.#c = c;
		const lifetime = options.lifetime ?? 30 * Time.day;
		this.options = {
			...options,
			lifetime,
			// a session never outlives its lifetime, however recently it was used
			idle: Math.min(options.idle ?? Time.week, lifetime),
		};
	}

	/**
	 * A request that carries a session cookie gets a response no cache
	 * stores, before its route runs. The session can then be read at any
	 * time: a component that reads it once the page is streaming is too late
	 * to set a header. Nothing is looked up, and a route that sets its own
	 * `Cache-Control` afterward still decides.
	 *
	 * @param c Request context
	 * @param origin Auth's origin, the only one the cookie is sent to
	 */
	static carried(
		c: Pick<State.Context, "url" | "cookie" | "res">,
		origin: string,
	) {
		if (c.url.origin === origin && c.cookie.get(State.#cookie))
			Cache.noStore(c.res.headers);
	}

	/**
	 * A request on another host has no session there, its cookies are bound to
	 * Auth's origin, and passkeys cannot be used on it.
	 *
	 * @throws When the request is not on Auth's origin
	 */
	#origin() {
		if (this.#c.url.origin !== this.options.origin)
			throw new Error(
				`Auth serves ${this.options.origin}, this request is for ${this.#c.url.origin}`,
			);
	}

	/**
	 * Read a browser binding; create it only while preparing a form in the handler.
	 *
	 * @param create Create one if the browser has none
	 * @returns The binding, if there is one
	 */
	browser(create = false) {
		if (create) this.#origin();
		this.#browser ??= this.#c.cookie.get(State.#binding);
		if (!this.#browser && create) {
			this.#browser = crypto.randomUUID();
			this.#set(State.#binding, this.#browser);
		}
		return this.#browser;
	}

	/**
	 * Set one of Auth's cookies, which only its origin's server reads.
	 *
	 * @param name Cookie name
	 * @param value Cookie value
	 * @param options How long it lasts, a browser session without it
	 */
	#set(name: string, value: string, options?: { maxAge: number }) {
		this.#c.cookie.set(name, value, {
			secure: true,
			httpOnly: true,
			sameSite: "Lax",
			...options,
		});
	}

	/** Expire the session cookie, which is invalid or for an ended session */
	#clear() {
		Cache.noStore(this.#c.res.headers);
		this.#set(State.#cookie, "", { maxAge: 0 });
	}

	/** @returns The session the request carries, `null` without a valid one */
	async #read() {
		// an agent's tool call, authorized by its token
		const { req } = this.#c as Partial<Pick<ContextType, "req">>;
		const call = req && RequestState.agent.get(req);
		if (call?.session) return call.session as Auth.Session;

		// nobody is signed in on another host, its session cookie is not sent there
		if (this.#c.url.origin !== this.options.origin) return null;

		Cache.noStore(this.#c.res.headers);
		const cookie = this.#c.cookie.get(State.#cookie);
		if (!cookie) return null;
		let id: string;
		try {
			id = await Token.open(this.options.secret, "session", cookie);
		} catch (error) {
			if (!(error instanceof Issue)) throw error;
			this.#clear();
			return null;
		}
		// storage failures must propagate, rather than appear to be successful logouts
		const session = await this.options.sessions.get(id);
		const now = Date.now();
		if (
			session?.id === id &&
			session.expiration > now &&
			session.started + this.options.lifetime > now
		) {
			this.#passkey = session.passkey;
			return this.#renew(session, now);
		}
		this.#clear();
		return null;
	}

	/**
	 * Extend a session that is being used, up to its lifetime. Only the record
	 * changes: the cookie lasts the whole lifetime, so a renewal sets no header
	 * and works after the response has started streaming.
	 *
	 * @param session Valid stored session
	 * @param now Current time
	 * @returns The session with its current expiration
	 */
	async #renew(session: Storage.Session, now: number): Promise<Auth.Session> {
		const { idle, lifetime } = this.options;
		let { expiration } = session;
		const later = Math.min(now + idle, session.started + lifetime);
		// at most once a day, or each half of a shorter idle timeout
		const renewed = expiration - idle;
		if (now - renewed >= Math.min(Time.day, idle / 2) && later > expiration) {
			await this.options.sessions.renew(session.id, later);
			expiration = later;
		}
		return {
			id: session.id,
			user: session.user,
			expiration,
			started: session.started,
		};
	}

	/** Read a non-expired, non-revoked session, renewing it while it is used. */
	session() {
		return (this.#session ??= this.#read());
	}

	/**
	 * @returns `true` when `auth.login` started the session with
	 * `passkey: false`, so its user allows an agent without one
	 */
	async passkeyless() {
		await this.session();
		return this.#passkey === false;
	}

	/**
	 * @param within Milliseconds
	 * @returns `true` when the person signed in that recently, in this
	 * browser: what a session taken over later cannot say
	 */
	async recent(within: number) {
		const started = (await this.session())?.started;
		return started !== undefined && Date.now() - started <= within;
	}

	/**
	 * Return to a local path after the next login, such as an agent's
	 * authorization request, or the page that sent the user to log in. Any
	 * other path is ignored.
	 *
	 * @param path Local path with its query
	 */
	remember(path: string) {
		this.#origin();
		if (!State.#local(path)) return;
		this.#set(State.#return, path, {
			maxAge: Math.floor((15 * Time.minute) / Time.second),
		});
	}

	/**
	 * @param fallback Destination without a remembered path
	 * @returns The remembered path, cleared, or the fallback
	 */
	resume(fallback: string) {
		this.#origin();
		const path = this.#c.cookie.get(State.#return);
		if (!path) return fallback;

		this.#set(State.#return, "", { maxAge: 0 });

		return State.#local(path) ? path : fallback;
	}

	/**
	 * @param path Path from a request or a cookie
	 * @returns `true` for a path of this origin, which a browser cannot read as
	 * another host, short enough for a cookie
	 */
	static #local(path: string) {
		if (
			!path.startsWith("/") ||
			path.startsWith("//") ||
			path.includes("\\") ||
			path.length > 2048
		)
			return false;

		// as a browser reads it: it drops tabs and new lines, so `/\t/host` is
		// `//host`, another site
		const base = "https://local.invalid";
		try {
			return new URL(path, base).origin === base;
		} catch {
			return false;
		}
	}

	/**
	 * Replace the current session and issue a new signed, secure cookie.
	 *
	 * @param user ID of the user who signed in
	 * @param passkey `false` lets the user allow an agent without a passkey
	 * @param credential ID of the passkey they signed in with, if they did
	 * @throws {Issue} When the passkey was removed meanwhile
	 */
	async login(user: string, passkey = true, credential?: string) {
		this.#origin();
		if (!user.trim() || Codec.encode(user).length > 1024)
			throw new TypeError("Auth user ID must contain 1 to 1024 UTF-8 bytes");
		const previous = await this.session();
		if (previous) await this.options.sessions.delete(previous.id);
		const now = Date.now();
		const session = {
			id: crypto.randomUUID(),
			user,
			expiration: now + this.options.idle,
			started: now,
		};
		await this.options.sessions.set(
			session.id,
			{ ...session, passkey },
			credential,
		);
		this.#passkey = passkey;
		this.#set(
			State.#cookie,
			await Token.seal(this.options.secret, "session", session.id),
			// renewals only change the record, so the cookie covers the lifetime
			{ maxAge: Math.floor(this.options.lifetime / Time.second) },
		);
		this.#session = Promise.resolve(session);
		return session;
	}

	/** Revoke the current session and expire its cookie. Always await this method. */
	async logout() {
		this.#origin();
		const session = await this.session();
		if (session) await this.options.sessions.delete(session.id);
		this.#clear();
		this.#session = Promise.resolve(null);
		this.#passkey = undefined;
	}
}
