import type { Context as View } from "../context/read.js";
import {
	Address,
	type Field,
	Form as FormSchema,
	FormState,
} from "../form/index.js";
import { type JSX, jsx } from "../jsx/index.js";
import type { Middleware } from "../middleware/index.js";
import { Schema as ValueSchema } from "../schema/index.js";
import type { Trie } from "../trie/index.js";
import { Checksum, Method, Mime } from "../util/index.js";
import type { Util } from "../util/index.js";

/** Route configuration shared by the router, forms and tools. */
export class Routing {
	/** Finishes a route's configuration, `app.use(route)` calls it */
	static readonly freeze = Symbol("freeze");

	/** Internal protocol for an app and its endpoints, whether a route is a tool. */
	static readonly tooled = Symbol("tooled");

	/**
	 * Internal protocol for Auth, a route's `<form>` with no page to return to
	 * and nothing of a request: its own forms name where they go themselves.
	 */
	static readonly element = Symbol("element");

	/**
	 * Matches a pattern's parameters, as the router reads them: `:name` up to the
	 * next slash, anywhere in a segment, and a final `*`, the wildcard, which
	 * has no name. Internal to ovr.
	 */
	static readonly parameters = /:([^/]+?)(?=\/|\*?$)|\*$/g;

	/** Internal protocol for the MCP endpoint, to read a route's parameter schemas. */
	static readonly schemas = Symbol("schemas");
}

/**
 * Helper type to extract the route params (`:slug`) into a record.
 *
 * @template Pattern Route pattern to extract params from
 */
export type ExtractParams<Pattern extends string = string> =
	Pattern extends `${infer _Start}:${infer Param}/${infer Rest}`
		? { [k in Param | keyof ExtractParams<Rest>]: string }
		: Pattern extends `${infer _Start}:${infer Param}`
			? { [k in Param]: string }
			: Pattern extends `${infer _Rest}*`
				? { "*": string }
				: {};

/**
 * The last segment of a pattern, the only one a wildcard can end.
 *
 * @template P Route pattern
 */
type Last<P extends string> = P extends `${string}/${infer R}` ? Last<R> : P;

/**
 * `P`, or a message when a parameter runs into the wildcard, as in `/:id*`,
 * where nothing tells them apart.
 *
 * @template P Route pattern
 */
type Checked<P extends string> = string extends P
	? P
	: P extends `/${string}`
		? P extends `${string}${"?" | "#" | "\\" | " " | "\t" | "\n" | "//"}${string}`
			? "A route pattern is a path, such as /posts/:id, without a query or a fragment"
			: Last<P> extends `${string}:${string}*`
				? "Separate the parameter from the wildcard, as in /:id/*"
				: P
		: "A route pattern starts with /, such as /posts/:id";

/**
 * A character or sequence a path of the app's own cannot hold: a query,
 * a fragment, a scheme, a pattern, whitespace, or a segment that resolves
 * to another path
 */
type Unsafe =
	"\\" | "?" | "#" | ":" | "*" | " " | "\t" | "\n" | "//" | "/./" | "/../";

/** Whitespace `String.prototype.trim` removes */
type Space =
	| " "
	| "\t"
	| "\n"
	| "\v"
	| "\f"
	| "\r"
	| "\u00a0"
	| "\u1680"
	| "\u2000"
	| "\u2001"
	| "\u2002"
	| "\u2003"
	| "\u2004"
	| "\u2005"
	| "\u2006"
	| "\u2007"
	| "\u2008"
	| "\u2009"
	| "\u200a"
	| "\u2028"
	| "\u2029"
	| "\u202f"
	| "\u205f"
	| "\u3000"
	| "\ufeff";

/**
 * `S` without leading or trailing whitespace
 *
 * @template S String to trim
 */
type Trim<S extends string> = S extends
	`${Space}${infer R}` | `${infer R}${Space}`
	? Trim<R>
	: S;

/**
 * Helper type to insert a record of params into a resolved string.
 *
 * @template Pattern Route pattern to resolve
 * @template Params Params to insert into pattern
 */
export type InsertParams<
	Pattern extends string,
	Params extends Route.URLParams,
> = Pattern extends `${infer Start}:${infer Param}/${infer Rest}`
	? Param extends keyof Params
		? `${Start}${Params[Param]}/${InsertParams<Rest, Params>}`
		: Pattern
	: Pattern extends `${infer Start}:${infer Param}`
		? Param extends keyof Params
			? `${Start}${Params[Param]}`
			: Pattern
		: Pattern extends `${infer Start}*`
			? "*" extends keyof Params
				? `${Start}${Params["*"]}`
				: Pattern
			: Pattern;

