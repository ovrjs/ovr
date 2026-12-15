---
title: Get started
description: Install ovr and build a first app that people and agents both use.
---

## First app

Set up a [Bun](https://bun.com) project with [crumpet](https://github.com/rossrobino/crumpet#set-up), then install `ovr`:

```bash
bun add ovr
```

Add the JSX options to `tsconfig.json`, and `"target": "esnext"` since ovr supports only the latest JavaScript:

```json
{
	"compilerOptions": {
		"jsx": "react-jsx",
		"jsxImportSource": "ovr",
		"target": "esnext"
	}
}
```

Then replace the app in `src/server/app.tsx` with a todo list: a page, and a form to add to it. Each route is [described](/route#describe), and the app has an [MCP endpoint](/agents#mcp), so agents can use it too.

```tsx
// src/server/app.tsx
import { App, Field, Mcp, type Middleware, Route } from "ovr";

const todos = ["Buy milk"];

// a part of the page, which reads what it shows
function Todos() {
	return (
		<ul>
			{todos.map((todo) => (
				<li>{todo}</li>
			))}
		</ul>
	);
}

const list = Route.get("/")
	.describe("List the todos")
	.use(() => (
		<main>
			<h1>Todos</h1>
			<Todos />
			{/* the add route's form, with what a refused submission sent */}
			<add.Form submit="Add" />
		</main>
	));

const add = Route.post("/todos")
	.describe("Add a todo")
	.fields({ text: Field.text().label("Todo") })
	.use(async (c) => {
		const result = await c.data();
		if (result.issues) return c.reject();

		todos.push(result.data.text);
		c.redirect(list, 303);
	});

// the page for a path no route answers
const notFound: Middleware = async (c, next) => {
	await next();

	if (c.res.body === undefined && (c.res.status ?? 404) === 404) {
		c.res.status = 404;

		return (
			<main>
				<h1>Not found</h1>
			</main>
		);
	}
};

const app = new App().use(notFound, list, add, new Mcp({ name: "todos" }));

export default {
	fetch: (req, server) =>
		app.fetch(req, { ip: server.requestIP(req)?.address }),
} satisfies Bun.Serve.Options<undefined>;
```

```bash
bun run dev
```

The todos are kept in memory and reset on restart; use [Database](/database) in a real app. `notFound` answers [unmatched paths](/middleware#not-found-and-errors), and `Todos` reads its own data while the route puts the [page](/pages) together.

### People

Open `http://localhost:3000`. The page has a form that adds a todo, and works without client-side JavaScript. The field is required, so a submission without it returns to the page with "Required field" beside the input, instead of adding a todo. Browsers stop an empty submission themselves; the server checks too, for anything that reaches it.

### Agents

Request the same page as Markdown:

```bash
curl -H "Accept: text/markdown" http://localhost:3000
```

```md
# Todos

- Buy milk

**Form:** `POST http://localhost:3000/todos?_return=%2F` as `multipart/form-data`

- Todo `text` (text, required)

Submit: Add
```

Or connect an agent to the MCP endpoint, where the two routes are the tools `get_index` and `post_todos`. Ask the agent to do it:

```md
Add the MCP server at http://localhost:3000/mcp as a connector named "todos",
then add a todo to it.
```

It calls `post_todos` with `{ "text": "..." }`. The same handler runs, and the agent is told where it redirects, `Redirected to /`. It reads the list by calling `get_index`.

To try an ovr app without building one, connect an agent to these docs, which are an ovr app too:

```md
Add the MCP server at https://ovrjs.com/mcp as a connector named "ovr".
```

## Other setups

Install `ovr` from [npm](https://www.npmjs.com/package/ovr):

```bash
npm i ovr
```

TypeScript, Vite, and esbuild read the same `tsconfig.json` JSX options shown above. Or set the import source for one module with a comment, such as beside another framework:

```tsx
/** @jsxImportSource ovr */
```

An `App` is served by anything that takes a Fetch handler, with [`app.fetch`](/app#fetch). Other full-stack setups include [domco](https://domco.robino.dev) for Vite and [Nitro](https://nitro.build/), with an [example](https://github.com/rossrobino/nitro-ovr).

## Compatibility

ovr supports the latest versions of popular server runtimes and browsers.
