---
title: Route
description: ovr application routes.
---

## Create

ovr's built-in router offers efficient matching, supporting static paths, [parameters](#parameters), and [wildcards](#wildcard). Utilizing a [radix trie](https://en.wikipedia.org/wiki/Radix_tree) structure ensures performance does not degrade as more routes are added.

Create a route to a specific resource in your application with the `Route` class. Construct the route with an HTTP `method` and the route `pattern`, then add the [`middleware`](/middleware) that handles the request with `use`. A pattern written out is checked as a type: it starts with `/`, and has no query, fragment, or whitespace.

```ts
import { Route } from "ovr";

const route = new Route("GET", "/").use(() => "html");
```

A route waits only for what decides the response, while the parts of its [page](/pages) read their own data.

Each method adds to the route and returns it, so a route reads as a chain. `params` checks the pattern's [parameters](#parameters), `fields` declares the [POST form](/schema#post-forms) `c.data()` parses, and `describe` explains the route to [agents](#describe). `params` and `fields` set the types the middleware sees, so they come before `use`: `use` returns a `Route.Used`, on which calling either is a type error. Once `app.use()` mounts a route, it is final: changing it throws, so its tool and middleware stay as they were mounted.

```ts
const update = Route.post("/posts/:id")
	.describe("Change a post's title or body") // for agents
	.params({ id: Schema.string().uuid() }) // checked before the middleware
	.fields({ title, body }) // parsed by c.data()
	.use(
		auth.guard(async (c) => {
			const { user } = await c.session();
			// ...
		}),
	);
```

## Parameters

Create a parameter for a route by prefixing a segment with a colon `:`.

The pattern `/api/:id` sets `c.params.id` to the path segment requested, decoded. The parameter's name is read from the pattern by TypeScript, so `c.params` always has the correct type.

```ts
new Route("GET", "/api/:id").use((c) => {
	// matches "/api/123"
	c.params.id; // "123"
});
```

Parameters are strings from the URL. Check them with a [schema](/schema) before using them, for example before a query. `params` parses each one before the route's middleware runs, and a parameter that fails its schema responds with a 404, since that resource does not exist.

```ts
import { Route, Schema } from "ovr";

const post = Route.get("/posts/:id/:slug")
	.params({ id: Schema.number().preprocess(Number).int() })
	.use(async (c) => {
		c.params.id; // number
		c.params.slug; // string, no schema
	});
```

A table's columns are schemas, so `params({ id: posts.shape.id })` checks an ID the same way the database does, when the column accepts the segment's text, such as a `uuid()` string or a `Field.number()`. A `Schema.number()` column takes only numbers, so add `preprocess(Number)` as above.

## Wildcard

Use an asterisk `*` to match all remaining segments in the route.

```ts
new Route("GET", "/files/*").use((c) => {
	c.params["*"]; // matched wildcard path (ex: "images/logo.png")
});
```

It can follow other text in its segment, as in `/files-*`, but not a parameter: nothing would tell where `/:id*` ends the parameter and starts the wildcard, so the pattern is a type error. Use `/:id/*`.

A wildcard is decoded like a parameter, except for an encoded `/` or `\`, which stays encoded so a request cannot add segments to the path: `/files/..%2Fsecret` gives `"..%2Fsecret"`. Check it before using it as a file path.

## Prioritization

Routes are prioritized in this order:

**Static** > **Parametric** > **Wildcard**

Given three routes are added in any order:

```ts
app.use(new Route("GET", "/hello/*"));
app.use(new Route("GET", "/hello/world"));
app.use(new Route("GET", "/hello/:name"));
```

More specific matches are prioritized. The following pathnames would match the corresponding patterns:

| Pathname            | Pattern        |
| ------------------- | -------------- |
| `/hello/world`      | `/hello/world` |
| `/hello/john`       | `/hello/:name` |
| `/hello/john/smith` | `/hello/*`     |

## Get

`Route.get` creates a [GET](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Methods/GET) route with `Anchor`, `Form`, and `Button` components that link to it, so changing the route's pattern never leaves a stale link. Use `Anchor` for links and `Form` for forms that submit to the route, such as a search.

```tsx
const page = Route.get("/").use(() => {
	return (
		<main>
			{/* <a href="/">Home</a> */}
			<page.Anchor>Home</page.Anchor>

			{/* <form method="GET" action="/"><button>Submit</button></form> */}
			<page.Form />
		</main>
	);
});
```

## Post

`Route.post` creates a [POST](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Methods/POST) route with `Form` and `Button` components. Use `Form` whenever a page submits to the route. It sets `enctype="multipart/form-data"`, and renders the route's [`fields`](/schema#post-forms) and a submit button, labelled with `submit`:

```tsx
const create = Route.post("/posts")
	.fields({ title: Field.text() })
	.use(async (c) => {
		const result = await c.data();
		// ...
	});