export namespace Route {
	/** HTTP Method */
	export type Method =
		| "GET"
		| "HEAD"
		| "POST"
		| "PUT"
		| "DELETE"
		| "CONNECT"
		| "OPTIONS"
		| "TRACE"
		| "PATCH"
		| (string & {});

	/**
	 * How agents call a route, from `route.tool`. A route with no description
	 * is no tool: its `name()`, `title`, and `description` throw.
	 */
	export type Tool = {
		/**
		 * The tool's name, for example `post_posts_id_delete`, to name it in
		 * another route's description, a page, or a test.
		 *
		 * @returns The name
		 * @throws When the route has no description, so it is no tool
		 */
		readonly name: () => string;
		/** What a person is shown the tool as: the description's first sentence */
		readonly title: string;
		/** What the tool does */
		readonly description: string;
		/** Only reads, a GET; other tools may change data, so agents can confirm them */
		readonly read: boolean;
		/** May change or delete what is there, so agents can confirm it; never a tool that reads */
		readonly destructive: boolean;
		/** Called again with the same arguments, leaves the same result, so a client can retry it; always a tool that reads */
		readonly idempotent: boolean;
		/** Reaches the public, or systems the app does not control */
		readonly openWorld: boolean;
	};

	/**
	 * Schemas for route pattern parameters, keyed by parameter name.
	 *
	 * @template Pattern Route pattern
	 */
	export type ParamSchemas<Pattern extends string> = {
		readonly [K in keyof ExtractParams<Pattern>]?: ValueSchema<unknown>;
	};

	/**
	 * Route parameters after their schemas convert them.
	 *
	 * @template Params Current parameters
	 * @template P Parameter schemas
	 */
	export type Converted<Params, P> = Util.Prettify<
		Omit<Params, keyof P> & { [K in keyof P]: ValueSchema.Infer<P[K]> }
	>;

	// these types are needed for proper JSDoc on `get` and `post` return types
	/**
	 * Helper type for a route with a `<Button>` component.
	 *
	 * @template Pattern Route pattern
	 */
	type WithButton<Pattern extends string = string> = {
		/** `<button>` component with preset `formaction` and `formmethod` attributes */
		readonly Button: Route.Button<Pattern>;
	};

	/**
	 * Helper type for a route with a `<Form>` component.
	 *
	 * @template Pattern Route pattern
	 * @template Shape Form field shape
	 */
	type WithForm<
		Pattern extends string = string,
		Shape extends Field.Shape = any,
	> = {
		/**
		 * `<form>` that submits to the route, with its fields, if it has any,
		 * and a submit button, unless it is given children. A refused
		 * submission comes back to the page it is on, which shows what was
		 * sent and what was wrong with it.
		 *
		 * ```tsx
		 * <update.Form params={{ id }} values={post} />
		 *
		 * // to lay out the fields, give it a function
		 * <update.Form params={{ id }} values={post}>
		 * 	{(form) => (
		 * 		<>
		 * 			<form.Field name="title" />
		 * 			<button>Save</button>
		 * 		</>
		 * 	)}
		 * </update.Form>
		 * ```
		 */
		readonly Form: Route.Form<
			Pattern,
			// a route typed without its shape takes no values
			[Field.Shape] extends [Shape] ? never : Shape
		>;
	};

	/**
	 * Helper type for a route with a `<Anchor>` component.
	 *
	 * @template Pattern Route pattern
	 */
	type WithAnchor<Pattern extends string = string> = {
		/** `<a>` component with preset `href` attribute */
		readonly Anchor: Route.Anchor<Pattern>;
	};

	/**
	 * What a route with fields adds beside its `Form`: a way to ask, outside
	 * of the form, whether a submission to it was refused.
	 *
	 * @template Pattern Route pattern
	 * @template Shape Form field shape
	 */
	type WithIssues<Pattern extends string, Shape extends Field.Shape> = [
		Field.Shape,
	] extends [Shape]
		? {}
		: {
				/**
				 * What was wrong with a refused submission to the route's form,
				 * for the page around the form to act on, such as to open the
				 * `<details>` it is in. The form shows the refusal itself.
				 *
				 * ```tsx
				 * const refused = await create.issues(c);
				 *
				 * <details open={Boolean(refused)}>
				 * 	<create.Form />
				 * </details>
				 * ```
				 *
				 * @param c Request context of the page the form is on
				 * @param params The pattern's parameters, when it has any, as
				 * the form is given them
				 * @returns The issues, `undefined` when nothing was refused
				 */
				readonly issues: (
					c: View,
					...params: keyof ExtractParams<Pattern> extends never
						? []
						: [params: Route.URLOptions<ExtractParams<Pattern>>["params"]]
				) => Promise<ValueSchema.Issue.List | undefined>;
			};

