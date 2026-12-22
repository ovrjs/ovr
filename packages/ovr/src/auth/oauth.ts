import { Protocol } from "../app/index.js";
import type { Context } from "../context/index.js";
import { Field } from "../form/index.js";
import { jsx } from "../jsx/index.js";
import { IP, Limiter } from "../limiter/index.js";
import type { Middleware } from "../middleware/index.js";
import { Route, Routing } from "../route/index.js";
import { Cache, Codec, Header, Time } from "../util/index.js";
import type { Auth } from "./index.js";
import { Issue } from "./issue.js";
import { Metadata } from "./metadata.js";
import { Passkey } from "./passkey.js";
import type { State } from "./state.js";
import { Storage } from "./storage.js";
import { Token } from "./token.js";

/** Authorization request waiting for the user's approval */
type Pending = {
	readonly client: string;
	readonly name: string;
	readonly redirect: string;
	/** The request named `redirect`, so the code exchange must name it too */
	readonly named: boolean;
	readonly challenge: string;
	readonly resource: string;
	readonly state: string | null;
	readonly user: string;
	readonly expiration: number;
};

/** Agent from its client ID metadata document */
type Client = {
	readonly id: string;
	readonly name: string;
	readonly redirects: readonly string[];
};

/** Authorization endpoints for agents. */
export class OAuth {
	/** OAuth endpoint paths */
	static readonly #paths = {
		metadata: "/.well-known/oauth-authorization-server",
		authorize: "/oauth/authorize",
		approve: "/oauth/approve",
		deny: "/oauth/deny",
		prompt: "/_passkey/options/approve",
		token: "/oauth/token",
	} as const;

	/** Lifetimes */
	static readonly lifetime = {
		consent: 10 * Time.minute,
		code: Time.minute,
		access: Time.hour,
		refresh: 30 * Time.day,
	};

	/** Largest request body */
	static readonly #limit = 16 * 1024;

	/** Client ID metadata document downloads */
	static readonly #downloads = {
		/** Downloads at once, per instance */
		concurrent: 16,
		/** Downloads at once for one client IP, per instance */
		each: 2,
		/** How long a client ID without a document is remembered */
		missing: Time.minute,
		/** Agents kept after they are found, per instance */
		cached: 1000,
		/** How long a found agent is kept */
		lifetime: 5 * Time.minute,
		/**
		 * How long a found agent's document is used when a new download is
		 * refused or fails for now, short since its redirects could have changed
		 */
		stale: Time.hour,
	};

	/**
	 * OAuth 2.1 authorization server for agents. The user signs in with a passkey
	 * and approves the agent on the app's consent page; the agent receives tokens.
	 *
	 * @param options Auth options
	 * @param storage Auth storage
	 * @param state Request state
	 * @param resources MCP endpoints' URLs, the resources tokens are issued for
	 * @returns Endpoints, the consent form, and bearer token verification
	 */
	static mount(
		options: Auth.Options<any>,
		storage: Storage,
		state: (c: State.Context) => State,
		resources: ReadonlySet<string>,
	) {
		const { origin } = options;
		const page = options.page ?? "/login";
		const consent = options.consent ?? "/connect";

		/**
		 * @param name Name of the limit, for this origin
		 * @param limit Requests a minute
		 * @param key What the limit counts, the client IP by default
		 * @returns The limit, shared by every instance through the database
		 */
		const minute = (
			name: string,
			limit: number,
			key?: Pick<Limiter.Options, "key">,
		) =>
			new Limiter(`auth:${name}:${origin}`, {
				limit,
				interval: Time.minute,
				database: options.database,
				...key,
			});

		const limiter = minute("tokens", 60);

		/** Authorization requests, by IP, each can download a document */
		const authorizations = minute("authorize", 30);

		/**
		 * Downloads from each document host by each client IP, so one client
		 * cannot spend a host's downloads for everyone
		 */
		const hosts = minute("metadata", 10);

		/** Downloads from each document host in all, so the server cannot flood one */
		const ceiling = minute("metadata-hosts", 300, { key: () => "hosts" });

		/** Agents found recently, by client ID */
		const found = new Map<
			string,
			{ client: Client; expiration: number; stale: number }
		>();

		/** Client IDs without a valid document, until when, by client ID */
		const missing = new Map<string, number>();

		/**
		 * @param map Agents found, or client IDs without a document
		 * @param id Client ID
		 * @param value What is known about it
		 */
		const remember = <T>(map: Map<string, T>, id: string, value: T) => {
			// the oldest is forgotten first
			if (map.size >= OAuth.#downloads.cached)
				map.delete(map.keys().next().value!);
			map.set(id, value);
		};

		/** Downloads in progress, by client ID */
		const pending = new Map<string, Promise<Client | null | undefined>>();

		/** Downloads in progress, by client IP, so one cannot take every slot */
		const active = new Map<string, number>();

		/**
		 * Finds an agent, downloading its document at most once at a time.
		 *
		 * @param c Request context
		 * @param id Client ID
		 * @returns The agent, `undefined` if it is unknown, or `null` if downloads are limited or failing for now
		 */
		const agent = async (c: Context, id: string | null) => {
			const url = id ? OAuth.#identify(id) : undefined;
			if (!id || !url) return;

			const now = Date.now();
			let known = found.get(id);
			if (known) {
				if (known.expiration > now) return known.client;
				if (known.stale <= now) {
					found.delete(id);
					known = undefined;
				}
			}
			if ((missing.get(id) ?? 0) > now) return;
			missing.delete(id);

			// a download refused or failing for now serves an agent found before
			// from its last document, so floods of other client IDs or a passing
			// outage cannot lock it out
			const refused = () => known?.client ?? null;

			let download = pending.get(id);
			if (!download) {
				// a client's network, so rotating IPv6 addresses do not add slots
				const ip = IP.network(c.ip) ?? "";
				const slots = () =>
					pending.size < OAuth.#downloads.concurrent &&
					(active.get(ip) ?? 0) < OAuth.#downloads.each;
				if (!slots()) return refused();

				// each request's own share, before it starts a download others may
				// join, so one client's refusal is never another's
				if ((await hosts.check(c, url.host)) !== true) return refused();

				download = pending.get(id);
				if (!download) {
					if (!slots()) return refused();
					active.set(ip, (active.get(ip) ?? 0) + 1);

					download = (async () => {
						if ((await ceiling.check(c, url.host)) !== true) return null;

						const client = await OAuth.#find(id, url, options.fetch);
						// a failure that may pass keeps what is known, and is not remembered
						if (client === null) return null;

						// a found agent is added again as the newest, or forgotten
						found.delete(id);
						const now = Date.now();
						if (client)
							remember(found, id, {
								client,
								expiration: now + OAuth.#downloads.lifetime,
								stale: now + OAuth.#downloads.stale,
							});
						else remember(missing, id, now + OAuth.#downloads.missing);
						return client;
					})().finally(() => {
						pending.delete(id);
						const left = (active.get(ip) ?? 1) - 1;
						if (left) active.set(ip, left);
						else active.delete(ip);
					});

					pending.set(id, download);
				}
			}

			const client = await download;
			return client === null ? refused() : client;
		};

		/** Public endpoints that browser-based agents call from their own origin */
		const cors: Middleware = async (c, next) => {
			Cache.noStore(c.res.headers);
			c.res.headers.set("access-control-allow-origin", "*");
			c.res.headers.set(
				"access-control-allow-headers",
				"authorization, content-type, mcp-protocol-version",
			);
			c.res.headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
			if (c.req.method === "OPTIONS") {
				c.res.status = 204;
				return;
			}
			return next();
		};

		/**
		 * @param c Request context
		 * @param scope Part of the flow the request is for
		 * @returns `true` when the limit of authorization requests admits it, otherwise answers it
		 */
		const authorizing = async (
			c: Limiter.Context & Pick<Context, "text">,
			scope?: string,
		) => {
			if ((await authorizations.check(c, scope)) === true) return true;
			c.text("Too many requests. Try again later.", 429);
			return false;
		};

		const admit = async (c: Context, limiter: Limiter) => {
			// an unavailable limiter throws to the app, it never skips the limit
			if ((await limiter.check(c)) === true) return true;
			c.json({ error: "temporarily_unavailable" }, 429);
			return false;
		};

		const fail = (
			c: Context,
			error: string,
			description?: string,
			status = 400,
		) =>
			c.json(
				{ error, ...(description ? { error_description: description } : {}) },
				status,
			);

		/** @returns Body parameters, bounded in size */
		const body = async (c: Context) => {
			const bytes = await Codec.read(c.req.body, OAuth.#limit);
			if (!bytes) return;
			try {
				return Codec.decode(bytes);
			} catch {
				return;
			}
		};

		const routes: Route[] = [];

		/**
		 * The endpoints an agent signs in through are, like the MCP endpoint, the
		 * way in and not pages of the app: they run without the app's global
		 * middleware, so a check for a session there cannot turn an agent away
		 * before it has signed in. Auth's own check of the host is global
		 * middleware too, so these routes make it themselves, first.
		 */
		const host: Middleware = (c, next) => {
			if (c.url.origin === origin) return next();
			Cache.noStore(c.res.headers);
			return c.text("Misdirected Request", 421);
		};

		/**
		 * @param route Endpoint an agent or its user's browser requests to sign in
		 * @returns The route, outside the app's global middleware
		 */
		const outside = (route: Route) => {
			Protocol.direct.add(route);
			routes.push(route);
			return route;
		};

		const cross = (route: Route) => {
			// browsers send the preflight cross-site too, without credentials
			const preflight = new Route("OPTIONS", route.pattern).use(host, cors);
			Protocol.crossOrigin.add(route).add(preflight);
			outside(route);
			outside(preflight);
			return route;
		};

		/** Accepts only requests from the app's own pages, the consent form's */
		const same = (
			c: Pick<Context, "req" | "res" | "text">,
			next: Middleware.Next,
		) => {
			Cache.noStore(c.res.headers);
			if (
				c.req.headers.get(Header.name.fetch) === "same-origin" ||
				c.req.headers.get(Header.name.origin) === origin
			)
				return next();
			return c.text("Forbidden", 403);
		};

		/** @returns `true` for a passkey or form that could not be verified */
		const unverified = (error: unknown) =>
			error instanceof Issue ||
			(typeof error === "object" && error !== null && "issues" in error);

		/**
		 * @param c Request context
		 * @param request Sealed authorization request
		 * @returns The request, `null` when another user decides, or `undefined` when it is invalid or expired
		 */
		const read = async (c: State.Context, request: string | null) => {
			if (!request) return;
			let pending: Pending;
			try {
				pending = JSON.parse(
					await Token.open(options.secret, "consent", request),
				) as Pending;
			} catch (error) {
				if (!(error instanceof Issue) && !(error instanceof SyntaxError))
					throw error;
				return;
			}
			if (pending.expiration <= Date.now()) return;

			return (await state(c).session())?.user === pending.user ? pending : null;
		};

		/**
		 * @param c Request context
		 * @param user The user asked
		 * @returns `true` when they allow an agent without a passkey: in a session
		 * `auth.login` started with `passkey: false`, for an account with none
		 */
		const passkeyless = async (c: State.Context, user: string) =>
			(await state(c).passkeyless()) &&
			!(await storage.credentials.list(user)).length;

		/**
		 * @param c Request context
		 * @param request Sealed authorization request
		 * @returns The request, or `undefined` after responding when it expired or another user decides
		 */
		const asked = async (
			c: State.Context & Pick<Context, "text">,
			request: string | null,
		) => {
			const pending = await read(c, request);
			if (pending === undefined)
				return c.text("The request expired. Try connecting again.", 400);
			if (!pending) return c.text("Forbidden", 403);

			return pending;
		};

		/**
		 * @param c Request context
		 * @param pending The request
		 * @param params Code or error for the agent
		 */
		const back = (
			c: Pick<Context, "redirect">,
			pending: Pending,
			params: Record<string, string>,
		) => {
			const url = new URL(pending.redirect);
			for (const [name, value] of Object.entries(params))
				url.searchParams.set(name, value);
			if (pending.state !== null) url.searchParams.set("state", pending.state);
			url.searchParams.set("iss", origin);
			return c.redirect(url, 303);
		};

		/** Starts the passkey prompt for allowing an agent */
		const prompt = Route.post(OAuth.#paths.prompt)
			// the consent form's fields, the request is the one the passkey confirms
			.fields({ request: Field.hidden(), bootstrap: Field.hidden() })
			.use(same, async (c) => {
				if (!(await authorizing(c, "approve"))) return;

				const failed = () => c.text("Authentication failed. Try again.", 400);
				const input = await Issue.data(c);
				if (!input || input.issues) return failed();

				const pending = await asked(c, input.data.request);
				if (!pending) return;

				try {
					await Passkey.issue(c, state(c), input.data.bootstrap, {
						method: "login",
						action: OAuth.#paths.approve,
						fields: await Passkey.fields({ request: input.data.request }),
						// only the asked user's passkeys can allow it
						allow: await storage.credentials.list(pending.user),
					});
				} catch (error) {
					if (!unverified(error)) throw error;
					return failed();
				}
			});

		/**
		 * Allows the agent. The user confirms with their passkey, so a script or
		 * agent driving a signed-in browser cannot allow it for them, unless
		 * `auth.login` started the session with `passkey: false`.
		 */
		const approve = Route.post(OAuth.#paths.approve)
			.fields({
				request: Field.hidden(),
				// empty without a passkey
				credential: Passkey.shape.credential.optional(),
				ceremony: Passkey.shape.ceremony.optional(),
			})
			.use(same, async (c) => {
				const failed = () =>
					c.text("Your passkey could not be verified. Try again.", 400);
				const result = await Issue.data(c);
				if (!result || result.issues) return failed();

				const pending = await asked(c, result.data.request);
				if (!pending) return;

				let passkey: string | undefined;
				if (await passkeyless(c, pending.user)) {
					// as many as the passkey prompts this replaces
					if (!(await authorizing(c, "approve"))) return;
				} else {
					let credential;
					try {
						// a passkey confirms the request it was asked for, not another
						credential = await new Passkey(c, state(c)).login(
							storage.credentials,
							await Passkey.fields({ request: result.data.request }),
							// the prompt offered only this user's passkeys
							pending.user,
						);
					} catch (error) {
						if (!unverified(error)) throw error;
						return failed();
					}
					// the passkey of the user who was asked
					if (credential.user !== pending.user) return c.text("Forbidden", 403);
					passkey = credential.id;
				}

				const code = Token.random();
				try {
					await storage.tokens.set(
						code,
						{
							kind: "code",
							user: pending.user,
							client: pending.client,
							name: pending.name,
							resource: pending.resource,
							scope: "",
							// compared at the exchange only when the request named it (OAuth 2.1)
							...(pending.named && { redirect: pending.redirect }),
							challenge: pending.challenge,
							expiration: Date.now() + OAuth.lifetime.code,
						},
						passkey,
					);
				} catch (error) {
					if (!unverified(error)) throw error;
					return failed();
				}

				return back(c, pending, { code });
			});

		/** Denies the agent, which needs no passkey */
		const deny = Route.post(OAuth.#paths.deny)
			// the consent form's fields, the passkey inputs are empty
			.fields({
				request: Field.hidden(),
				credential: Field.hidden().optional(),
				ceremony: Field.hidden().optional(),
			})
			.use(same, async (c) => {
				const result = await Issue.data(c);
				const pending = await asked(
					c,
					!result || result.issues ? null : result.data.request,
				);
				if (!pending) return;

				return back(c, pending, { error: "access_denied" });
			});

		// authorization server metadata, RFC 8414
		cross(
			Route.get(OAuth.#paths.metadata).use(host, cors, (c) =>
				c.json({
					issuer: origin,
					authorization_endpoint: origin + OAuth.#paths.authorize,
					token_endpoint: origin + OAuth.#paths.token,
					response_types_supported: ["code"],
					grant_types_supported: ["authorization_code", "refresh_token"],
					code_challenge_methods_supported: ["S256"],
					token_endpoint_auth_methods_supported: ["none"],
					client_id_metadata_document_supported: true,
					authorization_response_iss_parameter_supported: true,
				}),
			),
		);

		// the user's browser, which may be signed out: this remembers the request,
		// sends them to sign in, and resumes
		outside(
			Route.get(OAuth.#paths.authorize).use(host, async (c) => {
				Cache.noStore(c.res.headers);
				const query = c.url.searchParams;

				if (!(await authorizing(c))) return;

				const client = await agent(c, query.get("client_id"));
				if (client === null)
					return c.text("Could not load the agent. Try again later.", 503);
				if (!client) return c.text("Unknown client.", 400);

				const redirect = OAuth.#match(
					client.redirects,
					query.get("redirect_uri"),
				);
				if (!redirect) return c.text("Invalid redirect URI.", 400);

				// answered here, not redirected: any client can publish a document
				// with any callback, which would make this origin an open redirector
				const error = (code: string, description: string) =>
					c.text(`${description} (${code})`, 400);

				if (query.get("response_type") !== "code")
					return error("unsupported_response_type", "Use the code flow.");

				const challenge = query.get("code_challenge");
				if (
					query.get("code_challenge_method") !== "S256" ||
					!challenge ||
					!/^[\w-]{43}$/.test(challenge)
				)
					return error("invalid_request", "PKCE with S256 is required.");

				// tokens are bound to the resource the agent will use them with. One
				// that names none, or sends it empty, which OAuth 2.1 reads as the
				// same, is asking for the only endpoint there is (RFC 8707)
				const [only] = resources;
				const resource =
					query.get("resource") || (resources.size === 1 ? only : undefined);
				if (!resource) return error("invalid_target", "Resource is required.");
				let target: URL;
				try {
					target = new URL(resource);
				} catch {
					return error("invalid_target", "Invalid resource.");
				}
				// exactly an endpoint that accepts these tokens, such as an MCP endpoint
				if (!resources.has(target.href) || target.href !== resource)
					return error("invalid_target", "Unknown resource.");

				// a token grants everything the user can do, there are no narrower scopes
				if (query.get("scope"))
					return error("invalid_scope", "Scopes are not supported.");

				const session = await state(c).session();
				if (!session) {
					// come back here after logging in
					state(c).remember(c.url.pathname + c.url.search);
					return c.redirect(page, 303);
				}

				const url = new URL(consent, origin);
				url.searchParams.set(
					"request",
					await Token.seal(
						options.secret,
						"consent",
						JSON.stringify({
							client: client.id,
							name: client.name,
							redirect,
							named: query.has("redirect_uri"),
							challenge,
							resource,
							state: query.get("state"),
							user: session.user,
							expiration: Date.now() + OAuth.lifetime.consent,
						} satisfies Pending),
					),
				);

				return c.redirect(url, 303);
			}),
		);

		// the signed-in user's own form posts, which stay the app's requests
		routes.push(prompt, approve, deny);

		cross(
			Route.post(OAuth.#paths.token).use(host, cors, async (c) => {
				if (!(await admit(c, limiter))) return;

				const text = await body(c);
				if (text === undefined) return fail(c, "invalid_request");
				const params = new URLSearchParams(text);

				// agents are public clients, one that authenticates expects a check
				// that is not made
				const scheme = c.req.headers.get("authorization")?.split(" ")[0];
				if (
					scheme ||
					["client_secret", "client_assertion", "client_assertion_type"].some(
						(name) => params.has(name),
					)
				) {
					if (scheme) c.res.headers.set("www-authenticate", scheme);
					return fail(
						c,
						"invalid_client",
						"Client authentication is not supported",
						scheme ? 401 : 400,
					);
				}

				const grant = params.get("grant_type");
				const client = params.get("client_id");
				const resource = params.get("resource");

				const code = grant === "authorization_code";
				if (!code && grant !== "refresh_token")
					return fail(c, "unsupported_grant_type");

				const access = Token.random();
				const refresh = Token.random();
				let error = "invalid_grant";
				/** How long the access token lasts, shorter near the grant's end */
				let expires = OAuth.lifetime.access;

				// codes and refresh tokens are used once, refresh tokens rotate
				const issued = await storage.tokens.exchange(
					params.get(code ? "code" : "refresh_token") ?? "",
					code ? "code" : "refresh",
					async (token) => {
						if (token.client !== client) return;
						if (code) {
							const verifier = params.get("code_verifier") ?? "";
							if (
								(token.redirect !== undefined &&
									token.redirect !== params.get("redirect_uri")) ||
								!/^[\w.~-]{43,128}$/.test(verifier) ||
								// base64url SHA-256, as PKCE S256 uses
								(await Storage.hash(verifier)) !== token.challenge
							)
								return;
						}
						// left out, it is the one the user approved
						if (resource && resource !== token.resource) {
							error = "invalid_target";
							return;
						}

						const now = Date.now();
						// a grant lasts from its approval, refreshing replaces its tokens but
						// never extends it, then the user connects the agent again
						const end = code ? now + OAuth.lifetime.refresh : token.expiration;
						expires = Math.min(OAuth.lifetime.access, end - now);
						const row = {
							user: token.user,
							client: token.client,
							name: token.name,
							resource: token.resource,
							scope: token.scope,
						};

						return {
							[access]: { ...row, kind: "access", expiration: now + expires },
							[refresh]: { ...row, kind: "refresh", expiration: end },
						};
					},
				);
				if (!issued) return fail(c, error);

				c.json({
					access_token: access,
					token_type: "Bearer",
					expires_in: Math.floor(expires / Time.second),
					refresh_token: refresh,
				});
			}),
		);

		return {
			routes,

			/**
			 * @param c Request context
			 * @returns The authorization request on the consent page, with its form
			 */
			async consent(c: Auth.Context): Promise<Auth.Consent | null> {
				// the page grants access, so other sites cannot frame it to trick a click
				c.res.headers.set("x-frame-options", "DENY");
				c.res.headers.append(
					"content-security-policy",
					"frame-ancestors 'none'",
				);

				const request = c.url.searchParams.get("request");
				const pending = await read(c, request);
				if (!pending) return null;
				const Form = (await passkeyless(c, pending.user))
					? (props: Parameters<Auth.Consent["Form"]>[0]) =>
							Route[Routing.element](approve, props)
					: // the page's passkey prompt is for this request only
						new Passkey(c, state(c)).form(approve, "login", {
							endpoint: prompt.url(),
							fields: await Passkey.fields({ request }),
						});

				return {
					client: { id: pending.client, name: pending.name },
					returns: OAuth.#returns(pending.redirect),
					Form: (props) =>
						Form({
							...props,
							children: [
								jsx("input", {
									type: "hidden",
									name: "request",
									value: request!,
								}),
								props.children ?? [
									jsx("button", { children: "Allow" }),
									jsx("button", { formaction: deny.url(), children: "Deny" }),
								],
							],
						}),
				};
			},

			/**
			 * @param c Request context
			 * @param resource Resource the token must be issued for
			 * @returns Session for the user the token acts for
			 */
			async bearer(
				c: Pick<Context, "req">,
				resource: string,
			): Promise<Auth.Session | null> {
				const token = /^Bearer\s+([\w.~+/-]+=*)$/i.exec(
					c.req.headers.get("authorization") ?? "",
				)?.[1];
				if (!token) return null;

				const id = await Storage.hash(token);
				const row = await storage.tokens.get(id);
				if (!row || row.resource !== resource) return null;

				return {
					id,
					user: row.user,
					expiration: row.expiration,
					agent: { id: row.client, name: row.name },
				};
			},
		};
	}

	/**
	 * @param uri Redirect URI an agent registers
	 * @returns `true` if it is HTTPS, a loopback address, or an app's own scheme
	 */
	static #redirectable(uri: unknown) {
		if (typeof uri !== "string" || uri.length > 2000) return false;
		try {
			const url = new URL(uri);
			if (!OAuth.#plain(url)) return false;
			if (url.protocol === "https:") return true;
			if (url.protocol === "http:") return OAuth.#loopback(url.hostname);
			return ![
				"javascript:",
				"data:",
				"file:",
				"blob:",
				"vbscript:",
				"about:",
			].includes(url.protocol);
		} catch {
			return false;
		}
	}

	/**
	 * @param url Redirect URI
	 * @returns `true` for a URL without a fragment or credentials
	 */
	static #plain(url: URL) {
		return !url.hash && !url.username && !url.password;
	}

	/**
	 * @param host Host of a URL
	 * @returns `true` for loopback hosts
	 */
	static #loopback(host: string) {
		return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
	}

	/**
	 * @param redirects Registered redirect URIs
	 * @param uri Requested redirect URI
	 * @returns The redirect URI to use, any port is allowed for loopback addresses
	 */
	static #match(redirects: readonly string[], uri: string | null) {
		if (uri === null) return redirects.length === 1 ? redirects[0] : undefined;
		if (redirects.includes(uri)) return uri;

		try {
			const url = new URL(uri);
			if (url.protocol !== "http:" || !OAuth.#loopback(url.hostname)) return;
			for (const redirect of redirects) {
				const registered = new URL(redirect);
				registered.port = url.port;
				if (registered.href === url.href) return uri;
			}
		} catch {
			return;
		}
	}

	/**
	 * @param id Client ID
	 * @returns The URL of the agent's client ID metadata document
	 */
	static #identify(id: string) {
		if (!id.startsWith("https://")) return;

		let url: URL;
		try {
			url = new URL(id);
		} catch {
			return;
		}
		if (url.pathname === "/" || !OAuth.#plain(url)) return;
		// exactly as written, so the ID shown reads as the origin it is, unlike
		// `https://evil.example\@good.example/`, which a URL parses as evil.example
		if (url.href !== id) return;

		return url;
	}

	/**
	 * @param redirect Agent's redirect URI
	 * @returns Its host, or all of it for an app's own scheme, whose host is
	 * whatever the app says, such as another site's
	 */
	static #returns(redirect: string) {
		const { protocol, host } = new URL(redirect);
		return /^https?:$/.test(protocol) ? host : redirect;
	}

	/**
	 * Fetches a client ID metadata document, the agent's ID is its URL.
	 *
	 * @param id Client ID
	 * @param url Client ID, parsed
	 * @param fetch Downloads the document, the default when `undefined`
	 * @returns The client, `undefined` if it has no valid document, or `null`
	 * if the download failed for now
	 */
	static async #find(
		id: string,
		url: URL,
		fetch: Auth.Options["fetch"],
	): Promise<Client | null | undefined> {
		const metadata = (await Metadata.fetch(url, fetch)) as
			Record<string, unknown> | null | undefined;
		if (metadata === null) return null;
		const redirects = metadata?.redirect_uris;
		if (
			metadata?.client_id !== id ||
			!Array.isArray(redirects) ||
			!redirects.length ||
			!redirects.every(OAuth.#redirectable)
		)
			return;

		// agents are public clients here: one that declares only other ways to
		// authenticate, or other grants, is not treated as one that asked for less
		const methods = [
			metadata.token_endpoint_auth_method,
			metadata.token_endpoint_auth_methods_supported,
		]
			.flat()
			.filter((method) => method !== undefined);
		const offers = (declared: unknown, ours: string) =>
			declared === undefined ||
			(Array.isArray(declared) && declared.includes(ours));
		if (
			(methods.length && !methods.includes("none")) ||
			!offers(metadata.grant_types, "authorization_code") ||
			!offers(metadata.response_types, "code")
		)
			return;

		return {
			id,
			name:
				typeof metadata.client_name === "string" && metadata.client_name.trim()
					? metadata.client_name.trim().slice(0, 100)
					: url.host,
			redirects,
		};
	}
}