const page = Route.get("/").use(() => (
	// the title field and an "Add post" button
	<create.Form submit="Add post" />
));
```

The form shows a person what a [refused submission](/schema#a-refused-submission) sent, and what was wrong with it. Give it a record's [`values`](/schema#edit-a-record) to fill the fields, or a function to [lay them out yourself](/schema#lay-out-the-fields).

A route without fields, such as a delete, renders just the button. Patterns can have parameters, like any route, and the components take their values with [`params`](#props).

```tsx
const remove = Route.post("/posts/:id/delete").use((c) => {
	// ...
});

// <form method="POST" action="/posts/1/delete" ...><button>Delete</button></form>
<remove.Form params={{ id: post.id }} submit="Delete" />;
```

Pass children to write the form's contents yourself; they replace the generated fields and button. A function child is given the form's [`Fields` and `Field`](/schema#lay-out-the-fields) to lay them out.

`Button` is for a second action inside another form: a submit button whose `formaction` sends that form to this route instead. Like any `formaction` button, it does nothing outside a `<form>`, so use the route's `Form` for a standalone button.

```tsx
<update.Form params={{ id: post.id }} values={post}>
	{(form) => (
		<>
			<form.Fields />
			<button>Save</button>
			{/* submits the same form to /posts/1/preview */}
			<preview.Button params={{ id: post.id }}>Preview</preview.Button>
		</>
	)}
</update.Form>
```

## Props

The `Anchor`, `Button`, and `Form` components of `Route.get` and `Route.post` take these props to build the URL:

- `params` - if the route's pattern has parameters, they must be passed as a prop to properly construct the URL.
- `search` - [URLSearchParams](https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams/URLSearchParams) to append to the URL, passed into `URLSearchParams` constructor to create the query string. An object's values can be numbers, and one that is `undefined` is left out: `search={{ q, page: page > 1 ? page : undefined }}`.
- `hash` - [fragment hash](https://developer.mozilla.org/en-US/docs/Web/API/URL/hash) appended with a `#` at the end of the URL.

`Form` also takes `submit`, the label of its button. To fill it with a record's values, give it [`values`](/schema#edit-a-record).

```tsx
const page = Route.get("/hello/:name").use(() => {
	return (
		// <form method="GET" action="/hello/world?search=param#hash">
		<page.Form
			params={{ name: "world" }}
			search={{ search: "param" }}
			hash="hash"
		>
			...
		</page.Form>
	);
});
```

## Link between modules

Link to a route by importing it and using its components or `url`, never an address written out, so a changed pattern changes every link, and a missing parameter is a type error:

```tsx
// posts.tsx
import { edit } from "./edit.js";
import { home } from "./home.js";
import { Layout } from "./layout.js";

export const post = Route.get("/posts/:id").use((c) => (
	<Layout>
		<home.Anchor>Home</home.Anchor>
		{/* <a href="/posts/1/edit?tab=photos#top"> */}
		<edit.Anchor
			params={{ id: c.params.id }}
			search={{ tab: "photos" }}
			hash="top"
		>
			Edit
		</edit.Anchor>
	</Layout>
));
```

