import { type App, Protocol } from "../app/index.js";
import { type Context, RequestState } from "../context/index.js";
import { type Field, Fields, FormState, Submission } from "../form/index.js";
import { Route, Routing } from "../route/index.js";
import { Schema, Validation } from "../schema/index.js";
import {
	Cache,
	Codec,
	Header,
	Method,
	Mime,
	Prose,
	Size,
} from "../util/index.js";

/** MCP version and registered endpoints. */
export class Rpc {
	/** The protocol version the endpoint speaks. Internal to ovr. */
	static readonly version = "2026-07-28";

	/**
	 * The path of each app's first MCP endpoint, by the app's `fetch`. Internal
	 * to ovr, for what calls an app's tools without being given the endpoint.
	 */
	static readonly endpoints = new WeakMap<App["fetch"], string>();
}

/** JSON-RPC request id */
type Id = string | number | null;

/** JSON object */
type Json = Record<string, unknown>;

/** How a write is sent to its route */
type Send = {
	readonly method: string;
	readonly body: BodyInit;
	readonly headers?: Record<string, string>;
};

/** JSON-RPC error */
class RpcError extends Error {
	/** JSON-RPC error code */
	readonly code: number;

	/** HTTP status */
	readonly status: number;

	/** Error data */
	readonly data: unknown;

	/**
	 * @param code JSON-RPC error code
	 * @param message Error message
	 * @param status HTTP status
	 * @param data Error data
	 */
	constructor(code: number, message: string, status = 200, data?: unknown) {
		super(message);
		this.code = code;
		this.status = status;
		this.data = data;
	}
}

export namespace Mcp {
	/** An icon a client shows beside the app */
	export type Icon = {
		/** Address of the image */
		readonly src: string;
		/** Media type, such as `image/png` */
		readonly mimeType?: string;
		/** Sizes it has, such as `["48x48"]`, or `["any"]` for an SVG */
		readonly sizes?: readonly string[];
		/** The theme it is drawn for, any without it */
		readonly theme?: "light" | "dark";
	};

	/**
	 * MCP server options
	 *
	 * @template P Path of the endpoint
	 */
	export type Options<P extends string = string> = {
		/**
		 * Server name shown in clients.
		 *
		 * @default The app's host
		 */
		readonly name?: string;

		/** Name shown to people, where `name` is one a program reads */
		readonly title?: string;

		/**
		 * Version of the app, shown in clients.
		 *
		 * @default "1.0.0"
		 */
		readonly version?: string;

		/** What the app is, in a sentence, shown where clients list servers */
		readonly description?: string;

		/** Address of the app's site, for a person to open */
		readonly websiteUrl?: string;

		/** Icons clients show beside the app, each a URL with its type and sizes */
		readonly icons?: readonly Mcp.Icon[];

		/**
		 * Guidance for agents on how to use the app. Guidance that names a
		 * route's tool is a function, called when an agent asks, once every
		 * route exists, as a route's `describe` is.
		 */
		readonly instructions?: string | (() => string);

		/**
		 * Path of the MCP endpoint.
		 *
		 * @default "/mcp"
		 */
		readonly path?: Route.Path<P>;

		/**
		 * Requires agents to sign in, and mounts the OAuth endpoints they sign
		 * in with. The user approves the agent on Auth's `consent` page, and the
		 * agent acts as that user.
		 */
		readonly auth?: Mcp.Auth;
	};

	/** Authorization the MCP endpoint uses, `Auth` implements it */
	export interface Auth {
		/** What the MCP endpoint needs to sign agents in, internal to ovr */
		readonly [Protocol.agents]: {
			/** Origin of the authorization server */
			readonly origin: string;

			/**
			 * @param c Request context
			 * @param resource MCP endpoint URL the token must be issued for
			 * @returns The token's session, or `null` without a valid token
			 */
			bearer(c: Pick<Context, "req">, resource: string): Promise<unknown>;

			/**
			 * @param app App the endpoint is mounted on
			 * @param resource The endpoint's URL, which tokens are issued for
			 * @returns The endpoints agents sign in with, mounted with the MCP endpoint
			 */
			mount(
				app: App.Mount,
				resource: string,
			): ReturnType<App.Service[typeof Protocol.mount]>;
		};
	}
}

/**
 * Model Context Protocol endpoint. Agents use the app's routes as tools, and
 * read its pages as Markdown with the tools of its GET routes.
 *
 * ```ts
 * app.use(new Mcp({ instructions: "Save and organize bookmarks." }));
 * ```
 *
 * @template P Path of the endpoint
 */
export class Mcp<P extends string = string> {
	/** Supported protocol versions */
	static readonly #versions = [Rpc.version];

	/**
	 * Earlier versions, which start with `initialize`, newest first. Clients
	 * such as ChatGPT's still use them.
	 */
	static readonly #legacy = ["2025-11-25", "2025-06-18"];

	/** `_meta` key prefix */
	static readonly #meta = "io.modelcontextprotocol/";

	/** Largest response an agent reads from a route */
	static readonly #output = 4 * Size.mb;

	/** Longest form written as one text, in characters */
	static readonly #whole = 65536;

	/** Redirects followed after a tool call */
	static readonly #redirects = 5;

