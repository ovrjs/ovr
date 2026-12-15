import type { Context as ContextType } from "../context/index.js";
import { Field, FormState } from "../form/index.js";
import { Fragment, type JSX, jsx } from "../jsx/index.js";
import { Route, Routing } from "../route/index.js";
import { Schema } from "../schema/index.js";
import { Cache, Codec, Time } from "../util/index.js";
import { AuthData } from "./auth-data.js";
import { CBOR, COSE } from "./cbor.js";
import { etag, source } from "./client-source.js";
import { DER } from "./der.js";
import type { Auth } from "./index.js";
import { Issue } from "./issue.js";
import type { State } from "./state.js";
import { Storage } from "./storage.js";
import { Token } from "./token.js";

export namespace Passkey {
	/**
	 * Composable authentication form with an accessible error component.
	 *
	 * @template Pattern Pattern of the route the form submits to
	 */
	export type Component<Pattern extends string> = ((
		// a passkey form reads nothing of the request as it renders
		props: Parameters<Route.Form<Pattern>>[0],
	) => JSX.Element) & {
		Issue: (props: JSX.IntrinsicElements["p"]) => JSX.Element;
	};
	/**
	 * POST route contract retaining typed pathname parameters.
	 *
	 * @template Pattern Route pattern
	 */
	export interface Post<Pattern extends string> {
		pattern: Pattern;
		Form: Route.Form<Pattern>;
		url: Route<Pattern>["url"];
	}
	/** Internal form configuration. */
	export interface Options {
		/** Fresh options URL; supplied by the configured handlers. */
		readonly endpoint: string;
		/** CSP nonce for strict nonce policies. */
		readonly nonce?: string;
		/** Form fields the ceremony is for, from `Passkey.fields`, checked when it starts. */
		readonly fields?: string;
		/** Text of the form's own button, in place of the method's. */
		readonly submit?: string;
		/** The page the form is on, when what it does returns there. */
		readonly page?: URL;
		/**
		 * Where the form confirms the person with a passkey they have, when
		 * its ceremony asks for a recent sign-in: the options endpoint, and the
		 * path the confirmation is sent to.
		 */
		readonly confirm?: { readonly endpoint: string; readonly action: string };
	}
	/** The ceremony a signed form may start. */
	export type Expected = {
		/** Path the form submits to */
		action: string;
		/** Form fields the ceremony is for, from `Passkey.fields` */
		fields?: string;
	} & (
		| {
				method: "register";
				/** Name of the new passkey, at most 256 characters, not blank */
				name: string;
				/** The account the passkey is added to, a new account without it */
				user?: string;
				/** Credential IDs the account has, which the authenticator skips */
				exclude?: readonly string[];
		  }
		| {
				method: "login";
				/** Credential IDs a login is limited to, for a user already known */
				allow?: readonly string[];
		  }
	);
}

