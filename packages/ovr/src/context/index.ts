import type { App } from "../app/index.js";
import { Cookie, type Cookie as CookieType } from "../cookie/index.js";
import {
	Address,
	type Field,
	Form as FormSchema,
	FormState,
} from "../form/index.js";
import { type Options, Writer } from "../markdown/index.js";
import type { Middleware } from "../middleware/index.js";
import { Multipart } from "../multipart/index.js";
import { Render } from "../render/index.js";
import { Route } from "../route/index.js";
import { Schema } from "../schema/index.js";
import { Checksum, Header, Method, Mime, type Util } from "../util/index.js";

/** Session and tool information associated with a request. */
export class RequestState {
	/** Requests an agent makes through an MCP tool, with the session its token authorizes */
	static readonly agent = new WeakMap<
		Request,
		{
			readonly session?: unknown;
			/** The fields the tool call gave, which are all it updates */
			readonly sent?: ReadonlySet<string>;
			/** The tool a form submits to and its arguments, so a page points to it */
			readonly tool?: Options[typeof Writer.tools];
		}
	>();

	/** Reads a request's session, set by a mounted `Auth` */
	static readonly sessions = Symbol("sessions");
}

/** A memoized function's results: by each argument in turn, then `returned` */
type Results = Map<unknown, unknown>;

/** Properties to build the final `Response` with once middleware has run. */
class PreparedResponse {
	/**
	 * `body` used to create the `Response`.
	 *
	 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/API/Response/Response#body)
	 */
	body?: BodyInit | null;

	/**
	 * `status` used to create the `Response`.
	 *
	 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status)
	 */
	status?: number | undefined;

	/**
	 * `Headers` used to create the `Response`.
	 *
	 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/API/Headers)
	 */
	headers = new Headers();
}

export namespace Context {
	export namespace Cookie {
		/** Options of a cookie */
		export type Options = CookieType.Options;
	}

	/** A signed-in user's revocable session. */
	export interface Session {
		/**
		 * Opaque session ID: a browser session's row ID in `auth_sessions`, or
		 * for an agent's tool call, a hash of its access token.
		 */
		readonly id: string;
		/** User ID. */
		readonly user: string;
		/** Time in milliseconds the session ends unless it is used, which renews it. */
		readonly expiration: number;
		/**
		 * Time in milliseconds the person signed in, in this browser, with a
		 * passkey or a sign-in link. Compare it to ask for a recent sign-in,
		 * such as before changing an account's email. An agent's tool call has
		 * none.
		 */
		readonly started?: number;
		/**
		 * The agent making the request for the user, through a tool call:
		 * its client ID, which `auth.disconnect` takes, and the name it gave
		 * itself when the user approved it, which is not verified. A person's
		 * own request has none.
		 */
		readonly agent?: { readonly id: string; readonly name: string };
	}

	/**
	 * Context.data return type: `null` for a route without fields, and either
	 * where the fields are not known, such as in middleware written on its own.
	 *
	 * @template S Form shape, `any` where it is not known
	 */
	export type Result<S extends Field.Shape> = 0 extends 1 & S
		? Parsed<Field.Shape> | null
		: [Field.Shape] extends [S]
			? null
			: Parsed<S>;

	/**
	 * Parsed fields, answered with `c.reject()` when they have issues.
	 *
	 * @template S Form shape
	 */
	type Parsed<S extends Field.Shape> = Util.Prettify<
		Field.Parse.Result<
			S,
			{},
			{
				/**
				 * The page the form was sent from, to return to once it is
				 * saved. A request that names none, such as an agent's or a
				 * GET form's, has none.
				 */
				readonly back?: URL | undefined;
			}
		>
	>;
}

/**
 * Request context.
 *
 * @template Params Parameters created from a route match
 * @template Shape Parsed form data shape
 */
export class Context<
	Params extends Record<string, unknown> = Record<string, unknown>,
	// any, so middleware written on its own fits a route with fields
	Shape extends Field.Shape = any,