	/**
	 * GET route type with route components and optional schema helpers.
	 *
	 * @template Pattern Route pattern
	 * @template Params Parameters passed to middleware
	 * @template Shape Form field shape
	 */
	export type Get<
		Pattern extends string = string,
		Params extends Route.ParamsBase = any,
		Shape extends Field.Shape = any,
	> = Route<Pattern, Params, Shape, "get"> &
		WithAnchor<Pattern> &
		WithButton<Pattern> &
		WithForm<Pattern, Shape> &
		WithIssues<Pattern, Shape>;

	/**
	 * POST route type with route components and optional schema helpers.
	 *
	 * @template Pattern Route pattern
	 * @template Params Parameters passed to middleware
	 * @template Shape Form field shape
	 */
	export type Post<
		Pattern extends string = string,
		Params extends Route.ParamsBase = any,
		Shape extends Field.Shape = any,
	> = Route<Pattern, Params, Shape, "post"> &
		WithButton<Pattern> &
		WithForm<Pattern, Shape> &
		WithIssues<Pattern, Shape>;

	/**
	 * A description written once every route exists, to name another
	 * route's tool in it.
	 *
	 * @returns The description
	 */
	export type Description = () => string;

	/**
	 * The options `describe` takes after the description: only `openWorld` for a
	 * GET route, since a route that reads is never destructive.
	 *
	 * @template K Route kind
	 */
	export type Described<K extends Route.Kind> = 0 extends 1 & K
		? [options?: Route.Describe]
		: K extends "get"
			? [options?: Pick<Route.Describe, "openWorld">]
			: [options?: Route.Describe];

	/** Options of `describe`, a route that reads takes only `openWorld` */
	export type Describe = {
		/**
		 * `false` for a route that only adds, such as a new record, and never
		 * changes or deletes what is there
		 */
		readonly destructive?: boolean;

		/**
		 * `true` for a route that leaves the same result when it is called
		 * again with the same arguments, such as one that sets a value, so an
		 * agent's client can retry it after a failure
		 */
		readonly idempotent?: boolean;

		/**
		 * `true` for a route that reaches the public, or systems the app does not
		 * control, such as one that publishes a page anyone can read, sends an
		 * email, or searches the web. Left out, it stays within the app's own data
		 */
		readonly openWorld?: boolean;
	};

	/** Components a route has: GET routes add an `<Anchor>` */
	export type Kind = "get" | "post" | "plain";

	/**
	 * A route of the given kind.
	 *
	 * @template K Route kind
	 * @template Pattern Route pattern
	 * @template Params Parameters passed to middleware
	 * @template Shape Form field shape
	 */
	export type Of<
		K extends Route.Kind,
		Pattern extends string,
		Params extends Route.ParamsBase,
		Shape extends Field.Shape,
	> = K extends "get"
		? Route.Get<Pattern, Params, Shape>
		: K extends "post"
			? Route.Post<Pattern, Params, Shape>
			: Route<Pattern, Params, Shape, K>;

	/** Parameters passed to middleware, strings unless a schema converts them */
	export type ParamsBase = Record<string, unknown>;

	/**
	 * A fixed path of the app's own, such as `/login`, checked as it is
	 * written: without parameters, a query, or a trailing slash. A path that is
	 * not written out, such as one read from the environment, is taken as it is.
	 *
	 * @template P Path
	 */
	export type Path<P extends string> = string extends P
		? P
		: P extends `/${string}`
			? P extends `${string}${Unsafe}${string}` | `${string}/.` | `${string}/..`
				? Path.Invalid
				: P extends "/"
					? P
					: P extends `${string}/`
						? Path.Invalid
						: P
			: Path.Invalid;

	export namespace Path {
		/** Shown in place of a path that is not one of the app's own */
		export type Invalid =
			"A path of the app's own, such as /login, without parameters, a query, or a trailing slash";
	}

	/**
	 * Middleware of a route of a kind. A GET route's has no `c.reject()`,
	 * which answers a form sent with POST.
	 *
	 * @template K Route kind
	 * @template Params Parameters passed to middleware
	 * @template Shape Form field shape
	 */
	export type Use<
		K extends Route.Kind,
		Params extends Route.ParamsBase,
		Shape extends Field.Shape,
	> = 0 extends 1 & K
		? Middleware<Params, Shape>
		: // only a GET route: `new Route()` is of any kind
			[K] extends ["get"]
			? (
					context: Middleware.Context<Params, Shape> & {
						/**
						 * A GET form answers its issues with a 422 and its page, see
						 * Schema. `c.reject()` answers a form sent with POST.
						 */
						readonly reject: never;
					},
					next: Middleware.Next,
				) => any
			: Middleware<Params, Shape>;