/** Passkeys, ML-DSA or ES256, with single-use, browser-bound ceremonies. */
export class Passkey {
	/** Weak entity tag of the browser module */
	static readonly #etag = etag;
	/** Hidden fields the browser module fills, added to each ceremony route's own */
	static readonly shape = {
		credential: Field.hidden().json(Schema.unknown()),
		ceremony: Field.hidden(),
	};
	/** What a ceremony's form posts: the credential and its signed start */
	static readonly #payload = Schema.object({
		credential: Schema.unknown(),
		ceremony: Schema.string(),
	});
	/** A ceremony's signed start, as the form gives it to the browser module */
	static readonly #bootstrap = Schema.object({
		method: Schema.enum(["register", "login"]),
		action: Schema.string(),
		origin: Schema.string(),
		browser: Schema.string(),
		expiration: Schema.number().int(),
		user: Schema.string().optional(),
		fields: Schema.string().optional(),
	});
	/** What every credential the browser returns has */
	static readonly #credential = Schema.object({
		type: Schema.literal("public-key"),
		id: Schema.string(),
		rawId: Schema.string(),
	});
	/** A credential from registering a passkey */
	static readonly #registration = Passkey.#credential.extend({
		response: Schema.object({
			clientDataJSON: Schema.string(),
			attestationObject: Schema.string(),
		}),
	});
	/** A credential from signing in with a passkey */
	static readonly #assertion = Passkey.#credential.extend({
		response: Schema.object({
			clientDataJSON: Schema.string(),
			authenticatorData: Schema.string(),
			signature: Schema.string(),
			// browsers leave it out, rather than send null, when there is none
			userHandle: Schema.string().nullable().optional(),
		}),
	});
	/** Request context */
	readonly #c: Auth.Context;

	/** The request's authentication state */
	readonly #auth: State;

	/**
	 * Create request-scoped passkey helpers.
	 *
	 * @param c Request context
	 * @param auth The request's authentication state
	 */
	constructor(c: Auth.Context, auth: State) {
		this.#c = c;
		this.#auth = auth;
	}

	/**
	 * Create a form in the handler before returning JSX.
	 *
	 * @template Pattern Pattern of the route the form submits to
	 * @param route Route the form submits to
	 * @param method The ceremony the form starts
	 * @param options Where the browser module posts, and the form's own options
	 * @returns The form, with its issue component
	 */
	form<Pattern extends string>(
		route: Passkey.Post<Pattern>,
		method: "register" | "login",
		options: Passkey.Options,
	) {
		this.#origin();
		const browser = this.#auth.browser(true);
		const user = method === "register" ? crypto.randomUUID() : undefined;
		Cache.noStore(this.#c.res.headers);
		/** A signed start of a ceremony this page may make */
		const seal = (method: "register" | "login", action: string) =>
			Token.seal(
				this.#auth.options.secret,
				"passkey",
				JSON.stringify({
					method,
					// as the request's path writes it, such as an accented letter
					action: new URL(action, this.#auth.options.origin).pathname,
					origin: this.#auth.options.origin,
					browser,
					expiration: Date.now() + Time.hour,
					user: method === "register" ? user : undefined,
					fields: options.fields,
				}),
			);
		const Form: Passkey.Component<Pattern> = Object.assign(
			(props: Parameters<Route.Form<Pattern>>[0]) =>
				Route[Routing.element](
					route as never,
					{
						...props,
						children: [
							props.children ?? [
								// the route's own fields: what is filled in, and the hidden
								// ones the ceremony fills. No submission is kept for them
								jsx(FormState.forms.get(route)?.bind().Fields ?? Fragment, {}),
								jsx("button", {
									children:
										options.submit ??
										(method === "register" ? "Create account" : "Log in"),
								}),
							],
							// a supplied Issue component takes precedence over this accessible fallback
							Form.Issue({ "data-passkey-fallback": true }),
							async () =>
								jsx("script", {
									id: `passkey-${crypto.randomUUID()}`,
									type: "module",
									// whole, so a `<base>` added to the page cannot load another
									src: new URL(Passkey.client.url(), this.#auth.options.origin)
										.href,
									nonce: options.nonce,
									"data-passkey": method,
									"data-endpoint": options.endpoint,
									"data-bootstrap": await seal(
										method,
										// the form's own params, checked by its props type
										route.url({ params: props.params } as never),
									),
									...(options.confirm && {
										"data-confirm": await seal("login", options.confirm.action),
										"data-confirm-endpoint": options.confirm.endpoint,
										"data-confirm-action": options.confirm.action,
									}),
								}),
							jsx("noscript", {
								children: "JavaScript is required for authentication.",
							}),
						],
					},
					options.page,
				),
			{
				Issue: (props: JSX.IntrinsicElements["p"]) =>
					jsx("p", {
						role: "status",
						"aria-live": "polite",
						...props,
						"data-passkey-error": true,
					}),
			},
		);
		return Form;
	}

	/** Dependency-free browser module, served as a normal same-origin JavaScript resource. */
	static readonly client = Route.get("/_passkey/client.js").use((c) => {
		c.res.headers.set("content-type", "text/javascript; charset=utf-8");
		c.res.headers.set("x-content-type-options", "nosniff");
		c.res.headers.set("cache-control", "no-cache");
		c.res.headers.set("etag", Passkey.#etag);
		if (
			c.req.headers
				.get("if-none-match")
				?.split(",")
				.some(
					(value) =>
						value.trim() === "*" ||
						value.trim().replace(/^W\//, "") === Passkey.#etag.slice(2),
				)
		) {
			c.res.status = 304;
			c.res.body = null;
			return;
		}
		c.res.body = source;
	});

	/** @throws {Issue} When the request is not on Auth's origin */
	#origin() {
		if (this.#c.url.origin !== this.#auth.options.origin)
			throw new Issue("origin");
	}

	/**
	 * Validate a signed form and issue one fresh ceremony.
	 *
	 * @param c Request context
	 * @param auth The request's authentication state
	 * @param token The form's signed start of the ceremony
	 * @param expected The ceremony the endpoint serves
	 * @returns The ceremony's options for the browser, as JSON
	 */
	static async issue(
		c: Pick<ContextType, "url" | "res" | "text" | "json">,
		auth: State,
		token: string,
		expected: Passkey.Expected,
	) {
		const result = Schema.string()
			.json(Passkey.#bootstrap)
			.parse(await Token.open(auth.options.secret, "passkey", token));
		if (result.issues) throw new Issue("bootstrap");
		const bootstrap = result.data;
		if (
			c.url.origin !== auth.options.origin ||
			bootstrap.origin !== auth.options.origin
		)
			throw new Issue("origin");
		if (
			!auth.browser() ||
			bootstrap.browser !== auth.browser() ||
			bootstrap.expiration <= Date.now()
		)
			return c.text("This page has expired. Reload and try again.", 410);
		if (
			bootstrap.method !== expected.method ||
			bootstrap.action !== expected.action ||
			// a page made for some fields, such as one consent request, starts only their ceremony
			(bootstrap.fields !== undefined && bootstrap.fields !== expected.fields)
		)
			throw new Issue("bootstrap binding");
		// the same method as the form's, checked above
		const register = expected.method === "register";
		// an account that is signed in, or the new one the form was made for
		const user = (register && expected.user) || bootstrap.user;
		if (register && (!user || Codec.encode(user).length > 64))
			throw new Issue("user");
		const rp = new URL(auth.options.origin).hostname;
		const ceremony = crypto.randomUUID();
		const challenge = Token.random();
		if (
			(await auth.options.challenges.set(ceremony, {
				challenge,
				browser: bootstrap.browser,
				method: bootstrap.method,
				action: bootstrap.action,
				origin: bootstrap.origin,
				expiration: Date.now() + 2 * Time.minute,
				...(user ? { user } : {}),
				...(expected.fields ? { fields: expected.fields } : {}),
			})) === false
		) {
			return Issue.limited(c, 60);
		}
		Cache.noStore(c.res.headers);
		if (register) {
			c.json({
				ceremony,
				options: {
					challenge,
					rp: { id: rp, name: rp },
					user: {
						id: Codec.Base64Url.encode(Codec.encode(user!)),
						name: expected.name,
						displayName: expected.name,
					},
					// an authenticator makes the first it can
					pubKeyCredParams: COSE.algorithms.map(({ alg }) => ({
						type: "public-key" as const,
						alg,
					})),
					// an authenticator that holds one of the account's makes no other
					...(expected.exclude?.length && {
						excludeCredentials: expected.exclude.map((id) => ({
							type: "public-key" as const,
							id,
						})),
					}),
					authenticatorSelection: {
						residentKey: "required",
						requireResidentKey: true,
						userVerification: "required",
					},
					timeout: Time.minute,
					attestation: "none",
				} satisfies PublicKeyCredentialCreationOptionsJSON,
			});
		} else
			c.json({
				ceremony,
				options: {
					challenge,
					rpId: rp,
					timeout: Time.minute,
					userVerification: "required",
					// the picker offers only the user's passkeys
					...(expected.allow?.length && {
						allowCredentials: expected.allow.map((id) => ({
							type: "public-key" as const,
							id,
						})),
					}),
				} satisfies PublicKeyCredentialRequestOptionsJSON,
			});
	}

	/**
	 * @param value Base64url, as the browser sends it
	 * @returns Its bytes
	 * @throws {Issue} When it is not canonical base64url
	 */
	static #decode(value: string) {
		if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1)
			throw new Issue("base64url");
		const bytes = Codec.Base64Url.decode(value);
		if (Codec.Base64Url.encode(bytes) !== value) throw new Issue("base64url");
		return bytes;
	}

	/**
	 * @param value Bytes
	 * @returns Their SHA-256 digest
	 */
	static async #hash(value: Uint8Array<ArrayBuffer>) {
		return new Uint8Array(await crypto.subtle.digest("SHA-256", value));
	}

	/**
	 * @param value A passkey's public key, as SPKI
	 * @returns The key, to verify its signatures, and its algorithm
	 * @throws {Issue} When it is not a key of an algorithm a passkey may use
	 */
	static async #key(value: Uint8Array<ArrayBuffer>) {
		const algorithm = COSE.algorithm(value);
		if (!algorithm) throw new Issue("public key");

		try {
			return {
				algorithm,
				key: await crypto.subtle.importKey(
					"spki",
					value,
					algorithm === COSE.es256
						? { name: "ECDSA", namedCurve: "P-256" }
						: algorithm.name,
					false,
					["verify"],
				),
			};
		} catch (error) {
			if (error instanceof DOMException) throw new Issue("public key");
			throw error;
		}
	}

	/**
	 * Take the ceremony a credential answers, and check what both ceremonies share.
	 *
	 * @template T Credential the browser sends
	 * @param method Ceremony
	 * @param fields Form fields the ceremony was issued for, from `Passkey.fields`
	 * @param schema Credential the browser sends
	 * @returns The ceremony, the credential, and its client data
	 */
	async #consume<
		T extends {
			id: string;
			rawId: string;
			response: { clientDataJSON: string };
		},
	>(
		method: "register" | "login",
		fields: string | undefined,
		schema: Schema<T>,
	) {
		this.#origin();
		// a route's `c.data()` resolves to its parse result
		const result = Passkey.#payload.parse(
			((await Issue.data(this.#c)) as { data?: unknown } | null)?.data,
		);
		if (result.issues) throw new Issue("passkey request");
		const state = await this.#auth.options.challenges.take(
			result.data.ceremony,
		);
		if (!state || state.expiration <= Date.now())
			throw new Issue("challenge (expired or consumed)");
		if (!this.#auth.browser() || state.browser !== this.#auth.browser())
			throw new Issue("browser");
		if (
			state.origin !== this.#auth.options.origin ||
			state.method !== method ||
			state.action !== this.#c.url.pathname
		)
			throw new Issue("challenge binding");
		if (state.fields !== fields) throw new Issue("ceremony fields");
		const credential = schema.parse(result.data.credential);
		if (credential.issues) throw new Issue("credential response");
		const client = this.#client(credential.data.response.clientDataJSON, state);
		if (
			!Passkey.#equal(
				Passkey.#decode(credential.data.id),
				Passkey.#decode(credential.data.rawId),
			)
		)
			throw new Issue("credential ID");
		return { state, credential: credential.data, client };
	}

	/**
	 * @param value Client data, base64url, as the browser sends it
	 * @param state The ceremony's stored challenge
	 * @returns The client data, verified for the ceremony
	 */
	#client(value: string, state: Storage.Challenge) {
		let bytes: Uint8Array<ArrayBuffer>;
		let json: string;
		try {
			bytes = Passkey.#decode(value);
			json = Codec.decode(bytes);
		} catch (error) {
			// invalid UTF-8, sent by the client
			if (error instanceof Issue) throw error;
			throw new Issue("client data");
		}
		const result = Schema.string()
			.json(
				Schema.object({
					type: Schema.literal(
						state.method === "register" ? "webauthn.create" : "webauthn.get",
					),
					origin: Schema.literal(this.#auth.options.origin),
					challenge: Schema.literal(state.challenge),
					crossOrigin: Schema.literal(false).optional(),
				}),
			)
			.parse(json);
		if (result.issues) throw new Issue("client data");
		return bytes;
	}

	/**
	 * @param bytes Authenticator data, as the authenticator signed it
	 * @returns Authenticator data, for this origin and a verified user
	 */
	async #data(bytes: Uint8Array) {
		const data = AuthData.parse(bytes);
		if (
			!Passkey.#equal(
				data.rpIdHash,
				await Passkey.#hash(
					Codec.encode(new URL(this.#auth.options.origin).hostname),
				),
			)
		)
			throw new Issue("RP ID");
		if (!(data.flags & 1) || !(data.flags & 4)) throw new Issue("user");
		if (data.flags & 16 && !(data.flags & 8)) throw new Issue("backup flags");
		return data;
	}

	/**
	 * Compare in time that does not depend on where they differ.
	 *
	 * @param a Bytes
	 * @param b Bytes
	 * @returns `true` when they are the same
	 */
	static #equal(a: Uint8Array, b: Uint8Array) {
		if (a.length !== b.length) return false;
		let result = 0;
		for (let i = 0; i < a.length; i++) result |= a[i]! ^ b[i]!;
		return result === 0;
	}

	/**
	 * Digest canonical application values so field order cannot change the binding.
	 *
	 * @param value The registration's fields
	 * @returns Their digest
	 */
	static fields(value: unknown) {
		// base64url SHA-256, like a stored token
		return Storage.hash(
			JSON.stringify(value, (_, value) =>
				value && typeof value === "object" && !Array.isArray(value)
					? Object.fromEntries(
							Object.entries(value).sort(([a], [b]) =>
								a < b ? -1 : a > b ? 1 : 0,
							),
						)
					: value,
			),
		);
	}

	/**
	 * Verify registration before persisting a new credential.
	 *
	 * @param fields Digest of the fields the form was made with, from `fields`
	 * @returns The credential to store, for the user the ceremony made
	 */
	async register(fields?: string) {
		const { state, credential } = await this.#consume(
			"register",
			fields,
			Passkey.#registration,
		);
		const data = await this.#data(
			new CBOR(
				Passkey.#decode(credential.response.attestationObject),
			).decodeAttestation(),
		);
		if (!data.attestedCredentialData || !state.user)
			throw new Issue("credential data");
		// the same as `rawId`, which the ceremony checked
		if (
			!Passkey.#equal(
				Passkey.#decode(credential.id),
				data.attestedCredentialData.credentialId,
			)
		)
			throw new Issue("credential ID");
		const key = COSE.toSPKI(data.attestedCredentialData.publicKey);
		// Web Crypto validates the key, such as that a P-256 point is on the
		// curve, before it is stored
		await Passkey.#key(key);
		return {
			id: credential.id,
			user: state.user,
			publicKey: Codec.Base64Url.encode(key),
			counter: data.counter,
			eligible: Boolean(data.flags & 8),
			backedUp: Boolean(data.flags & 16),
			created: Date.now(),
			origin: this.#auth.options.origin,
			// what a person calls one they add
			name: null as string | null,
		};
	}

	/**
	 * Verify login and atomically update the credential.
	 *
	 * @param credentials Stored credentials
	 * @param fields Form fields the ceremony was issued for, from `Passkey.fields`
	 * @param user User the ceremony offered the passkeys of, such as when
	 * allowing an agent, whose authenticator may then leave out the user handle
	 * @returns The updated credential
	 */
	async login(
		credentials: Storage.Credentials,
		fields?: string,
		user?: string,
	) {
		const { credential, client } = await this.#consume(
			"login",
			fields,
			Passkey.#assertion,
		);
		const { response } = credential;
		const stored = await credentials.get(credential.id);
		if (!stored || stored.id !== credential.id) throw new Issue("credential");
		const handle = response.userHandle;
		// without a handle, only a passkey of the user identified before the
		// ceremony, which offered theirs (WebAuthn, verifying an assertion)
		if (
			handle
				? !Passkey.#equal(Passkey.#decode(handle), Codec.encode(stored.user))
				: stored.user !== user
		)
			throw new Issue("user handle");
		const bytes = Passkey.#decode(response.authenticatorData);
		const data = await this.#data(bytes);
		if (data.attestedCredentialData) throw new Issue("assertion flags");
		if (Boolean(data.flags & 8) !== stored.eligible)
			throw new Issue("backup eligibility");
		if (
			!Number.isSafeInteger(stored.counter) ||
			stored.counter < 0 ||
			((stored.counter || data.counter) && data.counter <= stored.counter)
		)
			throw new Issue("signature counter");
		const hash = await Passkey.#hash(client);
		const signed = new Uint8Array(bytes.length + hash.length);
		signed.set(bytes);
		signed.set(hash, bytes.length);
		const { algorithm, key } = await Passkey.#key(
			Passkey.#decode(stored.publicKey),
		);
		const signature = Passkey.#decode(response.signature);
		if (
			!(await (algorithm === COSE.es256
				? crypto.subtle.verify(
						{ name: "ECDSA", hash: "SHA-256" },
						key,
						DER.unwrap(signature),
						signed,
					)
				: // ML-DSA signs the data itself, and its signature is not wrapped
					crypto.subtle.verify(algorithm.name, key, signature, signed)))
		)
			throw new Issue("signature");
		const updated = {
			...stored,
			counter: data.counter,
			backedUp: Boolean(data.flags & 16),
		};
		if (!(await credentials.update(updated, stored)))
			throw new Issue("credential changed");
		return updated;
	}
}