	/**
	 * Path of the protected resource metadata, RFC 9728, which the endpoint's
	 * path follows
	 */
	static readonly #discovery = "/.well-known/oauth-protected-resource";

	/** Server options, with the endpoint's path */
	readonly #options: Omit<Mcp.Options, "path"> & { path: string };

	/** App the endpoint is mounted on */
	#app?: App.Mount;

	/**
	 * The user's language for each request: what the client prefers, passed to
	 * the routes it calls, and what a route answered in
	 */
	readonly #languages = new WeakMap<
		Request,
		{ accept?: string; content?: string }
	>();

	/** Definition of each route's tool, once it has been listed */
	readonly #defined = new WeakMap<Route, Json>();

	/** @param options MCP server options */
	constructor(options: Mcp.Options<P> = {}) {
		this.#options = { ...options, path: options.path ?? "/mcp" };
	}

	/**
	 * Mounted by `app.use(mcp)`.
	 *
	 * @param app App to serve
	 * @returns The MCP endpoint routes, and the endpoints agents sign in with
	 */
	[Protocol.mount](
		app: App.Mount,
	): ReturnType<App.Service[typeof Protocol.mount]> {
		if (this.#app)
			throw new TypeError("An Mcp endpoint can only be mounted on one app.");
		this.#app = app;
		const { path, auth } = this.#options;
		if (!Rpc.endpoints.has(app.fetch)) Rpc.endpoints.set(app.fetch, path);

		const routes: Route[] = [
			Route.post(path).use((c) => this.#handle(c)),
			// only POST is used, there are no streams to open or sessions to end
			...[Method.get, "DELETE"].map((method) =>
				new Route(method, path).use((c) => {
					// a request from another site is refused first, whatever its method
					if (Mcp.#foreign(c)) return c.text("Forbidden", 403);

					c.res.headers.set("allow", Method.post);
					return c.text("Method Not Allowed", 405);
				}),
			),
		];
		// the endpoint is the way in for agents, not a page of the app: its
		// request is not the app's to handle. The request it makes to a route
		// for the agent is, once, as the agent's user
		for (const route of routes) Protocol.direct.add(route);

		if (auth) {
			// protected resource metadata, RFC 9728
			// by the configured origin, the one tokens are issued for, and not the
			// request's host, which anyone can choose
			const { origin } = auth[Protocol.agents];
			// part of the way in too, an agent reads it before it has a token
			const discovery = Route.get(Mcp.#discovery + path).use((c) => {
				c.res.headers.set("access-control-allow-origin", "*");
				c.json({
					resource: new URL(path, origin).href,
					authorization_servers: [origin],
					bearer_methods_supported: ["header"],
					resource_name: this.#options.name ?? new URL(origin).host,
				});
			});
			Protocol.direct.add(discovery);
			routes.push(discovery);

			return [
				...routes,
				auth[Protocol.agents].mount(
					app,
					new URL(path, auth[Protocol.agents].origin).href,
				),
			];
		}

		return routes;
	}

	/** @param c Request context */
	async #handle(c: Context) {
		Cache.noStore(c.res.headers);

		let id: Id = null;
		const reply = (body: Json, status?: number) =>
			c.json({ jsonrpc: "2.0", id, ...body }, status);

		try {
			if (Mcp.#foreign(c)) throw new RpcError(-32600, "Invalid origin", 403);

			const session = await this.#authorize(c);

			const message = await this.#read(c);
			if (!("id" in message)) {
				// notification, answered with no content
				c.res.status = 202;
				c.res.body = null;
				return;
			}

			id = message.id as Id;
			const method = message.method as string;
			const params = (message.params ?? {}) as Json;
			const meta = (params._meta ?? {}) as Json;
			const version = meta[`${Mcp.#meta}protocolVersion`];
			const header = c.req.headers.get("mcp-protocol-version");

			// a request with a version in `_meta` is 2026-07-28's, which removed it
			if (method === "initialize" && version === undefined) {
				// an earlier version's handshake, answered with the requested
				// version when supported, otherwise the newest earlier one
				const requested = params.protocolVersion;
				reply({
					result: {
						protocolVersion:
							typeof requested === "string" && Mcp.#legacy.includes(requested)
								? requested
								: Mcp.#legacy[0],
						...this.#server(),
						serverInfo: this.#info(c),
					},
				});
				return;
			}

			// after `initialize`, an earlier version is only in the header
			const legacy =
				version === undefined &&
				header !== null &&
				Mcp.#legacy.includes(header);

			if (legacy) {
				if (method === "server/discover")
					throw new RpcError(-32601, "Method not found", 404);
				// earlier clients need not send them, but sent ones must match, so
				// a proxy routing on them sees the request that runs
				Mcp.#mirror(c, method, params, true);
			} else this.#validate(c, method, params, meta, version, header);

			const language = this.#language(c, meta, legacy);

			const { ttlMs, cacheScope, ...result } = await this.#dispatch(
				c,
				method,
				params,
				session,
				legacy,
			);

			reply({
				result: legacy
					? result
					: {
							resultType: "complete",
							ttlMs,
							cacheScope,
							...result,
							_meta: {
								[`${Mcp.#meta}serverInfo`]: this.#info(c),
								...(language.content && {
									[`${Mcp.#meta}contentLanguage`]: language.content,
								}),
							},
						},
			});

			if (language.content) {
				// the language a route answered in, which varies by the preference
				c.res.headers.set("content-language", language.content);
				c.res.headers.append("vary", "accept-language");
			}
		} catch (error) {
			if (!(error instanceof RpcError)) throw error;

			reply(
				{
					error: { code: error.code, message: error.message, data: error.data },
				},
				error.status,
			);
		}
	}

	/**
	 * A browser's request from another site, or by DNS rebinding: a site whose
	 * name resolves to this machine, so the user's browser sends its requests
	 * here, with the site as both host and origin. A browser request from this
	 * machine for another host is one.
	 *
	 * @param c Request context
	 * @returns `true` for a browser request from a site that is not this one
	 */
	static #foreign(c: Context) {
		const origin = c.req.headers.get(Header.name.origin);
		if (origin === null) return false;

		// a loopback address, never a name that starts like one, such as
		// `127.0.0.1.evil.example`. A URL writes an IPv4-mapped one in hex
		const local = (host: string) =>
			host === "localhost" ||
			host.endsWith(".localhost") ||
			/^\[?(?:::ffff:)?127(?:\.\d{1,3}){3}\]?$|^\[?::1\]?$|^\[?::ffff:7f[\da-f]{2}:[\da-f]{1,4}\]?$/i.test(
				host,
			);

		return (
			origin !== c.url.origin ||
			Boolean(c.ip && local(c.ip) && !local(c.url.hostname))
		);
	}