	/**
	 * A route after `use()`: its middleware is typed by the params and fields
	 * set before it, so they cannot change, and calling `params()` or
	 * `fields()` is a type error.
	 *
	 * @template R Route
	 */
	export type Used<R> = R & {
		/** Call `.params()` before `.use()` */
		readonly params: never;

		/** Call `.fields()` before `.use()` */
		readonly fields: never;
	};

	/**
	 * A parameter's value in a URL: text, or a number a `params` schema may
	 * have converted it to, written as its digits.
	 */
	export type URLParam = string | number | bigint;

	/** Parameter values to write into a route's pattern */
	export type URLParams = Record<string, URLParam>;

	/**
	 * Options to construct a relative URL from the route.
	 *
	 * @template Params Parameters created from a route match
	 */
	export type URLOptions<Params extends Trie.Params> = {
		/**
		 * Passed into `URLSearchParams` constructor to create new params.
		 *
		 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams)
		 */
		readonly search?:
			| string
			// Iterable is more accurate than the built in string[][] + URLSearchParams
			// https://github.com/microsoft/TypeScript-DOM-lib-generator/pull/2070
			| Iterable<[string, string]>
			// a value that is `undefined` is left out
			| { readonly [name: string]: Route.URLParam | undefined }
			| undefined;

		/**
		 * Hash (fragment) of the URL. `"#"` prefix is added if not present.
		 *
		 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Web/API/URL/hash)
		 */
		readonly hash?: string | undefined;
	} & (keyof Params extends never
		? {
				/** Route pattern does not contain parameters */
				readonly params?: undefined;
			}
		: {
				/** Route pattern parameters, numbers too, as `params` schemas may give them */
				readonly params: { readonly [K in keyof Params]: Route.URLParam };
			});

	/**
	 * Type of `route.url(options)`: the exact path with the given `params`,
	 * or a `string` once `search` or `hash` is added.
	 *
	 * @template Pattern Route pattern
	 * @template O URL options
	 */
	export type Href<Pattern extends string, O> = [
		Present<O, "search">,
		Present<O, "hash">,
	] extends [never, never]
		? InsertParams<
				Pattern,
				O extends { readonly params: infer P extends Route.URLParams } ? P : {}
			>
		: string;

	/**
	 * A given option's value, `never` when it is missing or `undefined`.
	 *
	 * @template O Options
	 * @template K Option name
	 */
	type Present<O, K extends string> = K extends keyof O
		? NonNullable<O[K]>
		: never;

	/**
	 * `<Anchor>` route component type
	 *
	 * @template Pattern Route pattern
	 */
	export type Anchor<Pattern extends string> = (
		props: JSX.IntrinsicElements["a"] & URLOptions<ExtractParams<Pattern>>,
	) => JSX.Element;

	/**
	 * `<Button>` route component type
	 *
	 * @template Pattern Route pattern
	 */
	export type Button<Pattern extends string> = (
		props: JSX.IntrinsicElements["button"] & URLOptions<ExtractParams<Pattern>>,
	) => JSX.Element;

	/**
	 * `<Form>` route component type
	 *
	 * @template Pattern Route pattern
	 * @template S The route's fields, which its `values` and function child are typed by
	 */
	export type Form<Pattern extends string, S extends Field.Shape = never> = (
		props: Omit<JSX.IntrinsicElements["form"], "children"> &
			URLOptions<ExtractParams<Pattern>> & {
				/** Label of the generated submit button, defaults to "Submit" */
				submit?: JSX.Element | undefined;

				/**
				 * The form's contents, in place of its fields and button. A
				 * function is given the form's parts, to lay out its fields:
				 * `Field`, `Fields`, `component`, `issues`, and `values`.
				 */
				children?:
					| JSX.Element
					| ([S] extends [never]
							? never
							: (form: Field.Bound<S>) => JSX.Element);
			} & ([S] extends [never]
				? {}
				: {
						/**
						 * Initial values, for example the record being edited.
						 * What a refused submission sent takes precedence.
						 */
						values?: Field.Value.Initial<S> | undefined;
					}),
		c: View,
	) => JSX.Element;