> {
	/** Key of a memoized function's result, among those of its next arguments */
	static readonly #returned = Symbol("returned");

	/**
	 * Incoming `Request` to the server.
	 *
	 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/API/Request)
	 */
	readonly req: Request;
	/** Trusted client IP supplied by the server through App.fetch; never inferred from request headers. */
	readonly ip: string | undefined;

	/**
	 * Parsed `URL` created from `req.url`.
	 *
	 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/API/URL)
	 */
	readonly url: URL;

	/** Route pattern parameters */
	readonly params: Params = {} as Params; // set after match

	/** Matched `Route` instance */
	readonly route?: Route;

	/**
	 * `true` when an agent calls the route as a tool, through `Mcp`. The
	 * tool is `c.route.tool`, such as its name for a trace of each call.
	 */
	readonly mcp: boolean;

	/** Contains the arguments to used create the final `Response` */
	readonly res = new PreparedResponse();

	/** Get and set cookies, a cookie set with `maxAge: 0` is deleted. */
	get cookie() {
		return (this.#cookie ??= new Cookie(this));
	}

	/** Made when the request first reads or sets a cookie */
	#cookie: Cookie | undefined;

	/** Forwarded app options */
	readonly #options: App.Options;

	/** `Vary: Accept` is set */
	#varied = false;

	/** Cached result from `data()` to avoid re-reading request bodies. */
	#parsed?: Promise<Context.Result<Shape>>;

	/** Functions memoized for the request, each with its results by argument */
	#memos: Map<Function, Function> | undefined;

	/** Finishes `c.reject()`'s response as it is sent, if it is still the response */
	#rejected: (() => Promise<void>) | undefined;

	/** Session reader, set by `app.use(auth)` */
	declare [RequestState.sessions]?: () => Promise<Context.Session | null>;

	/**
	 * Creates a new `Context` with the current `Request`.
	 *
	 * @param req Request
	 * @param options The app's options
	 * @param ip Client IP the server gave `app.fetch`, never read from headers
	 */
	constructor(req: Request, options: App.Options, ip?: string) {
		this.req = req;
		this.ip = ip;
		this.url = new URL(req.url);
		this.mcp = RequestState.agent.has(req);
		this.#options = options;
	}

	/**
	 * Creates an HTML response.
	 *
	 * @param body HTML body
	 * @param status [HTTP response status code](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status)
	 */
	html(body: BodyInit | null, status?: number) {
		this.#respond(body, status, Header.utf8(Mime.type.html));
	}

	/**
	 * Creates a JSON response.
	 *
	 * @template D Data, not one JSON cannot write: a `bigint`, which it
	 * throws for, or `undefined`, a function, or a symbol, which it writes as
	 * nothing
	 * @param data passed into JSON.stringify to create the body
	 * @param status [HTTP response status code](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status)
	 */
	json<D>(
		data: D extends bigint | undefined | void | symbol | Function ? never : D,
		status?: number,
	) {
		this.#respond(JSON.stringify(data), status, Mime.type.json);
	}

	/**
	 * Creates a plain text response.
	 *
	 * @param body text body
	 * @param status [HTTP response status code](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status)
	 */
	text(body: BodyInit | null, status?: number) {
		this.#respond(body, status, Header.utf8(Mime.type.text));
	}

	/**
	 * Responds with Markdown when the request asks for Markdown, such as an
	 * agent's, instead of the Markdown written from the page. Use it for a page
	 * that is a Markdown document, so agents read its source.
	 *
	 * ```tsx
	 * if (c.markdown(post.body)) return;
	 *
	 * return <Post post={post} />;
	 * ```
	 *
	 * @param body Markdown body
	 * @param status [HTTP response status code](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status)
	 * @returns `true` if it responded, otherwise the page renders for the browser
	 */
	markdown(body: BodyInit | null, status?: number) {
		if (!this.#markdown()) return false;

		this.#respond(body, status, Header.utf8(Mime.type.md));

		return true;
	}

	/**
	 * @param body Response body
	 * @param status HTTP response status code
	 * @param type `Content-Type` of the body
	 */
	#respond(body: BodyInit | null, status: number | undefined, type: string) {
		// another answer replaces `c.reject()`'s
		this.#rejected = undefined;
		this.res.body = body;
		this.res.status = status;
		this.res.headers.set(Header.name.type, type);
	}

	/**
	 * Creates a redirect response.
	 *
	 * @template L Location: a URL, or a route without parameters
	 * @param location redirect `Location` header
	 * @param status HTTP status code
	 *
	 * - [301 Moved Permanently](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/301)
	 * - [302 Found](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/302) (default)
	 * - [303 See Other](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/303)
	 * - [307 Temporary Redirect](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/307)
	 * - [308 Permanent Redirect](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/308)
	 */
	redirect<L extends string | URL | Route>(
		// a route with parameters needs values, which only route.url() is given
		location: L extends Route<infer P>
			? P extends `${string}${":" | "*"}${string}`
				? never
				: L
			: L,
		status: 301 | 302 | 303 | 307 | 308 = 302,
	) {
		this.#rejected = undefined;
		this.res.body = null;
		this.res.status = status;
		this.res.headers.set(
			Header.name.loc,
			// a header is ASCII: a path such as `/東京` is sent percent-encoded,
			// and what is already encoded stays as written
			(location instanceof Route ? location.url() : String(location)).replace(
				/[^\x21-\x7e]+/gu,
				encodeURIComponent,
			),
		);
	}

	/**
	 * Generates an etag from a checksum of the string provided.
	 * If the etag matches, sets the response to not modified, or for a
	 * method other than GET or HEAD, such as a PUT that must not overwrite,
	 * to precondition failed.
	 *
	 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/ETag)
	 *
	 * @param string string to check
	 * @returns `true` if the etag matches, `false` otherwise
	 */
	etag(string: string) {
		const etag = `"${Checksum.djb2(string)}"`;

		this.res.headers.set(Header.name.etag, etag);

		const none = this.req.headers.get(Header.name.none);

		// the tag has its quotes, so it is found whole in a list or after `W/`
		if (none === "*" || none?.includes(etag)) {
			this.res.body = null;
			// RFC 9110 13.1.2
			this.res.status =
				this.req.method === Method.get || this.req.method === Method.head
					? 304
					: 412;

			return true;
		}

		return false;
	}

	/**
	 * Parse a multipart request.
	 *
	 * _Prefer_ `Context.data()` _when possible to parse
	 * with a type-safe schema._
	 *
	 * @param options Overrides the app's multipart options for this request
	 * @returns The parser, which yields each `Part` as it is read
	 * @example
	 *
	 * ```ts
	 * import { Route } from "ovr";
	 *
	 * const post = Route.post("/posts").use(async (c) => {
	 * 	for await (const part of c.multipart()) {
	 * 		if (part.name === "email") {
	 * 			// ...
	 * 		}
	 * 	}
	 * })
	 * ```
	 */
	multipart(options?: Multipart.Options) {
		return new Multipart(this.req, { ...this.#options.multipart, ...options });
	}

	/**
	 * Read the signed-in user's session, or `null` when nobody is signed
	 * in. A component can read it too. In an agent's tool call, it is the
	 * session of the user who approved the agent. Requires `app.use(auth)`.
	 * For a route that needs someone signed in, use `auth.guard`.
	 *
	 * ```ts
	 * const session = await c.session();
	 * if (session) session.user;
	 * ```
	 *
	 * @returns The session, or `null`
	 */
	session() {
		const read = this[RequestState.sessions];
		if (!read)
			throw new TypeError("Mount Auth with app.use(auth) to read sessions");
		return read();
	}

	/**
	 * Shares a function's result for the rest of the request: called again
	 * with the same arguments, it returns what it returned the first time. So
	 * components that each read the same rows query once, without the page
	 * reading them to pass down.
	 *
	 * ```tsx
	 * const userOf = (id: string) => sql`...`.parse(users);
	 *
	 * async function Byline(props: { user: string }, c: Context) {
	 * 	const [user] = await c.memo(userOf)(props.user);
	 * }
	 * ```
	 *
	 * Results are kept by the function and its arguments, compared as `===`
	 * does, so give it a function defined once, and not an object made for
	 * the call. A promise is shared as it is, so calls made at the same time
	 * wait for one result, and one that rejects does for each of them.
	 *
	 * @template A Arguments of the function
	 * @template R What it returns
	 * @param fn Function to share the results of
	 * @returns The function, which runs once for each set of arguments
	 */
	memo<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
		let memoized = this.#memos?.get(fn) as ((...args: A) => R) | undefined;

		if (!memoized) {
			const root: Results = new Map();

			memoized = (...args) => {
				let results = root;

				for (const arg of args) {
					let next = results.get(arg) as Results | undefined;
					if (!next) results.set(arg, (next = new Map()));
					results = next;
				}

				if (!results.has(Context.#returned))
					results.set(Context.#returned, fn(...args));

				return results.get(Context.#returned) as R;
			};

			(this.#memos ??= new Map()).set(fn, memoized);
		}

		return memoized;
	}

	/**
	 * Parse route form data: from the search params of a GET or HEAD request,
	 * and from the multipart body of any other.
	 *
	 * @param options Multipart options for requests with a body
	 * @returns Parsed form data, or its issues to answer with `c.reject()`
	 */
	async data(options?: Multipart.Options): Promise<Context.Result<Shape>> {
		return (this.#parsed ??= (async () => {
			// GET and HEAD carry their fields in the URL, every other method in its body
			const post =
				this.req.method !== Method.get && this.req.method !== Method.head;
			const form = this.route && FormState.forms.get(this.route);

			if (!form) return null as Context.Result<Shape>;

			// a body too large or not form data throws, for the handler to answer
			const result = await form.parse(
				post
					? this.multipart({
							// the form's, within the app's own limit
							parts: Math.min(
								form.parts,
								this.#options.multipart?.parts ?? Infinity,
							),
							...options,
						})
					: this.url.searchParams,
				[],
				RequestState.agent.get(this.req)?.sent,
			);

			return (
				result.issues ? result : Object.assign(result, { back: this.#back() })
			) as Context.Result<Shape>;
		})());
	}

	/**
	 * @returns The page a form was sent from, when a POST names one of this
	 * origin
	 */
	#back() {
		const from =
			this.req.method !== Method.get &&
			this.req.method !== Method.head &&
			this.url.searchParams.get(FormSchema.params[0]);
		if (!from) return;

		try {
			const url = new URL(from, this.url);

			// a path that starts with `//` is another host's once it is
			// written without its origin
			if (url.origin !== this.url.origin || url.pathname.startsWith("//"))
				return;

			return FormSchema.clean(url);
		} catch {
			// not an address
		}
	}

	/**
	 * Answers a form sent with issues: those `c.data()` found, and any of
	 * your own, such as a value already taken.
	 *
	 * - A browser is redirected with a 303 back to the page the form was sent
	 *   from, where the form shows each message and what was typed.
	 * - An agent's tool call gets a 422 with each field's issue, as
	 *   `{ issues: [{ path, message }] }`, to fix its call with.
	 *
	 * It sets the response now. What it keeps for the form to show is written
	 * as the response is sent, and only when the response is still this one:
	 * a later middleware that answers otherwise, such as with a 404, replaces it.
	 *
	 * ```ts
	 * const result = await c.data();
	 * if (result.issues) return c.reject();
	 *
	 * if (await taken(result.data.email))
	 * 	return c.reject({ email: "Already registered" });
	 * ```
	 *
	 * @param messages Your own message for each field
	 * @throws For a GET form, which answers its issues with a 422 and its page.
	 * As the response is sent, without issues to answer
	 */
	reject(messages: Field.Parse.Messages<Shape> = {}) {
		const form = this.route && FormState.forms.get(this.route);
		if (!form) throw new TypeError("c.reject() answers a route with fields");
		if (this.req.method === Method.get || this.req.method === Method.head)
			throw new TypeError(
				"c.reject() answers a form sent with POST, a GET form answers its issues with a 422 and its page",
			);

		const { res } = this;

		/** @returns The parse result and every issue to answer */
		const found = async () => {
			const result = (await this.data())!;
			const issues: Schema.Issue[] = [...(result.issues ?? [])];
			for (const [name, message] of Object.entries(messages))
				if (typeof message === "string")
					issues.push(new Schema.Issue("valid", [name], message));
			const [first, ...rest] = issues;
			if (!first)
				throw new TypeError(
					"c.reject() needs issues: c.data() found none, and no messages were given",
				);

			return { result, issues: [first, ...rest] as Schema.Issue.List };
		};

		if (this.mcp) {
			this.#respond(null, 422, Mime.type.json);

			this.#rejected = async () => {
				if (res.status !== 422 || res.body !== null) return;

				const { issues } = await found();
				res.body = JSON.stringify({
					issues: issues.map((issue) => ({
						path: issue.path.map(String).join("."),
						message: issue.message,
					})),
				});
			};

			return;
		}

		const url = this.#back() ?? FormSchema.clean(new URL(this.url));
		// tells this submission from another tab's, or an earlier one
		const id = crypto.randomUUID().slice(0, 8);
		// added to the search as it was written, which `searchParams` would rewrite
		url.search = `${url.search || "?"}${url.search ? "&" : ""}${FormSchema.params[1]}=${id}`;
		this.redirect(url, 303);
		const location = res.headers.get(Header.name.loc);

		this.#rejected = async () => {
			if (
				res.status !== 303 ||
				res.headers.get(Header.name.loc) !== location ||
				res.body !== null
			)
				return;

			const { result, issues } = await found();
			const state = await form.state(
				issues,
				result.issues ? result.values : FormState.submitted.get(result)?.(),
			);
			if (state !== undefined)
				// with the form it was sent to, the only one that shows it
				this.cookie.set(
					FormSchema.cookie,
					`${id}.${Address.write(this.url.pathname)}.${state}`,
					{
						maxAge: FormState.kept,
						httpOnly: true,
						sameSite: "Strict",
						secure: true,
					},
				);
		};
	}

	/**
	 * Dispatches the stack of `middleware` provided.
	 *
	 * @param middleware stack to run
	 * @param i current middleware index (default `0`)
	 * @returns return value of `middleware[i]`
	 */
	async #run(middleware: Middleware<any>[], i = 0) {
		const mw = middleware[i];

		if (!mw) return; // end of stack

		const r: unknown = await mw(this, () => this.#run(middleware, i + 1));
		const { res } = this;
		// a returned answer replaces `c.reject()`'s
		if (r !== undefined) this.#rejected = undefined;

		// resolve the return value
		if (r instanceof Response) {
			// overwrite
			res.body = r.body;
			res.status = r.status;

			// merge, each cookie is its own header, added to ones already set
			for (const [name, header] of r.headers) {
				if (name !== Header.name.set) res.headers.set(name, header);
			}
			for (const cookie of r.headers.getSetCookie())
				res.headers.append(Header.name.set, cookie);
		} else if (r !== undefined) {
			// something to stream, never rendered for HEAD, which has no body:
			// an event stream's would hold the request open
			const head = this.req.method === Method.head;
			const [mime] = Header.shift(res.headers.get(Header.name.type));

			if (!mime || mime === Mime.type.html) {
				// pages are HTML for browsers and Markdown for agents that ask for
				// it, but a file to download, such as a page to print, is HTML
				// for both
				const disp = res.headers.get(Header.name.disp);
				if ((!disp || !/^\s*attachment/i.test(disp)) && this.#markdown()) {
					res.body = head
						? null
						: new Render(
								{ markdown: r },
								{
									context: this,
									[Writer.tools]: RequestState.agent.get(this.req)?.tool,
								},
							).stream();
					res.headers.set(Header.name.type, Header.utf8(Mime.type.md));
					return;
				}
			}

			res.body = head
				? null
				: new Render(
						{ markup: r },
						{
							// other defined types are not markup, so they are not escaped
							raw: Boolean(mime && !Mime.markup(mime)),
							context: this,
						},
					).stream();

			if (!mime) {
				// default to HTML
				res.headers.set(Header.name.type, Header.utf8(Mime.type.html));
			}

			// do not overwrite/remove status - that way user can set it before returning
		}
	}

	/**
	 * The response depends on `Accept` once this is asked, so it varies by it.
	 *
	 * @returns `true` if the request asks for Markdown over HTML
	 */
	#markdown() {
		if (!this.#varied) {
			this.#varied = true;
			this.res.headers.append(Header.name.vary, "Accept");
		}

		const accept = this.req.headers.get(Header.name.accept);
		// only an explicit request, browsers accept */*
		if (!accept || !/text\/markdown/i.test(accept)) return false;
		const markdown = Header.quality(accept, Mime.type.md, true);

		return markdown > 0 && markdown >= Header.quality(accept, Mime.type.html);
	}

	/**
	 * Composes a stack of `middleware` into a `Response`.
	 *
	 * @param c Context
	 * @param middleware stack to compose
	 * @returns constructed `Response`
	 */
	static async compose(c: Context, middleware: Middleware[]) {
		await c.#run(middleware);
		await c.#rejected?.();

		const { res } = c;

		if (c.req.method === Method.head) {
			if (res.body instanceof ReadableStream) {
				// cancel unused stream to prevent leaks
				await res.body.cancel(Method.head);
			}

			res.body = null;
		}

		return new Response(
			res.body,
			// prevents users from setting the response during the stream
			// `Response` treats an explicitly undefined status as omitted
			Object.freeze(res) as ResponseInit,
		);
	}
}