Routes that link to each other, and a layout that links to them, import each other in a cycle. That is fine while another module's route is only read inside a handler or a component, which run once every module has loaded. Read at a module's top level, such as in a list `const nav = [home, posts]`, it may not exist yet, and the module throws `Cannot access 'home' before initialization`. Build such a list in a function, and give [`describe`](#describe) and the MCP endpoint's [`instructions`](/agents#mcp) a function when they name another route.

## Describe

`describe` explains what the route does for AI agents. Only described routes are served to agents that connect to the app's [MCP endpoint](/agents) or use the page's forms, as tools and, for GET routes, as pages to read; the description says when to use them. Write it for a reader who sees the route without your UI.

```ts
const remove = Route.post("/posts/:id/delete")
	.describe("Delete a post permanently")
	.use(async (c) => {
		// ...
	});
```

The tool's name is generated from the method and pattern, for example `post_posts_id_delete`.

A GET route is a read-only tool. Any other route may change or delete something, so an agent's client can ask the person before calling it. A route that only adds, such as one that creates a record, says so, and is not confirmed that way:

```ts
Route.post("/posts").describe("Create a post", { destructive: false });
```

A route that edits a record overwrites what was there, so leave it as it is. If calling it again with the same arguments changes nothing more, add `idempotent: true`, and a client can retry it after a failure.

A route that reaches the public, or systems your app does not control, says so with `openWorld: true`: one that publishes a page anyone can read, sends an email, or searches the web. A GET route takes this option too, and no other.

```ts
Route.post("/posts/:id/publish").describe("Publish a post", {
	openWorld: true,
});
```

`route.tool.name()` is a route's tool name, to use anywhere, as `route.url()` is its address. To name a route in a description before that route is written, give `describe` a function. It is called once every route exists, so two routes can name each other:

```ts
const publish = Route.post("/posts/:id/publish").describe(
	() => `Publish a post. To undo it, call ${unpublish.tool.name()}.`,
);

const unpublish = Route.post("/posts/:id/unpublish").describe(
	() =>
		`Stop publishing a post. To publish again, call ${publish.tool.name()}.`,
);
```

A route with no description has no tool to name, so `name()` throws, which the app finds as it starts.

A route without a description is not served through [MCP](/agents#tools). The page itself is still served, including as [Markdown](/agents#markdown), so protect private pages with [`auth.guard`](/auth#sessions).

## Properties

Given the following `Route`, a variety of other properties are available to use.

```tsx
const page = Route.get("/hello/:name").use((c) => (
	<h1>Hello {c.params.name}</h1>
));
```

### Method

The route's HTTP method.

```ts
page.method; // "GET"
```

### Middleware

All `Middleware` added to the route.

```ts
page.middleware; // Middleware[]
```

### Params

`Params` is a type helper to get the specific params of the route based on the pattern.

```ts
type Params = Route.Params<typeof page>; // { name: string }
```

### Pattern

The pattern the route was created with.

```ts
page.pattern; // "/hello/:name"
```

### URL

The `url` method creates a _relative_ URL (without the `origin`) for the route. It inserts params into the pattern, strings or numbers such as an ID a `params` schema converted, encoded so a value stays in its own segment, and throws a `TypeError` for a value that is empty, `.`, or `..`, or a URL that would start with `//`, since each would point somewhere else: `{ name: "a/b" }` gives `/hello/a%2Fb`, and the route decodes it back to `"a/b"`. A wildcard keeps its slashes.

Given the pattern `/hello/:name`, the `name` param is required, and the result is typed by the path it builds:

```ts
page.url({ params: { name: "world" } }); // `/hello/${string}`
page.url({ params: { name: "world" } as const }); // "/hello/world"
```

Using incorrect params results in a type error:

```ts
page.url({ params: { id: "world" } });
// Error: property 'name' is missing in type '{ id: string; }'
```

Create a list of exact paths for given params:

```ts
const params = [
	{ name: "world" },
	{ name: "ross" },
] as const satisfies Route.Params<typeof page>[];

const paths = params.map((params) => page.url({ params }));

// ("/hello/world" | "/hello/ross")[]
```

It also takes [`search`](https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams) and [`hash`](https://developer.mozilla.org/en-US/docs/Web/API/URL/hash) options, which make the result a `string`:

```ts
// /hello/world?search=param#hash
const relativeUrl = page.url({
	params: { name: "world" },
	search: { search: "param" },
	hash: "hash",
});

const absoluteUrl = new URL(relativeUrl, "https://example.com");
absoluteUrl.href; // https://example.com/hello/world?search=param#hash
```