	/**
	 * Extract params from a Route instance.
	 *
	 * @template Route Route with pattern to extract params from
	 */
	export type Params<Route> = Route extends { pattern: infer P }
		? P extends string
			? ExtractParams<P>
			: never
		: never;
}

/**
 * Route to use in the application.
 *
 * Each method adds to the route and returns it, so a route reads as a chain:
 *
 * ```ts
 * const update = Route.post("/posts/:id")
 * 	.describe("Change a post's title or body")
 * 	.params({ id: Schema.string().uuid() })
 * 	.fields({ title, body })
 * 	.use(async (c) => {
 * 		// ...
 * 	});
 * ```
 *
 * @template Pattern Route pattern
 * @template Params Parameters passed to middleware
 * @template Shape Form field shape
 * @template Kind Components the route has
 */
export class Route<
	Pattern extends string = string,
	// any by default so a `Route` type accepts every route
	Params extends Route.ParamsBase = any,
	Shape extends Field.Shape = any,
	Kind extends Route.Kind = any,
> {
	/** HTTP method */
	readonly method: Route.Method;

	/** Description for agents, or what writes it once every route exists */
	#description?: string | Route.Description;

	/** Whether the route may change or delete what is there, see `describe` */
	#destructive = true;

	/** Whether calling the route again with the same arguments changes nothing more */
	#idempotent = false;

	/** Whether the route reaches the public, or systems the app does not control */
	#openWorld = false;

	/** Schemas that check and convert pattern parameters */
	#paramSchemas?: Readonly<Record<string, ValueSchema<unknown>>>;

	/** Mounted, so its configuration is final */
	#frozen = false;

	/** Route pattern */
	readonly #pattern: Pattern;

	/** Middleware added with `use` */
	readonly #stack: Middleware<any>[] = [];

	/**
	 * Create a new route.
	 *
	 * @param method HTTP Method
	 * @param pattern Route pattern
	 */
	constructor(method: Route.Method, pattern: Checked<Pattern>) {
		this.method = method;
		// the message type only reaches here from a pattern already rejected
		this.#pattern = pattern as Pattern;
	}

	/** Description for agents, only described routes are served to them */
	get description(): string | undefined {
		if (typeof this.#description !== "function") return this.#description;

		// written the first time it is read, when the routes it names exist
		const description = this.#description();

		if (typeof description !== "string" || !description.trim())
			throw new TypeError(
				`The description of ${this.method} ${this.pattern} is blank, or not a string`,
			);

		return (this.#description = description);
	}

	/** Schemas that check and convert pattern parameters */
	get [Routing.schemas]() {
		return this.#paramSchemas;
	}

	/** Route pattern */
	get pattern(): Pattern {
		return this.#pattern;
	}

	/** Route middleware stack, runs after global middleware */
	get middleware(): Middleware<any>[] {
		const params = this.#paramSchemas;
		// a copy, so a mounted route's middleware cannot be changed through it
		if (!params) return [...this.#stack];

		return [
			(c, next) => {
				for (const name in params) {
					const result = params[name]!.parse(c.params[name]);

					// a parameter that does not match is a resource that does not exist
					if (result.issues) return void (c.res.status = 404);

					c.params[name] = result.data;
				}

				return next();
			},
			...this.#stack,
		];
	}

	/** `true` when agents can call the route: it is described, and not HEAD */
	get [Routing.tooled]() {
		return this.#description !== undefined && this.method !== Method.head;
	}

	/**
	 * A name for a method and a path, such as `post_posts_id_delete`: a
	 * route's tool name from its pattern, and the start of its form's field
	 * IDs from the address the form posts to.
	 *
	 * @param method HTTP method
	 * @param path A pattern, or a path with its parameters filled in
	 * @returns The name
	 */
	static #named(method: string, path: string) {
		// punctuation, such as the `/` and `@:` of `/@:username`, is a `_`. Two
		// patterns whose names are then the same, such as `/a/b` and `/a_b`, are
		// told apart when they are mounted: `app.use()` throws
		const name = `${method.toLowerCase()}_${
			path
				.replace(/\/\*$/, "/wildcard")
				.replace(/[^A-Za-z0-9-]+/g, "_")
				.replace(/^_|_$/g, "") || "index"
		}`;

		// a name cut to the 64 characters a tool's may have ends with the
		// path's hash, so two long paths that start alike differ
		return name.length > 64
			? `${name.slice(0, 56)}_${Checksum.djb2(`${method} ${path}`).slice(0, 7)}`
			: name;
	}

	/**
	 * The tool agents call the route as, through MCP and the route's `Form`.
	 * Only described routes are tools, so mounting a route never lets agents
	 * call it; GET tools are read-only.
	 */
	get tool(): Route.Tool {
		const { method, pattern } = this;

		/** @returns The name, of a route that is a tool */
		const name = () => {
			// described or not, without writing the description: two that
			// name each other would never finish
			if (!this[Routing.tooled])
				throw new TypeError(
					`${method} ${pattern} has no tool to name: describe it, and a HEAD route never has one`,
				);

			return Route.#named(method, pattern);
		};

		/** @returns The description, of a route that is a tool */
		const described = () => {
			name();
			return this.description!;
		};

		const read = method === Method.get;

		return {
			name,
			get title() {
				return described()
					.trim()
					.split(/[.!?](?:\s|$)/, 1)[0]!;
			},
			get description() {
				return described();
			},
			read,
			destructive: !read && this.#destructive,
			idempotent: read || this.#idempotent,
			openWorld: this.#openWorld,
		};
	}

	/**
	 * Describe the route for agents. Only described routes are served to
	 * them, as MCP tools.
	 *
	 * A description that names another route's tool is a function. It is
	 * called once every route exists, so two routes can name each other, in
	 * any order and across modules:
	 *
	 * ```ts
	 * const publish = Route.post("/posts/:id/publish").describe(
	 * 	() => `Publish a post. To undo it, call ${unpublish.tool.name()}.`,
	 * );
	 * ```
	 *
	 * @template D Description, a string literal that is not blank
	 * @param description What the route does, written for an agent, not blank
	 * @param options `destructive: false` for a route that only adds, such as
	 *   a new record, and never changes or deletes what is there, so an
	 *   agent's client need not confirm it as it does other writes, and
	 *   `openWorld: true` for one that reaches the public or other systems
	 * @returns The route
	 */
	describe(
		// its body is not read to choose this signature, so two routes whose
		// descriptions name each other are not a cycle to the type checker
		description: () => void,
		...options: Route.Described<Kind>
	): this;
	describe<D extends string>(
		description: Trim<D> extends ""
			? never
			: // `:wildcard` and `*` would both be the tool's `wildcard` argument
				["wildcard" | "*"] extends [keyof ExtractParams<Pattern>]
				? "Rename :wildcard, a tool's * argument is named wildcard"
				: D,
		...options: Route.Described<Kind>
	): this;
	describe(
		description: string | (() => unknown),
		...[options]: [options?: Route.Describe]
	) {
		this.#configure("describe");
		this.#description = description as string | Route.Description;
		this.#destructive = options?.destructive ?? true;
		this.#idempotent = options?.idempotent ?? false;
		this.#openWorld = options?.openWorld ?? false;
		return this;
	}

	/**
	 * Check and convert pattern parameters before the middleware runs.
	 * A parameter that fails its schema responds `404`.
	 *
	 * @template P Schemas keyed by parameter name
	 * @param schemas Schemas keyed by parameter name
	 * @returns The route, with converted `c.params` types
	 */
	params<P extends Route.ParamSchemas<Pattern>>(
		// a name the pattern does not have is a type error
		schemas: P,
	): Route.Of<Kind, Pattern, Route.Converted<Params, P>, Shape> {
		this.#configure("params");

		this.#paramSchemas = { ...this.#paramSchemas, ...schemas };

		return this as any;
	}

	/**
	 * Set the form fields that `c.data()` parses, and that the route's `Form`
	 * renders by default.
	 *
	 * @template S Field shape
	 * @param fields Field shape
	 * @returns The route with form helpers
	 */
	fields<S extends Field.Shape>(fields: S): Route.Of<Kind, Pattern, Params, S> {
		this.#configure("fields");
		let form = new FormSchema(fields);
		// a GET form's submission is the URL, so its fields read from it
		if (this.method === Method.get) form = form[FormState.query]();
		FormState.forms.set(this, form);

		/**
		 * @param c Request context of the page the form is on
		 * @returns What a refused submission kept, for the page its redirect names
		 */
		const source = (c: View): FormSchema.Source => {
			const [, name] = FormSchema.params;
			const id = c.url.searchParams.get(name);
			// the ID the address names, the form it was sent to, and the state
			const [key, sent, state] =
				(id ? c.cookie.get(FormSchema.cookie) : undefined)?.split(".") ?? [];

			return key === id && state !== undefined
				? { url: c.url, state, sent: Address.read(sent) }
				: { url: c.url };
		};

		/**
		 * @param params The pattern's parameters
		 * @returns The form's address, to show only what was sent to it
		 */
		const to = (params: unknown) =>
			Address.of(
				new URL(this.url({ params } as never), "http://localhost").pathname,
			);

		return Object.assign(this, {
			issues: async (c: View, params?: unknown) =>
				(await form.read(c, source, to(params)))?.issues,
			// its `Form` has its fields now, and what the request holds for them
			Form: async (
				{
					values,
					children,
					...props
				}: Parameters<Route.Form<Pattern, S>>[0] & {
					values?: Field.Value.Initial<S>;
				},
				c?: View,
			) => {
				const address = to(props.params);
				const parts = form.bind(
					values,
					c && (await form.read(c, source, address, values)),
					// its fields' IDs start with its method and address, named as a
					// tool is, so two forms on a page never share one, and a form's
					// are the same on every request
					`${Route.#named(this.method, address)}-`,
				);

				return Route.#form(
					this,
					{
						...props,
						...(children !== undefined && {
							children:
								typeof children === "function"
									? (children as (form: Field.Bound<S>) => JSX.Element)(parts)
									: children,
						}),
					} as never,
					c?.url,
					parts.Fields(),
				);
			},
		}) as any;
	}

	/**
	 * A mounted route is final, so the app's tools and middleware stay as
	 * they were when it was mounted. Changing the types middleware is given
	 * after `use()` is a type error instead, see `Route.Used`.
	 *
	 * @param method Method that changes the route
	 */
	#configure(method: string) {
		if (this.#frozen)
			throw new TypeError(
				`Call .${method}() before app.use() on route "${this.pattern}".`,
			);
	}

	/** Finish the configuration, when an app mounts the route. */
	[Routing.freeze]() {
		this.#frozen = true;
	}

	/**
	 * Add middleware to the route. The last one usually responds.
	 *
	 * @param middleware Route middleware
	 * @returns The route
	 */
	use(
		...middleware: Route.Use<Kind, Params, Shape>[]
	): Route.Used<Route.Of<Kind, Pattern, Params, Shape>> {
		this.#configure("use");
		this.#stack.push(...(middleware as Middleware<Params, Shape>[]));
		// a named type, not `this`, so an app's own routes can be named in
		// its declarations
		return this as any;
	}

	/**
	 * Construct a _relative_ URL for the route. Parameter values are encoded,
	 * so each stays in its own segment, and a wildcard keeps its slashes.
	 *
	 * @template O Options, the exact path type when only `params` are given
	 * @param [options] Parameters, search, and hash
	 * @returns `pathname` + `search` + `hash`
	 */
	url<O extends object = {}>(
		...[options]: keyof ExtractParams<Pattern> extends never
			? [(O & Route.URLOptions<ExtractParams<Pattern>>)?]
			: [O & Route.URLOptions<ExtractParams<Pattern>>]
	): Route.Href<Pattern, O> {
		const params = options?.params as Route.URLParams | undefined;
		const path = params
			? this.pattern.replace(Routing.parameters, (_, name?: string) =>
					name
						? this.#segment(String(params[name]!), name)
						: // the wildcard keeps its slashes, each of its segments is encoded
							String(params["*"]!)
								.split("/")
								.map((segment) =>
									segment ? this.#segment(segment, "*") : segment,
								)
								.join("/"),
				)
			: this.pattern;
		// a value starting with a slash, such as a wildcard of `/host/path`,
		// would make a path that browsers read as another origin
		if (path.startsWith("//"))
			throw new TypeError(
				`Route path "${path}" would start with "//", which is read as another host`,
			);
		const { search, hash } = options ?? {};
		// most links have no search
		const query = search ? String(Route.#query(search)) : "";

		return (path +
			// an empty search adds nothing
			(query && "?" + query) +
			(hash
				? // adding # prefix if not present matches the URL setter:
					// https://developer.mozilla.org/en-US/docs/Web/API/URL/hash
					hash[0] === "#"
					? hash
					: "#" + hash
				: "")) as Route.Href<Pattern, O>;
	}

	/**
	 * @param search The `search` option
	 * @returns Its params: an object's values as text, without the ones that
	 * are `undefined`
	 */
	static #query(search: Route.URLOptions<{}>["search"]) {
		return new URLSearchParams(
			typeof search === "object" && !(Symbol.iterator in search)
				? Object.entries(search).flatMap(([name, value]) =>
						value === undefined ? [] : [[name, String(value)]],
					)
				: // Iterable is the init, see the type above
					(search as string | string[][] | undefined),
		);
	}

	/**
	 * @param value Parameter value
	 * @param name Parameter name
	 * @returns The value encoded as one segment
	 * @throws When it would not stay in its segment: empty, `.`, or `..`,
	 * which a URL resolves away
	 */
	#segment(value: string, name: string) {
		if (value === "" || value === "." || value === "..")
			throw new TypeError(
				`Route "${this.pattern}": parameter "${name}" ${value ? `cannot be "${value}", it would change the path` : "is empty"}`,
			);
		return encodeURIComponent(value);
	}

	/**
	 * @template Pattern Route pattern
	 * @param route Route to add components to
	 * @returns Route with added components
	 */
	static #withComponents<Pattern extends string>(route: Route<Pattern>) {
		const enctype = route.method === Method.post ? Mime.type.mp : undefined;

		return Object.assign(route, {
			Button: (({ params, search, hash, ...rest }) =>
				jsx("button", {
					formaction: route.url({ params, search, hash } as Route.URLOptions<
						ExtractParams<Pattern>
					>),
					formmethod: route.method,
					formenctype: enctype,
					...rest,
				})) as Route.Button<Pattern>,
			// a button to submit, until `fields()` gives the route a form
			Form: ((props) => Route.#form(route, props)) as Route.Form<Pattern>,
		});
	}

	/**
	 * @template Pattern Route pattern
	 * @param route Route the form submits to
	 * @param props The form's props
	 * @param page The page the form is on, if it returns there
	 * @returns The `<form>`, with nothing of a request
	 */
	static [Routing.element]<Pattern extends string>(
		route: Route<Pattern>,
		props: Parameters<Route.Form<Pattern>>[0],
		page?: URL,
	) {
		return Route.#form(route, props, page);
	}

	/**
	 * @template Pattern Route pattern
	 * @param route Route the form submits to
	 * @param props The form's props
	 * @param page The page the form is on, where a refused submission returns
	 * @param fields The route's fields, if it has any
	 * @returns The `<form>`, with a submit button unless it is given children
	 */
	static #form<Pattern extends string>(
		route: Route<Pattern>,
		{
			params,
			search,
			hash,
			submit = "Submit",
			...rest
		}: Parameters<Route.Form<Pattern>>[0],
		page?: URL,
		fields?: JSX.Element,
	) {
		// read once, an iterable such as a generator has no second pass
		const query = Route.#query(search);

		if (route.method === Method.post && page) {
			const target = FormSchema.clean(new URL(page));
			const back = target.pathname + target.search + target.hash;

			// a form that posts to the page it is on already returns there
			if (
				back !==
				route.url({ params, search: query, hash } as Route.URLOptions<
					ExtractParams<Pattern>
				>)
			) {
				query.set(FormSchema.params[0], back);
			}
		}

		const tool = route[Routing.tooled] ? route.tool : undefined;

		return jsx("form", {
			action: route.url({ params, search: query, hash } as Route.URLOptions<
				ExtractParams<Pattern>
			>),
			method: route.method,
			enctype: route.method === Method.post ? Mime.type.mp : undefined,
			// default to the fields, if any, and a submit button, so a form
			// without fields, such as a delete, is still one to submit
			children: [fields, jsx("button", { children: submit })],
			// WebMCP, browser agents call the form as the route's tool. A form
			// bound to a parameter, like a delete form in each row, would repeat
			// the name, so those set the attributes themselves when they are unique
			...(tool &&
				!/[:*]/.test(route.pattern) && {
					toolname: tool.name(),
					tooltitle: tool.title,
					tooldescription: tool.description,
					// a form that may change data waits for the user to submit it
					toolautosubmit: tool.read,
				}),
			...rest,
		});
	}

	/**
	 * @template Pattern Route pattern
	 * @param pattern Route pattern
	 * @returns GET `Route` with added components
	 */
	static get<Pattern extends string>(pattern: Checked<Pattern>) {
		const route = Route.#withComponents(new Route(Method.get, pattern));

		return Object.assign(route, {
			Anchor: (({ params, search, hash, ...rest }) =>
				jsx("a", {
					href: route.url({ params, search, hash } as Route.URLOptions<
						ExtractParams<Pattern>
					>),
					...rest,
				})) as Route.Anchor<Pattern>,
		}) as Route.Get<Pattern, ExtractParams<Pattern>, Field.Shape>;
	}

	/**
	 * @template Pattern Route pattern
	 * @param pattern Route pattern
	 * @returns POST `Route` with added components
	 */
	static post<Pattern extends string>(pattern: Checked<Pattern>) {
		return Route.#withComponents(new Route(Method.post, pattern)) as Route.Post<
			Pattern,
			ExtractParams<Pattern>,
			Field.Shape
		>;
	}
}