	/**
	 * Reads the user's language preference, which the routes a request calls
	 * receive as `Accept-Language`, as a person's browser sends it.
	 *
	 * @param c Request context
	 * @param meta Request `_meta`
	 * @param legacy An earlier protocol version, where it is only a header
	 * @returns The request's languages, the route's is set once it answers
	 */
	#language(c: Context, meta: Json, legacy: boolean) {
		const valid = (value: unknown): value is string =>
			typeof value === "string" && /^[\w*,;=. -]{1,256}$/.test(value);
		const header = c.req.headers.get("accept-language");
		const stated = legacy ? undefined : meta[`${Mcp.#meta}acceptLanguage`];

		if (stated !== undefined) {
			if (!valid(stated))
				throw new RpcError(-32602, "Invalid acceptLanguage", 400);
			// a proxy may remove the header, but one that is sent must be the same
			if (header !== null && header !== stated)
				throw Mcp.#mismatch("Accept-Language");
		}

		const accept = stated ?? (valid(header) ? header : undefined);
		const language: { accept?: string; content?: string } = accept
			? { accept }
			: {};
		this.#languages.set(c.req, language);

		return language;
	}

	/**
	 * @param c Request context
	 * @returns The session, or `null` without auth
	 */
	async #authorize(c: Context) {
		const { auth, path } = this.#options;
		if (!auth) return null;

		const session = await auth[Protocol.agents].bearer(
			c,
			new URL(path, c.url).href,
		);
		if (session) return session;

		c.res.headers.set(
			"www-authenticate",
			`Bearer resource_metadata="${new URL(Mcp.#discovery + path, c.url).href}"`,
		);
		throw new RpcError(-32001, "Unauthorized", 401);
	}

	/**
	 * @param c Request context
	 * @returns Parsed JSON-RPC message
	 */
	async #read(c: Context) {
		const [type] = Header.shift(c.req.headers.get(Header.name.type));
		if (type?.trim() !== Mime.type.json)
			throw new RpcError(-32700, "Expected application/json", 415);

		// read into memory, so within what the app allows a form's body there:
		// a tool's file arguments are in it
		const limit = this.#app!.memory;
		const text =
			Number(c.req.headers.get(Header.name.length)) > limit
				? undefined
				: await Mcp.#text(c.req, limit);
		if (text === undefined)
			// the limit, so an agent knows how far to shrink a file, which base64
			// makes about a third larger
			throw new RpcError(
				-32600,
				`Request too large: at most ${Mcp.#size(limit)}, with files sent as base64, about a third larger than the file`,
				413,
				{ limit },
			);

		const invalid = () => new RpcError(-32700, "Parse error", 400);
		if (text === null) throw invalid();

		let message: unknown;
		try {
			message = JSON.parse(text);
		} catch {
			throw invalid();
		}

		if (
			!message ||
			typeof message !== "object" ||
			Array.isArray(message) ||
			(message as Json).jsonrpc !== "2.0" ||
			typeof (message as Json).method !== "string" ||
			// MCP request IDs are strings or integers
			("id" in message &&
				typeof message.id !== "string" &&
				!Number.isSafeInteger(message.id))
		) {
			throw new RpcError(-32600, "Invalid request", 400);
		}

		return message as Json;
	}

	/**
	 * Its own function, so the body's bytes are let go once decoded: a
	 * variable that held them would keep them while the text is parsed.
	 *
	 * @param req Request
	 * @param limit Largest size in bytes
	 * @returns The body's text, `undefined` when it is too large, or `null`
	 * when it is not UTF-8
	 */
	static async #text(req: Request, limit: number) {
		const bytes = await Codec.body(req, limit);
		if (!bytes) return;
		try {
			return Codec.decode(bytes);
		} catch {
			return null;
		}
	}

	/**
	 * Checks the protocol version, and the headers a request must mirror from
	 * its body, for the 2026-07-28 version.
	 *
	 * @param c Request context
	 * @param method JSON-RPC method
	 * @param params Request params
	 * @param meta Request `_meta`, which carries the version and capabilities
	 * @param version Protocol version in `_meta`
	 * @param header `MCP-Protocol-Version` header
	 */
	#validate(
		c: Context,
		method: string,
		params: Json,
		meta: Json,
		version: unknown,
		header: string | null,
	) {
		const invalid = (field: string) =>
			new RpcError(
				-32602,
				`Invalid params: _meta needs ${Mcp.#meta}${field}`,
				400,
			);

		if (version === undefined) {
			// this version by its header, so what is missing is the field
			if (header !== null && Mcp.#versions.includes(header))
				throw invalid("protocolVersion");
		} else if (typeof version !== "string") {
			throw invalid("protocolVersion");
		} else if (header !== version) {
			// before the version is judged: a proxy routes on the header
			throw Mcp.#mismatch("MCP-Protocol-Version");
		}

		if (version === undefined || !Mcp.#versions.includes(version))
			throw new RpcError(-32022, "Unsupported protocol version", 400, {
				supported: [...Mcp.#versions, ...Mcp.#legacy],
				requested: version ?? header,
			});

		const capabilities = meta[`${Mcp.#meta}clientCapabilities`];
		if (
			!capabilities ||
			typeof capabilities !== "object" ||
			Array.isArray(capabilities)
		)
			throw invalid("clientCapabilities");

		Mcp.#mirror(c, method, params);
	}

	/**
	 * @param header Header that does not match the request
	 * @param part What it should match
	 * @returns The JSON-RPC error
	 */
	static #mismatch(header: string, part = "the request") {
		return new RpcError(
			-32020,
			`Header mismatch: ${header} does not match ${part}`,
			400,
		);
	}

	/**
	 * Checks the headers a request mirrors from its body.
	 *
	 * @param c Request context
	 * @param method JSON-RPC method
	 * @param params Request params
	 * @param optional Check only the headers that are sent
	 */
	static #mirror(c: Context, method: string, params: Json, optional?: boolean) {
		const sent = c.req.headers.get("mcp-method");
		if ((sent !== null || !optional) && sent !== method)
			throw Mcp.#mismatch("Mcp-Method", "the request method");

		const name =
			method === "tools/call" || method === "prompts/get"
				? params.name
				: undefined;

		if (name !== undefined) {
			let value = c.req.headers.get("mcp-name");
			if (value === null && optional) return;
			const encoded = value && /^=\?base64\?(.*)\?=$/.exec(value);
			if (encoded) {
				try {
					value = Codec.decode(Codec.Base64.decode(encoded[1]!));
				} catch {
					value = null;
				}
			}
			if (value !== name) throw Mcp.#mismatch("Mcp-Name");
		}
	}

	/**
	 * @param c Request context
	 * @returns Server name and version
	 */
	#info(c: Context) {
		const { title, description, websiteUrl, icons } = this.#options;

		return {
			name: this.#options.name ?? c.url.host,
			// required by the protocol, and only shown in clients
			version: this.#options.version ?? "1.0.0",
			...(title && { title }),
			...(description && { description }),
			...(websiteUrl && { websiteUrl }),
			...(icons?.length && { icons }),
		};
	}

	/** @returns Server capabilities and instructions */
	#server() {
		const { instructions } = this.#options;

		return {
			capabilities: { tools: {} },
			instructions:
				typeof instructions === "function" ? instructions() : instructions,
		};
	}

	/**
	 * @param c Request context
	 * @param method JSON-RPC method
	 * @param params Request params
	 * @param session Session the token authorizes
	 * @param legacy The request is of a version before 2026-07-28
	 * @returns Method result
	 */
	async #dispatch(
		c: Context,
		method: string,
		params: Json,
		session: unknown,
		legacy: boolean,
	): Promise<Json> {
		const cache = { ttlMs: 60_000, cacheScope: "public" };

		switch (method) {
			case "server/discover":
				return {
					supportedVersions: [...Mcp.#versions, ...Mcp.#legacy],
					...this.#server(),
					...cache,
				};
			case "ping":
				// removed in 2026-07-28
				if (legacy) return {};
				break;
			case "tools/list":
				return { tools: this.#tools(), ...cache };
			case "tools/call":
				return this.#call(c, params, session);
		}

		throw new RpcError(-32601, "Method not found", 404);
	}

	/**
	 * Listed for each request, so routes mounted after the endpoint are
	 * included. Mounted routes are final, so each one's definition is written
	 * once.
	 *
	 * @returns Tool definitions, from the app's current routes
	 */
	#tools() {
		const tools: Json[] = [];

		for (const route of this.#app!.routes) {
			if (!route[Routing.tooled]) continue;

			const defined = this.#defined.get(route);
			if (defined) {
				tools.push(defined);
				continue;
			}

			const { tool } = route;
			const name = tool.name();
			const { read } = tool;
			const shape = FormState.forms.get(route)?.shape;
			// names are unique, app.use() throws for two routes sharing one

			const properties: Json = {};
			const required = new Set<string>();

			if (shape) {
				const schema = Mcp.#json(Schema.object(shape));
				Object.assign(properties, schema.properties);
				for (const field of (schema.required ?? []) as string[])
					required.add(field);
				for (const name in shape)
					properties[name] = Mcp.#property(
						shape[name],
						properties[name] as Json,
					);
			}

			for (const [param, key] of Mcp.#params(route)) {
				const schema = route[Routing.schemas]?.[key];
				properties[param] = schema ? Mcp.#json(schema) : { type: "string" };
				required.add(param);
			}

			const definition: Json = {
				name,
				title: tool.title,
				description: tool.description,
				inputSchema: {
					type: "object",
					properties,
					...(required.size > 0 && { required: [...required] }),
					// a form takes only its fields. Other routes are left open: a
					// handler may read the query or the body itself
					...(shape && !read && { additionalProperties: false }),
				},
				// a tool that writes may change or delete what is there, unless
				// its route says it only adds, so a client may confirm it
				annotations: {
					title: tool.title,
					readOnlyHint: read,
					destructiveHint: tool.destructive,
					idempotentHint: tool.idempotent,
					openWorldHint: tool.openWorld,
				},
			};
			this.#defined.set(route, definition);
			tools.push(definition);
		}

		return tools;
	}

	/**
	 * A tool's arguments are JSON, so a file is sent as its contents, and a
	 * JSON field as the value it parses, not a string of it.
	 *
	 * @param field Form field
	 * @param property The field's JSON Schema
	 * @returns The JSON Schema of the argument an agent sends for it
	 */
	static #property(field: Field.Any, property: Json): Json {
		const { item } = field;

		if (item) {
			// each item of a list, as its own fields are sent
			const items = property.items as Json | undefined;
			if (!items) return property;
			if (Fields.is(item))
				return { ...property, items: Mcp.#property(item, items) };

			const cells = { ...(items.properties as Json) };
			for (const key of Object.keys(item))
				cells[key] = Mcp.#property(item[key]!, cells[key] as Json);
			return { ...property, items: { ...items, properties: cells } };
		}

		if (field.type === "file")
			return field.parts > 1
				? { ...property, items: Mcp.#file }
				: {
						...property,
						...Mcp.#file,
						// the field's own, such as a size limit, then how to send it
						description: Prose.join(
							property.description as string | undefined,
							Mcp.#file.description,
						),
					};

		if (Fields.whole(field)) {
			const {
				type: _,
				contentMediaType: __,
				contentSchema,
				...keywords
			} = property;
			return { ...(contentSchema as Json), ...keywords };
		}

		return property;
	}

	/**
	 * @param route Route a tool calls
	 * @returns Pattern parameters by the argument that fills them, `wildcard`
	 * fills `*`
	 */
	static #params(route: Route) {
		return new Map(
			Array.from(route.pattern.matchAll(Routing.parameters), ([, name]) =>
				name ? [name, name] : ["wildcard", "*"],
			),
		);
	}

	/** A file as a tool argument, for a file field */
	static readonly #file = {
		type: "object",
		description:
			"A file. Send its contents as `text`, or as `base64` when it is not text.",
		properties: {
			name: { type: "string", description: "File name, such as notes.txt" },
			type: { type: "string", description: "Media type, such as text/plain" },
			text: { type: "string" },
			base64: { type: "string", contentEncoding: "base64" },
		},
		required: ["name"],
	};

	/**
	 * @param bytes Size in bytes
	 * @returns The size to read, such as `4 MB`
	 */
	static #size(bytes: number) {
		return bytes >= Size.mb
			? `${+(bytes / Size.mb).toFixed(1)} MB`
			: `${Math.ceil(bytes / Size.kb)} KB`;
	}

	/**
	 * @param field Form field
	 * @returns `true` for a field of lines, `Field.textarea().lines()`, also when made
	 * optional
	 */
	static #lines(field: Field.Any) {
		if (field.tag !== "textarea") return false;

		return Validation.base(field.def).type === "array";
	}

	/**
	 * @param value Tool argument for a file field
	 * @returns The file, `undefined` when the argument does not describe one
	 */
	static #upload(value: unknown) {
		if (typeof value !== "object" || !value) return;

		const argument = value as Json;
		const { name, type, text, base64 } = argument;
		if (typeof name !== "string" || !name) return;

		let contents: string | Uint8Array<ArrayBuffer>;
		if (typeof text === "string") contents = text;
		else if (typeof base64 !== "string") return;
		else {
			try {
				contents = Codec.Base64.decode(base64);
			} catch {
				// not base64
				return;
			}
		}

		// the request's message stays reachable until the route answers, so
		// its contents would be held twice: as the file, and as its text
		delete argument.text;
		delete argument.base64;
		return new File(
			[contents],
			name,
			typeof type === "string" ? { type } : undefined,
		);
	}

	/**
	 * @param schema Schema
	 * @returns JSON Schema for the accepted input
	 */
	static #json(schema: Schema<unknown>) {
		const { $schema: _, ...json } = schema.toJsonSchema({
			io: "input",
			unrepresentable: "any",
		}) as Json;
		return json;
	}

	/**
	 * Calls a route as the agent's user.
	 *
	 * @param c Request context
	 * @param params `tools/call` params
	 * @param session Session the token authorizes
	 * @returns Tool result
	 */
	async #call(c: Context, params: Json, session: unknown) {
		// only the tool called: the list builds every tool's JSON Schema, which
		// for an app with many tools is megabytes for each call
		const route =
			typeof params.name === "string"
				? this.#app!.tools.get(params.name)
				: undefined;
		if (!route) throw new RpcError(-32602, `Unknown tool: ${params.name}`);
		const pathParams = Mcp.#params(route);

		const args = (params.arguments ?? {}) as Json;
		if (typeof args !== "object" || Array.isArray(args))
			throw new RpcError(-32602, "Tool arguments must be an object");

		// reported like the form's issues, where a browser would get a 404
		const issues: { path: string; message: string }[] = [];
		for (const [param, key] of pathParams) {
			const value = args[param];
			for (const { message } of typeof value === "string" ||
			typeof value === "number"
				? (route[Routing.schemas]?.[key]?.parse(String(value)).issues ?? [])
				: [{ message: "Required field" }])
				issues.push({ path: param, message });
		}
		if (issues.length) return Mcp.#result(Mcp.#issues(issues), true);

		let url: URL | undefined;
		try {
			url = new URL(
				route.url({
					params: Object.fromEntries(
						Array.from(pathParams, ([param, key]) => [
							key,
							String(args[param]),
						]),
					),
				} as never),
				c.url.origin,
			);
		} catch (error) {
			// a value such as `..` or `/host` would leave its place in the path,
			// and one with a lone surrogate cannot be encoded
			if (!(error instanceof TypeError || error instanceof URIError))
				throw error;
		}

		// a more specific pattern could select another route
		if (!url || this.#app!.find(route.method, url.pathname)?.route !== route)
			return Mcp.#result(`Parameters do not match ${route.pattern}`, true);

		const read = route.method === Method.get;
		const entries: [name: string, value: string | File][] = [];

		const shape = FormState.forms.get(route)?.shape;

		if (shape && !read) {
			// named here, the form would only count one part too many
			const unexpected = Object.keys(args).filter(
				(name) => !Object.hasOwn(shape, name) && !pathParams.has(name),
			);
			if (unexpected.length)
				return Mcp.#result(
					Mcp.#issues(
						unexpected.map((path) => ({
							path,
							message: "Unexpected argument",
						})),
					),
					true,
				);
		}

		// a streamed field is read last, after every other part, so it is sent
		// last, as a browser's form puts its file after the fields before it
		const ordered = Object.entries(args).sort(
			([a], [b]) =>
				Number(Boolean(shape?.[a]?.streaming)) -
				Number(Boolean(shape?.[b]?.streaming)),
		);

		// a list repeats its name for each value, so a small request could name
		// far more than it sent
		const limit = this.#app!.memory;
		let size = 0;

		for (const [name, value] of ordered) {
			const field =
				shape && Object.hasOwn(shape, name) ? shape[name] : undefined;
			// a parameter is in the path, and also sent when a field has its name
			if (pathParams.has(name) && !field) continue;

			for (const [at, item, leaf] of Submission.entries(field, name, value)) {
				size += at.length;
				if (!read && leaf?.type === "file") {
					const file = Mcp.#upload(item);
					if (!file)
						return Mcp.#result(
							Mcp.#issues([
								{
									path: at,
									message:
										"Expected a file: its name, and its contents as text or base64",
								},
							]),
							true,
						);
					entries.push([at, file]);
				} else {
					const text = Submission.sent(item);
					size += text.length;
					if (read) url.searchParams.append(at, text);
					else entries.push([at, text]);
				}

				if (size > limit)
					return Mcp.#result(
						`413\n\nArguments too large: at most ${Mcp.#size(limit)} with each value named`,
						true,
					);
			}
		}

		return this.#fetch(
			c,
			session,
			url,
			read ? undefined : { method: route.method, ...Mcp.#form(entries) },
			// the form's fields among the arguments, which are all a write updates
			new Set(
				Object.keys(args).filter((name) => shape && Object.hasOwn(shape, name)),
			),
		);
	}

	/**
	 * @param entries Names and values of a form
	 * @returns Its request body, with the headers that describe it
	 */
	static #form(
		entries: readonly [name: string, value: string | File][],
	): Omit<Send, "method"> {
		const boundary = `----ovr${crypto.randomUUID()}`;
		/** Line breaks are sent as a browser sends them */
		const lines = (text: string) => text.replace(/\r\n?|\n/g, "\r\n");
		let body = "";

		for (const [name, value] of entries) {
			if (
				typeof value !== "string" ||
				body.length + value.length > Mcp.#whole
			) {
				// a file or a long text is not copied into one body, so the
				// platform writes the form
				const form = new FormData();
				for (const [name, value] of entries) form.append(name, value);
				return { body: form };
			}

			const escaped = lines(name)
				.replaceAll("\r\n", "%0D%0A")
				.replaceAll('"', "%22");
			body += `--${boundary}\r\nContent-Disposition: form-data; name="${escaped}"\r\n\r\n${lines(value)}\r\n`;
		}

		// text alone is written whole, with its length, so the route reads it at
		// once, and not in a chunk for every part
		const bytes = Codec.encode(`${body}--${boundary}--\r\n`);
		return {
			body: bytes,
			headers: {
				[Header.name.length]: String(bytes.length),
				[Header.name.type]: `multipart/form-data; boundary=${boundary}`,
			},
		};
	}

	/**
	 * @param url Address of a route that answers with an event stream
	 * @returns What to tell the agent, a stream may never end so it is not read
	 */
	#stream(url: URL) {
		return this.#options.auth
			? `This is a live event stream, which is not read through this connection. It needs the user's sign-in, so the user can open it in their browser: ${url.href}`
			: `This is a live event stream. Request the address yourself to read its events as they arrive, and close the connection to stop: ${url.href}`;
	}

	/**
	 * @param c Request context
	 * @returns The name of the tool a form submits to, so the page an agent
	 * reads points to the tool instead of repeating its fields, and the fields
	 * whose choices only the page lists
	 */
	#tool(c: Context) {
		return (method: string, action: URL) => {
			const match = this.#find(c, method, action);
			if (!match?.route[Routing.tooled]) return;
			const name = match.route.tool.name();

			// the address's parameters, as the arguments the tool takes them by
			const args: Record<string, string> = {};
			for (const param in match.params)
				args[param === "*" ? "wildcard" : param] = match.params[param]!;

			// choices from a schema, given as the form renders, and the fields
			// an agent sends as an array, which the page shows as rows or lines
			const choices = new Set<string>();
			const lists = new Set<string>();
			const shape = FormState.forms.get(match.route)?.shape;
			const rendered = (field: Field.Any) => field.options?.length === 0;

			for (const name in shape) {
				const field = shape[name]!;
				const { item } = field;

				if (!item) {
					if (rendered(field)) choices.add(name);
					if (Mcp.#lines(field)) lists.add(name);
					continue;
				}

				lists.add(name);
				if (Fields.is(item)) {
					if (rendered(item)) choices.add(name);
				} else {
					for (const key of Object.keys(item))
						if (rendered(item[key])) choices.add(`${name}.${key}`);
				}
			}

			return { name, args, choices, lists };
		};
	}

	/**
	 * @param c Request context
	 * @param url URL to read
	 * @returns `true` if the URL is a page agents can read
	 */
	#readable(c: Context, url: URL) {
		return Boolean(this.#find(c, Method.get, url)?.route.description);
	}

	/**
	 * @param c Request context
	 * @param method Request method
	 * @param url URL of a page of the app
	 * @returns The route that answers it, `undefined` for another site's
	 */
	#find(c: Context, method: string, url: URL) {
		// credentials are no part of a page's address
		if (url.origin === c.url.origin && !url.username && !url.password)
			return this.#app!.find(method, url.pathname);
	}

	/** Media types read as text, any other is a file */
	static readonly #texts =
		/^text\/|[/+](?:json|xml)$|^application\/(?:javascript|x-www-form-urlencoded)$/i;

	/**
	 * @param res Response from a route
	 * @returns The body, bounded in size: its text, or a file such as an image
	 * or a PDF in base64
	 */
	static async #body(
		res: Response,
	): Promise<{
		type?: string | null;
		text?: string;
		blob?: string;
		live?: boolean;
	}> {
		const [type] = Header.shift(res.headers.get(Header.name.type));

		if (res.ok && type?.toLowerCase() === "text/event-stream") {
			// not read, it may never end: the route stops here
			await res.body?.cancel();
			return { type, live: true };
		}

		const bytes = await Codec.read(res.body, Mcp.#output);
		if (!bytes) throw new RpcError(-32603, "Response too large");

		if (!type || Mcp.#texts.test(type)) {
			try {
				return { type, text: Codec.decode(bytes) };
			} catch {
				// not text after all
			}
		}

		return {
			type: type || "application/octet-stream",
			blob: Codec.Base64.encode(bytes),
		};
	}

	/**
	 * Requests a page of the app as the agent.
	 *
	 * @param c Request context
	 * @param session Session the token authorizes
	 * @param url URL to request
	 * @param init Method and body
	 * @param sent The fields the tool call gave, which are all it updates
	 * @returns The response
	 */
	async #run(
		c: Context,
		session: unknown,
		url: URL,
		init?: Send,
		sent?: ReadonlySet<string>,
	) {
		const language = this.#languages.get(c.req);
		const req = new Request(url, {
			...init,
			headers: {
				...init?.headers,
				accept: Mime.type.md,
				origin: c.url.origin,
				"sec-fetch-site": "same-origin",
				...(language?.accept && { "accept-language": language.accept }),
			},
			signal: c.req.signal,
		});
		RequestState.agent.set(req, {
			session,
			tool: this.#tool(c),
			...(sent && { sent }),
		});
		const res = await this.#app!.fetch(req, { ip: c.ip });
		// the last page read, after any redirects
		const content = res.headers.get("content-language");
		if (language && content) language.content = content;
		return res;
	}

	/**
	 * Calls the app as the agent. A read follows redirects to pages it can
	 * read, and a write that redirects is answered with where.
	 *
	 * @param c Request context
	 * @param session Session the token authorizes
	 * @param url URL to request
	 * @param init Method and body
	 * @param sent The fields the tool call gave, which are all it updates
	 * @returns Tool result
	 */
	async #fetch(
		c: Context,
		session: unknown,
		url: URL,
		init?: Send,
		sent?: ReadonlySet<string>,
	) {
		let redirected: URL | undefined;
		/** The call writes, so a redirect from it means it was done */
		const wrote = init !== undefined;
		for (let i = 0; ; i++) {
			const res = await this.#run(c, session, url, init, sent);

			const location = res.headers.get(Header.name.loc);

			if (location && res.status >= 300 && res.status < 400) {
				await res.body?.cancel();
				const next = new URL(location, url);
				const readable = this.#readable(c, next);

				// a read follows it, as a browser does. A write that redirects is
				// done, and the agent is told where: the page it goes to, such as a
				// whole list after deleting one item, is its to read if it wants
				if (readable && i < Mcp.#redirects && !wrote) {
					url = redirected = next;
					continue;
				}

				// a 307 or 308 sends the write on as it is, to be done there: it
				// is followed with its method and body, to another of the app's
				// tools, since agents call no other route
				if (
					wrote &&
					(res.status === 307 || res.status === 308) &&
					this.#find(c, init.method, next)?.route[Routing.tooled] &&
					i < Mcp.#redirects
				) {
					url = next;
					continue;
				}

				// another site is where the app sends the user, such as a checkout,
				// but the address of a page of this app that agents cannot read
				// stays private, with any token in it
				return Mcp.#result(
					next.origin !== c.url.origin
						? `Redirected to ${next.href}`
						: readable
							? `Redirected to ${next.pathname}${next.search}`
							: "Redirected",
				);
			}

			if (res.status >= 500) throw await Mcp.#failed(res);

			const { type, text, blob, live } = await Mcp.#body(res);

			if (live)
				return Mcp.#result(
					this.#stream(url),
					false,
					// a link only where the agent can open it
					this.#options.auth
						? undefined
						: {
								type: "resource_link",
								uri: url.href,
								name: url.pathname,
								mimeType: type,
							},
				);

			const [kind] = type?.split("/") ?? [];
			// a page the route sends as a file to download, such as one to
			// print: the agent gets the file, not its text to read
			const disposition = res.headers.get("content-disposition") ?? "";
			if (text !== undefined && res.ok && /^\s*attachment/i.test(disposition))
				return Mcp.#result(
					// the file's name, without what could read as more than a name
					(/filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? "")
						.replace(/[^\w .-]+/g, "_")
						.slice(0, 100),
					false,
					{
						type: "resource",
						resource: { uri: url.href, mimeType: type, text },
					},
				);

			// JSON a route answers with, such as `c.json()`, is also given as
			// data, so a client need not parse the text. Only an object: the
			// protocol's structured content is one
			let data: unknown;
			if (res.ok && text && /^application\/(.+\+)?json$/i.test(type ?? "")) {
				try {
					data = JSON.parse(text);
				} catch {
					// said to be JSON and is not, so it stays text
				}
			}

			return {
				...Mcp.#result(
					[
						// the page a read was sent to, which is not a write having happened
						redirected && `Read ${redirected.pathname}${redirected.search}`,
						!res.ok && Mcp.#status(res),
						text,
					]
						.filter(Boolean)
						.join("\n\n"),
					!res.ok,
					// a file, as a person would download or see it
					blob === undefined
						? undefined
						: kind === "image" || kind === "audio"
							? { type: kind, data: blob, mimeType: type }
							: {
									type: "resource",
									resource: { uri: url.href, mimeType: type, blob },
								},
				),
				...(data !== null &&
					typeof data === "object" &&
					!Array.isArray(data) && { structuredContent: data }),
			};
		}
	}

	/**
	 * @param res Response that is not a success
	 * @returns Its status, and when to try again if it says, such as a rate limit's
	 */
	static #status(res: Response) {
		const retry = res.headers.get("retry-after");
		return [
			`${res.status} ${res.statusText}`.trim(),
			// seconds, or a date
			retry &&
				`Retry after ${/^\d+$/.test(retry) ? `${retry} seconds` : retry}`,
		]
			.filter(Boolean)
			.join("\n\n");
	}

	/**
	 * A server error is the app's to fix, not something the agent can act on
	 * as it can on a form's issues, so it is a protocol error and not a result.
	 * The app's own error page stays with the app.
	 *
	 * @param res Response the app answered a failure with
	 * @returns The JSON-RPC internal error
	 */
	static async #failed(res: Response) {
		await res.body?.cancel();
		return new RpcError(-32603, "Internal error", 200, { status: res.status });
	}

	/**
	 * @param issues Issues with the call's arguments, found before its route runs
	 * @returns Message for the agent with each one, as `c.reject()` answers
	 */
	static #issues(issues: readonly unknown[]) {
		return `422\n\n${JSON.stringify({ issues })}`;
	}

	/**
	 * @param text Text for the agent
	 * @param isError The call failed
	 * @param file A file the route answered with, after the text if any
	 * @returns Tool result
	 */
	static #result(text: string, isError = false, file?: Json) {
		return {
			content: [
				...(text || !file ? [{ type: "text", text }] : []),
				...(file ? [file] : []),
			],
			isError,
		};
	}
}
