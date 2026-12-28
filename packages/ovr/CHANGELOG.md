# ovr

## 7.1.4

### Patch Changes

- 6d15a7a: Escape text in Markdown pages faster, by looking only for the characters it has.
- 9bdccdf: Read submitted forms in about half the time. A form of up to 64 KB without a streamed file is read at once instead of as a stream, its text fields are read without waiting between them, and a list's cells are sorted into their rows once as they arrive.
- 5066d78: Parse valid values with `Schema` faster, by building an issue's path only when there is one.
- ef3c374: Read a small MCP or OAuth request's body at once instead of as a stream, which takes about a third off the CPU time of a small tool call behind a server.
- 5c60a12: Delete expired rate limits, sessions, and sign-in state without a query of its own for each table. The first limited request a minute, and each new instance's first, waits for one less query, and signing in for up to three less.

## 7.1.3

### Patch Changes

- ec171ed: Send a page's last end tags with the text before them instead of in a piece of their own, and encode text faster in Bun
- 2f77b3b: Render lists faster, writing their children in place until one has to be waited for

## 7.1.2

### Patch Changes

- fa337f4: Send the text between two waits as soon as it is ready when it is in a list within a list, instead of holding it until the second wait ends.
- 09cdece: Leave the passkey browser script out of the type declarations, where it was repeated as a literal type.

## 7.1.1

### Patch Changes

- 4214bb3: Fix a crash when importing ovr in Node 22 and 24 with a compile cache, such as in repeated `vite build` runs. V8 misreads a cached class with more than 73 private names, which the Markdown writer has had since 7.0.6.

## 7.1.0

### Minor Changes

- 6e770c6: Add the `openWorld` option to `describe`, for a route that reaches the public or systems the app does not control, such as one that publishes a page. Agents read it as the tool's `openWorldHint`, and `route.tool.openWorld` has it. GET routes take it too.

  ```ts
  Route.post("/posts/:id/publish").describe("Publish a post", {
  	openWorld: true,
  });
  ```

### Patch Changes

- 6e770c6: Render a component that nests itself without end, such as replies to replies, instead of overflowing the stack. In Markdown, elements more than 128 deep in a block are written one after another, and a form that deep is left out. Markdown also renders faster.
- 9dd0d40: Fix what a security review found.

  **Sign-in**

  - A cookie whose name only looks like a `__Host-` one, set by another subdomain, is no longer read as the session.
  - An agent's metadata host that answers `101` can no longer hold a download open for good, which could stop new agents from connecting. A host whose DNS never answers no longer delays other lookups in Node.
  - A passkey removed while it is signing in, or allowing an agent, starts nothing.
  - The consent page shows the whole address an agent returns to when it is an app's own scheme, not a host the app made up.
  - More reserved IPv6 ranges are refused when downloading agents' metadata.

  **Requests that took far more time or memory than their size**

  - A number field given a very long run of digits.
  - An MCP call that repeats a long argument name for each value of a list. It is answered 413 past the app's `multipart.memory`.
  - A form part with thousands of headers in Bun. A part may have 64.
  - A list of many invalid items. A parse reports up to 1,000 issues, then stops.
  - A form value with a long run of spaces, read as Markdown.

  **Markdown for agents**

  - User text can no longer leave its place: code beside other code, a lone carriage return in a list's code block, a code block within a link, a table written in text, or a label that starts a line.

## 7.0.7

### Patch Changes

- c76770f: Agents that leave out OAuth's `resource` can connect, such as OpenAI's plugin submission portal. With one MCP endpoint mounted it is that endpoint, and a code or refresh token keeps the endpoint the user approved. Several endpoints still need it named, and a wrong one is still refused.
- 4bbbd7d: Stream a character such as an emoji whole when its two halves are in separate children. In 7.0.6 one could be lost where a long list is split, and before that when the second half rendered later.

## 7.0.6

### Patch Changes

- 98a6a6f: Lists parsed by a schema, and rows read from a database, take only the memory their items need. A list of a few items took up to three times as much for as long as it was kept.
- 94c8c06: Rendering takes less memory. A long list is encoded a piece at a time, so a large page is no longer held twice as it is sent, a render allocates about half as much for each element, and a table written as Markdown holds its rows as text instead of elements.

## 7.0.5

### Patch Changes

- 73be8e1: `Database.code(error)` returns the SQLSTATE of a Postgres error from pg or Bun, such as `"55P03"` for a lock timeout, and `undefined` for any other error.

## 7.0.4

### Patch Changes

- 45849d0: In Markdown, an image without an `alt` is named by its `title`.

## 7.0.3

### Patch Changes

- 96d6981: Markdown names icons.

  - A link or a form's button without text is written as its `aria-label`, its SVG's label or `<title>`, or its `title`, where it was a bare address or `Submit`.
  - An `<svg role="img">` is written as its label or `<title>`.
  - An image with an empty `alt`, which marks it as decoration, is left out.

## 7.0.2

### Patch Changes

- ea878e5: Adding a passkey after a try that failed no longer returns to a page that still says it could not be added.

## 7.0.1

### Patch Changes

- d830fc0: Faster rendering, multipart forms, MCP tools, Markdown and etags.

  - `Render.string()` and `Render.stream()`, which responses use, write markup as text directly instead of through a chunk for each element. Iterating a render still yields each chunk.
  - `c.data()` reads a text field that has already arrived without making a request and a stream for it.
  - An MCP tool call sends its text arguments to the route in one piece, and `tools/list` writes the definition of each tool once.
  - Importing ovr no longer asks the runtime which passkey algorithms it verifies, which is asked when a passkey is first used.

## 7.0.0

### Major Changes

- fc30a95: Routes are defined with a chain. `Route.get(pattern)`, `Route.post(pattern)` and `new Route(method, pattern)` take no middleware or fields; add them with `route.use(...middleware)` and `route.fields(shape)`:

  ```ts
  // before
  const create = Route.post("/posts", { title }, handler);

  // after
  const create = Route.post("/posts").fields({ title }).use(handler);
  ```

  **Changed**

  - **Pattern:** `Route.post(pattern)` requires a pattern, and the generated hash patterns are removed. A pattern that does not start with `/`, or holds a query, a fragment, or whitespace, is a type error.
  - **Order:** `fields()` comes before `use()`, since middleware is typed by it.
  - **Mounting:** `route.middleware` is read-only; add middleware with `use`. Once `app.use()` mounts a route, configuring it throws.
  - **URLs:** `route.pathname()` is removed; use `route.url({ params })`.
  - **Encoding:** `url()`, `Anchor`, `Form`, and `Button` encode parameter values, and handlers get matched parameters decoded: `/api/a%20b` gives `"a b"`. Apps that encode or decode parameters themselves should stop.
  - **Request data:** PUT, PATCH, and DELETE routes with fields read them from the body, where they read the URL.
  - **Redirects:** `c.redirect(route)` takes only a route without parameters; use `route.url({ params })` for one with them.
  - **JSON:** `c.json()` rejects values JSON writes as nothing (`undefined`, functions, symbols, and `bigint`) at the type level.
  - **Types:** `Middleware.Context.Cookie.Options` is `Context.Cookie.Options`.
  - **Runtimes:** ovr supports the latest Node.js LTS release and current browsers.

  **New**

  - **`route.params(schemas)`** checks and converts pattern parameters before the middleware runs, types `c.params` with the converted values, and answers 404 when one fails.
  - **`route.describe(text, options)`** makes the route a tool for AI agents, see the agents entry.
  - **`c.ip`** is the client's IP, passed by the server as `app.fetch(request, { ip })`.
  - **`c.mcp`** is `true` when an agent calls the route as an MCP tool.
  - **`c.memo(fn)`** returns `fn`, run once for each set of arguments for the rest of the request, so components that read the same rows query once.
  - **`c.markdown(source)`** answers with Markdown.
  - **`Context`** is exported: the part of a middleware's context that reads the request, without the methods that answer it. Components are given it, see the rendering entry.
  - **Parameters:** `url()`, `Anchor`, `Form`, and `Button` take a number or a bigint for a parameter.

  **Fixed**

  - **Middleware on its own:** a `Middleware` written outside a route fits any route, where it was a type error on a route with fields.
  - **Trailing slash:** a request is redirected to the other spelling of its path only when that spelling matches a route.
  - **CSRF:** a request without `Sec-Fetch-Site`, `Origin`, or cookies is allowed, so clients that are not browsers, such as an agent, can post.
  - **HEAD:** a route for `HEAD` runs for a HEAD request, where GET's ran. A page answering HEAD is not rendered, so an event stream does not hold the request open.
  - **`c.etag()`** answers 304 when `If-None-Match` holds the tag as a weak one, in a list, or is `*`, and 412 to a method other than GET or HEAD, such as a PUT that must not overwrite.
  - **Unicode paths:** a route whose path has characters a URL encodes, such as `/café`, is found.
  - **Responses:** a returned `Response` keeps each of its `Set-Cookie` headers. Content returned with a `Content-Type` such as `Text/HTML` or `text/html ; charset=utf-8` is escaped as markup.
  - **Cookies:** a quote in one cookie no longer takes in the cookie after it.
  - **Parameters in a segment:** `url()` fills a parameter that is part of a segment, such as `/file-:id`.
  - **Search:** `search` takes an object with numbers, and leaves out a value that is `undefined`. An empty search adds no `?`.
  - **Unsafe parameters:** `url()` throws for a parameter that is empty, `.`, or `..`, would leave its segment, or would make the path start with `//`. A wildcard never starts with `/`, so joining it to a folder cannot leave the folder.

- fc30a95: The route's `Form` renders its fields, shows a refused submission, and is the one way to make a form.

  ```tsx
  // before
  const update = Route.post(
  	"/posts/:id",
  	{ title: Field.text({ label: "Title" }).persist() },
  	handler,
  );

  <update.Form params={{ id }} state={c.url}>
  	<update.Field name="title" state={c.url} />
  	<button>Save</button>
  </update.Form>;

  // after
  const update = Route.post("/posts/:id")
  	.fields({ title: Field.text().label("Title") })
  	.use(handler);

  <update.Form params={{ id }} values={post}>
  	{(form) => (
  		<>
  			<form.Field name="title" />
  			<button>Save</button>
  		</>
  	)}
  </update.Form>;
  ```

  **Changed**

  - **`Form` is not exported.** The route no longer has the form's `parse`, `shape`, `names`, `parts`, `extend`, `pick`, and `omit`, and `Form.from()` and `Route.Schema` are removed. To share fields, reuse the shape object, typed `Field.Shape`. Parsed fields are typed `Field.Parse.Data<typeof shape>`.
  - **Rendering:** `<route.Form />` renders every field and a submit button. To lay the fields out, give it a function child, which is given `Field`, `Fields`, `component({ name })`, `issues`, and `values`. `route.Field`, `route.Fields`, and `route.component()` are removed. A component shared by routes takes those parts, typed `Field.Bound<typeof fields>`.
  - **Refused submissions:** delete each `.persist()` and `state={...}`. The form reads the request itself, and every field keeps what was sent, except a file and a password. What was sent is kept for an hour in an HttpOnly cookie, where it was in the URL.
  - **Answering issues:** `return c.reject()` synchronously answers a POST submission's issues—a 303 back to the form for a browser and a 422 listing them for an agent (calling it on a `Route.get` is a type error; GET forms answer issues with a 422 and the page). `result.search` is removed.
  - **Attributes:** the object each field took is removed. `Field.text({ label: "Name", placeholder: "Ross" })` is `Field.text().label("Name").control({ placeholder: "Ross" })`.
  - **Many values:** `Field.file().multiple()` and `Field.select(options).multiple()` replace `Field.files()` and `Field.multiselect(options)`.
  - **Choices:** a field's choices are its `options`, where they were `values`.
  - **Constraints:** `accept`, `pattern`, and a number's `step` are type errors in `control()`; use the methods below.
  - **IDs:** a field's `id` starts with the form's method and address, such as `post_signup-name`, so two forms on a page never share one. Select fields by `name`.
  - **Groups:** attributes passed to a radio or checkbox group, such as `class`, are its fieldset's, where every box had them.
  - **Required:** a control is `required` when leaving it empty fails validation, except checkboxes. Pass `required={false}` to leave it out.
  - **Messages:** a choice field says "Select an option", a number field sent text says "Enter a number", and `min()` and `max()` say "At least 2" and "At most 80 characters".
  - **Limits:** a field that takes any number of values takes at most 1000, where it had no limit.

  **New**

  - **`label()`, `describe()`, `hint()`:** `label()` names the field. `describe()` says how to fill it in, shown under the control. `hint()` is what people read in place of a description written for agents.
  - **`values`:** `<route.Form values={record} />` fills the fields to edit a record.
  - **Controls of your own:** `form.component({ name }).props` is what a field gives its control, its `id`, `name`, `required`, and ARIA attributes, to spread on a control of your own, such as `<select {...rating.props}>` for a number.
  - **`result.updates`** is what a request sets, to update a record with: each field sent, `null` for one sent empty, and nothing for one left out.
  - **`c.reject(messages)`** puts issues found after parsing, such as a database constraint, on fields: `return c.reject({ email: "Already registered" })`.
  - **`route.issues(c, params)`** reads whether a submission to the route's form was refused, for the page around the form.
  - **Constraints the browser checks too:** `min()` and `max()` write `minlength`, `maxlength`, `min`, and `max`. `step(n)`, `pattern(source)`, and `Field.file().accept(types)` write their attributes and are checked on the server. Date and time fields take `min()` and `max()`.
  - **Choices with labels:** `Field.select({ dinner: "Dinner", crockpot: "Slow cooker" })`, and the same for `radio` and `checkboxes`.
  - **Choices from a schema:** `Field.checkboxes(Schema.string().uuid())`, and the same for `radio` and `select`, for options only known as the page renders, passed as `options` to the field.
  - **Empty select:** a select that is `optional()` starts with an empty choice, whose text is its `placeholder`.
  - **Lists:** `Field.textarea().lines()` is a list of text, one on each line. `Field.list(item)` is a list of items in order, each one field or several by name, rendered as rows.

  **Fixed**

  - **Filling from the URL:** only a GET route's form fills its fields from search params. A link such as `/account/edit?role=admin` can no longer fill in a POST form.
  - **Pickers:** a date, datetime, month, week, time, or color field checks its value's format, and that a date is a real day. Before, any text passed.
  - **Numbers:** a number field takes only decimal text, and rejects integers beyond `Number.MAX_SAFE_INTEGER` instead of rounding them.
  - **Back:** a submission that passed has `back`, the page its form was sent from, to redirect to when the form is on more than one page.
  - **Streamed files:** a `stream()` file is checked by its name and type before its body is read, each file of a `multiple()` field on its own, and a refused form stops reading the upload early. A field takes one file, or with `multiple()` as many as its `max()`, and more throw a `Multipart.Limit` from the stream.

- fc30a95: Schemas describe themselves as JSON Schema, and parse about twice as fast.

  **Changed**

  - **Construction:** `new Schema(def)` and `schema.derive()` are protected, so a schema is made with `Schema`'s static methods. The `Schema.Parse.Constructor` type is removed.
  - **Strings:** `min` and `max` count Unicode characters instead of UTF-16 code units, as JSON Schema and Postgres do, so an emoji counts as one.

  **New**

  - **JSON Schema:** `schema.toJsonSchema()`, and Standard JSON Schema through `~standard.jsonSchema`, for draft 2020-12 or draft-07.
  - **`describe(text)`** is a schema's `description` in JSON Schema.
  - **`Schema.date()`**, which takes an earliest and latest date with `min()` and `max()`, refusing a day the calendar does not have, and **`.uuid()`**.
  - **`pattern(source)`** checks that the whole string matches, and **`step(n)`** that a number is a multiple of `n`.
  - **Arrays:** `min()` and `max()` count an array's items.

  **Fixed**

  - **`__proto__`:** a `__proto__` key is kept as data, instead of changing the parsed object's prototype.
  - **Types:** the published types compile without Node's types.

- fc30a95: Elements render to markup with `new Render({ markup })` and to Markdown with `new Render({ markdown })`, several times faster.

  ```tsx
  // before
  const html = await Render.string(<Page />);
  const stream = Render.stream(<Page />);
  Render.html("<b>trusted</b>");
  Render.escape(text, true);

  // after
  const html = await new Render({ markup: <Page /> }).string();
  const stream = new Render({ markup: <Page /> }).stream();
  Render.raw({ markup: "<b>trusted</b>" });
  Render.escape({ attr: text });
  ```

  **Changed**

  - **`Render`:** `new Render({ markup: element }, options)` replaces `new Render(element, options)`, and its `stream()` and `string()` replace the static methods. `Render.Options` is `Render.Options.Markup`, and its `safe` option is `raw`.
  - **`Render.raw({ markup })`** replaces `Render.html(html)`.
  - **`Render.escape`** takes `{ markup }` for an element's content and `{ attr }` for an attribute's value, where it took a second argument.
  - **Strings:** a render yields strings instead of chunks to call `toString()` on.
  - **JSX:** `JSX` is exported as a type only. The runtime is `ovr/jsx-runtime`, which TypeScript and bundlers load from `jsxImportSource`. A class is a type error as a JSX tag.

  **New**

  - **Markdown:** `new Render({ markdown: element })` renders any element to Markdown. A request that prefers `Accept: text/markdown` gets a page as Markdown, only its `<main>` when it has one, with forms written out with their fields, values, and errors.
  - **Text for one audience:** `Render.raw({ markup, markdown })` renders the markup on pages and the Markdown for agents. `Render.escape({ markdown })` escapes text put into it.
  - **Component context:** a component is given the request's `Context` as its second argument, so a page no longer passes `c` down. A render made outside a request takes it as the `context` option.
  - **`JSX.Component<Props>`** types a component taken as a value.
  - **Speed and memory:** a page renders to HTML over 12 times faster (with single-text elements rendered as one chunk and synchronous/leaf array children fast-pathed), streamed arrays clear finished items mid-stream for ~27% lower peak live memory, and Markdown rendering stops after `</main>` and skips `<svg>`/`<script>` contents.

  **Fixed**

  - **Unsafe attributes:** an attribute name that would break its tag is left out, as is a `javascript:` URL in `href`, `src`, `action`, `formaction`, `data`, or `xlink:href`. A tag name that is not one throws.
  - **`Render.raw`:** a value used in more than one place renders the same each time, and an empty one no longer ends a streamed page with an error.
  - **Elements:** `<script>` takes any `type`, such as `application/ld+json`, and SVG gradients accept their `<stop>` children.

- fc30a95: The multipart parser is named `multipart` wherever it appears, so "form" means a route's fields.

  ```ts
  // before
  new App({ form: { memory } });
  const parts = c.form();

  // after
  new App({ multipart: { memory } });
  const parts = c.multipart();
  ```

  **Changed**

  - **Not a `Request`:** `Multipart` no longer extends `Request`; read the request's headers and URL from the request.
  - **Parts:** a body may have 1000 parts by default, where it had no limit. Set `parts` to change it.
  - **Errors:** the errors are `Multipart.Limit`, `Multipart.Malformed`, and `Multipart.Unsupported`, where they were `RangeError` and `TypeError`. Left uncaught by the route, ovr answers them: 413 for a body over a limit, 415 for another content type, and 400 for malformed form data.

  **Fixed**

  - **Stricter parsing:** a part that ends without its boundary, a body without the closing delimiter or an opening boundary, a boundary line inside a part, and a part header that is not UTF-8 are malformed.
  - **Headers:** quoted parameters can hold `;` and escaped quotes, and a file named `100%41.txt` keeps its name. Parameter names match in any case.
  - **Empty names:** `data()` keeps a field with an empty name, as `request.formData()` does.
  - **Other servers:** form submissions work on servers that pass their own request object, such as srvx.
  - **Skipped parts:** the parser skips the rest of a part its reader stopped reading.
  - **Memory:** a body read whole is no longer held twice as it is joined, and the scratch buffer is allocated lazily (4 KiB for small forms instead of 65 KiB upfront).

### Minor Changes

- d122e71: `Tester`, from `ovr/test`, tests an app as a signed-in person and as their agent, without a browser, a passkey, or an agent.

  ```ts
  import { Tester } from "ovr/test";

  const ross = new Tester({ app, user: "user-1" });

  // as the person: the route's own request, signed in
  const saved = await ross.fetch(create, { data: { title: "Chili" } });

  // as their agent: a tool call through the MCP endpoint
  const result = await ross.call(create, { title: "Chili" });
  ```

  `fetch` sends a form's fields as its form does and keeps the cookies the app sets. `call` returns the tool's result. Leave `user` out for a visitor who is signed out.

- fc30a95: Apps are usable by AI agents: a described route is a tool, through MCP and WebMCP, and every page reads as Markdown.

  ```ts
  const create = Route.post("/posts")
  	.describe("Create a post", { destructive: false })
  	.fields({ title: Field.text() })
  	.use(handler);

  app.use(new Mcp({ name: "posts", instructions: "Manage the user's posts." }));
  ```

  - **MCP:** `new Mcp(options)` serves a Model Context Protocol endpoint at `/mcp`: the 2026-07-28 Streamable HTTP transport, and the 2025-11-25 and 2025-06-18 versions that start with `initialize`, all without sessions. It takes `name`, `title`, `version`, `description`, `websiteUrl`, `icons`, `instructions`, `path`, and `auth`. `instructions` can be a function, called once every route exists, to name a route's tool. Requests from another `Origin` are refused.
  - **Tools:** only a route with `describe()` is a tool, so adding a route never lets agents call it. Its input schema is the route's parameters and fields, with each field's label, description, and constraints. A tool call runs the route as a request, so one handler serves people and agents. An agent reads a page with its GET route's tool.
  - **`describe(text, options)`:** the first sentence is the tool's title. A route that writes is marked destructive unless it says `destructive: false`, and `idempotent: true` says it is safe to retry. The text may be a function, to name another route's tool with `other.tool.name()`. `route.tool` has the tool's `name()`, `title`, `description`, and hints.
  - **Arguments:** a `.json(schema)` field takes the value its schema describes, a list field an array, and a file field the file's `name`, `type`, and its contents as `text` or `base64`. A write changes only the arguments an agent gave, through `result.updates`.
  - **Results:** a page is returned as Markdown, JSON also as `structuredContent`, an image or audio as its own content, and another file as an embedded resource. `c.reject()` answers a form's issues with a 422 listing them, and rejected parameters come back the same way. A status a route writes is the one the agent gets, before the response's text. A write that redirects returns one line saying where, such as `Redirected to /recipes`, so put what an agent needs after a write, such as a new record's ID, in the address.
  - **Forms in a page:** a page read through MCP gives each form as the call to its tool, with its current values and choices. A form whose route is not described is left out.
  - **Middleware:** the endpoint runs outside the app's global middleware. The request it makes to a route for each tool call passes through global middleware once, as the agent's user.
  - **Sign in:** with `new Mcp({ auth })`, agents sign in through OAuth 2.1 with PKCE, identified by a client ID metadata document, and the user approves each with their passkey. See the auth entry.
  - **WebMCP:** a route's `Form` adds the declarative WebMCP attributes, such as `toolname` and `tooldescription`, so an agent in the browser calls it as the same tool.
  - **Language:** an MCP client's language reaches the route as `Accept-Language`.

- fc30a95: Passkey authentication and rate limiting, stored in the app's Postgres database.

  ```tsx
  const auth = new Auth({ secret, origin, database, users: database.users });

  app.use(
  	auth,
  	Route.get("/login").use((c) => {
  		const { register, login } = auth.forms(c);

  		return (
  			<>
  				<login.Form />
  				<register.Form />
  			</>
  		);
  	}),
  	Route.get("/account").use(
  		auth.guard(async (c) => {
  			const { user } = await c.session();
  		}),
  	),
  );
  ```

  - **Accounts:** accounts are rows of the app's own users table, and Auth's tables come from `Auth.tables`, whose migrations `database.migrate` applies. Registration fields are the users table's, and a `Field.taken(message)` field says when another user has its value.
  - **Forms:** `auth.forms(c)` returns `register`, `login`, `add`, `link`, and `logout`, each a form as a route's is (`register.Form` takes a function child for custom layout). `/login?_return=/path` brings the user back to a path of the app's own.
  - **Sessions:** `c.session()` returns `{ id, user, expiration, started }` or `null` (`started` lets routes require a recent sign-in). `auth.guard(handler)` wraps a route that needs someone signed in, and redirects anyone else to the authentication page and back. Sessions are revocable and renew while used, up to their `lifetime`. A response to a browser that sends the session cookie is `Cache-Control: no-store`.
  - **Algorithms:** a passkey signs with the post-quantum ML-DSA when the authenticator makes one and the runtime verifies it, otherwise with ES256. A listed passkey's `algorithm` names it.
  - **Passkeys:** `add.Form` adds another passkey to the account, after a sign-in within the last ten minutes. `auth.passkeys(c)` lists them and `auth.remove(c, id)` removes one, never the last, signs the user out everywhere else, and disconnects their agents.
  - **Sign-in links:** `auth.link(user, { origin })` makes a link that signs a user in once, for five minutes, such as at an origin where they have no passkey.
  - **Agents:** `auth.consent(c)` returns the request an agent made to connect, for the consent page. `auth.agents(c)` lists the user's agents and `auth.disconnect(c, id)` disconnects one. In a tool call `c.session()` is the approving user's, with `agent` set to the agent's `id` and `name`. Tokens are stored hashed, and a connection ends 30 days after approval. Pass `fetch` to `Auth` to connect agents outside Node.js and Bun (such as Cloudflare Workers), and `auth.login(c, user, { passkey: false })` to let an app directory reviewer approve an agent without a passkey on a sample account with none.
  - **`Limiter`:** rate limits your own routes, with buckets stored in `Limiter.table`. Its `key` can count each signed-in user. Sign-in has fixed limits of its own. An unavailable limiter throws instead of admitting the request.

- fc30a95: `Table` and `Database`, for Postgres. Apps supply a pg-compatible pool.

  ```ts
  const posts = new Table("posts", {
  	id: Schema.string().uuid(),
  	title: Field.text(),
  });
  const database = new Database(pool, [posts]);

  const rows = await database.sql`SELECT * FROM ${database.posts}`.parse(
  	database.posts,
  );
  ```

  - **Tables** are defined with schemas or form fields, so a table's field carries its label, description, and constraints into every form and tool that uses it.
  - **Queries:** `database.sql` queries with bound parameters, and `parse(table)` validates the rows. `sql.values(table, row)` and `sql.set(table, updates)` write a row. `Database.Query` names a query's type.
  - **Constraint errors:** `Database.unique(error, constraint)` recognizes a unique violation from pg or Bun, such as to show it on a field.
  - **Transactions:** pass `database.sql` a callback.
  - **Migrations:** `database.migrate(migrations)` applies SQL migrations with checksums and locking, each in a transaction with its history record. The migrations of library tables such as `Auth.tables` are applied first.
  - **Checks:** `database.check()` compares the live database's columns with the tables.

## 7.0.0-next.117

### Patch Changes

- Group internal state and helpers on classes so stack traces identify the owning class. The public API is unchanged.
- Validate invalid query results and bulk inserts once per row, preserving the row index in each issue.

## 7.0.0-next.116

### Patch Changes

- Faster rendering, database rows, and smaller memory footprint:

  - Array children that are primitives, void tags, or already-validated leaf elements render directly without allocating a child `Renderer`, and `Parallel` clears finished children as they stream so GC can reclaim them mid-stream.
  - `Tag.toString()` skips URL attribute checks when a value has no `:`, and the shared end-tag map is bounded.
  - `Database` skips per-row path array allocation on valid rows and hoists table write schema lookup out of bulk insert loops.
  - `Multipart` allocates its scratch buffer lazily (4 KiB for small forms instead of 65 KiB upfront).
  - `Context` avoids lowercasing `Accept` on browser HTML requests and skips the `attachment` regex when `Content-Disposition` is absent, and trailing-slash middleware returns `next()` directly on matched routes.
  - `Token.#keys` is bounded and evicts rejected promises, and `Codec.read` and `Metadata.fetch` always cancel and release stream readers in `finally`.

## 7.0.0-next.115

### Patch Changes

- 6e36a20: Auth's sessions' `passkey` column is in `auth:1`, which changes its checksum, and `auth:2` is gone. A database that applied next.114's `auth:2` drops its row from `migrations` and sets `auth:1`'s checksum to `0cf03b9177f1280559b4a8ed1d47aea1cc5a4c27dd4308513ef227af01b64694`; one that applied an earlier `auth:1` also adds the column with `ALTER TABLE auth_sessions ADD COLUMN passkey boolean NOT NULL DEFAULT true`.

## 7.0.0-next.114

### Patch Changes

- 7fbe047: `auth.login(c, user, { passkey: false })` lets the session allow an agent on the consent page without a passkey, for an account with none, such as an app directory's reviewer's sample account. Once the account has a passkey, Allow asks for it. Auth's migration `auth:2` adds the `passkey` column to `auth_sessions`, so run `database.migrate()` before deploying.

## 7.0.0-next.113

### Patch Changes

- f537b7c: - In a paragraph, `Render.raw` Markdown source of only spaces no longer lets the text after it start a line unescaped, an emphasis around source keeps its spaces outside, and a line of source keeps its end, such as a line break's two spaces.
  - `c.reject()` keeps a return address's query name that starts with `?`, and its empty parts.
  - A refused row keeps a numeric hidden value, such as an ID of `7`, which the page writes as `"7"`.
  - A list of hidden values, `Field.list(Field.hidden())`, reads each value sent. It read none.
  - `c.reject()` keeps nothing when a later middleware gives its redirect a body.

## 7.0.0-next.112

### Patch Changes

- b10cf24: `c.json()` with a value JSON writes as nothing, such as `undefined`, a function, or a symbol, is a type error, as a `bigint` already is. It sent an empty body as JSON.

## 7.0.0-next.111

### Patch Changes

- 4b9e014: - Markdown source from `Render.raw` that starts a line in a paragraph is written as it is again, so a one-line `## Heading` is not escaped.
  - A refused list's row whose hidden value the page does not give, such as a row the person added, has none, instead of the page's row in its place.

## 7.0.0-next.110

### Patch Changes

- f172dc2: `c.reject()` in a `Route.get` route's middleware is a type error. It answers a form sent with POST; a GET form answers its issues with a 422 and its page.

## 7.0.0-next.109

### Patch Changes

- 866c51b: Fix what a fourth review found:

  - The MCP endpoint's check for DNS rebinding no longer takes a name that starts like a loopback address, such as `127.0.0.1.evil.example`, for this machine.
  - A refused list's row keeps the hidden value it was sent with, such as its ID, when the page gives that value too, so rows a person moved or removed are not shown with another row's ID. One the page does not give is still replaced.
  - A return address that already names a form keeps the rest of its query as written.
  - The docs check an emptied required field before `sql.set`, show the button in a custom `add.Form`, and say when a column's schema can check a route parameter.

## 7.0.0-next.108

### Patch Changes

- bf245e0: Faster in a few places a performance review found:

  - A form refused with a streamed file stops its upload instead of reading the rest of it.
  - A page read as Markdown is no longer rendered after `</main>`, and what a skipped element such as an `<svg>` holds is not read.
  - A schema no longer makes its Standard Schema object until another library reads it, so each route keeps less memory, and parsing does not wrap each value it checks.
  - `route.url()` without a search, checking `Accept` for Markdown, a valid form's values, and a request's cookies and memos do less work.

## 7.0.0-next.107

### Patch Changes

- 6340753: Fix what a third review found:

  - An agent's tool call can send a streamed file before the form's other fields.
  - `c.reject()` keeps nothing when middleware answers in its place, keeps its return address's query as it was written, and a refused list keeps each row's hidden value from the page.
  - `c.redirect()` encodes a route written in Unicode, so the `Location` header is valid.
  - Markdown keeps a link to another site as written, and escapes a heading marker of any length.
  - A Postgres `numeric` too large for a number no longer matches a bigint literal it rounds to.

## 7.0.0-next.106

### Minor Changes

- a10ef5b: `c.reject()` is synchronous, like `c.redirect()`. It sets the response at once, and what it keeps for the form to show is written as the response is sent, only if a later middleware has not answered otherwise. The docs answer a GET form's issues, such as a search's, with a 422 and its page, so an agent gets an error instead of results it could take as an answer.

## 7.0.0-next.105

### Minor Changes

- 114d130: `c.reject()` answers a form's issues: a 303 back to the form for a browser, and a 422 listing them for an agent's tool call. Give it messages for issues found after parsing, such as `c.reject({ email: "Already registered" })`.

  - **Breaking:** `result.url` and `result.invalid()` are removed. Replace `c.redirect(result.url, 303)` with `c.reject()`, and `c.redirect((await result.invalid(messages)).url, 303)` with `c.reject(messages)`. Return it, as it finishes the response.
  - An agent's tool call is no longer answered with something other than what the route sent. A GET form's issues are on the page the route renders, which the agent reads.

## 7.0.0-next.104

### Minor Changes

- 68f4534: `c.mcp` is `true` when an agent calls a route as a tool, so middleware can tell those calls apart, such as to trace each one by `c.route.tool.name()`.

## 7.0.0-next.103

### Patch Changes

- ccd7cd4: A session has `started`, when the person signed in, so a route can ask for a recent sign-in before a change such as an account's email. An agent's tool call has none.

## 7.0.0-next.102

### Patch Changes

- eea7a5c: Agents can connect outside Node.js and Bun with Auth's new `fetch` option, which downloads their client ID metadata documents. Pass `fetch` where the network cannot reach private addresses, such as Cloudflare Workers. Node.js and Bun keep the default, which refuses private and other special-use addresses.

## 7.0.0-next.101

### Patch Changes

- 91cdd31: A request nothing answers is an empty 200 again, the Fetch API's default status, as before next.100.

## 7.0.0-next.100

### Patch Changes

- d60db73: A request nothing answers, such as one for a path no route matches, is an empty 404, where it was an empty 200. Give it a page with a not found middleware, which checks `c.res.body === undefined && (c.res.status ?? 404) === 404` after `next()`, so a route's own empty answer, such as a 204, is kept.

## 7.0.0-next.99

### Patch Changes

- 9a38972: An element whose only child is text renders as one chunk. A page of mostly such elements renders to HTML about 15% faster, and a large one holds about a quarter less memory at its peak.

## 7.0.0-next.98

### Patch Changes

- a46503e: Each passkey from `auth.passkeys(c)` has its `algorithm`, `"ML-DSA-65"`, `"ML-DSA-44"` or `"ES256"`, so an account page can say which to replace.

## 7.0.0-next.97

### Patch Changes

- b79b14a: Passkeys can sign with ML-DSA, the post-quantum signature algorithm. Registration offers ML-DSA-65 and ML-DSA-44 before ES256 where the runtime's Web Crypto verifies them, so an authenticator that makes one does, and every other makes ES256 as before. Existing passkeys and the tables are unchanged.

## 7.0.0-next.96

### Patch Changes

- 0586a52: Fix what a second review found:

  - A form given a generator as its `search` keeps the search.
  - A page's search is kept as it was written in the address a form returns to.
  - A percent escape in a path matches in either case, `%c3` as `%C3`.
  - The passkey forms take a `search` as a route's form does.
  - A `numeric` with a scale, such as `5.00`, converts to a bigint.
  - An `<ol start>` is read as an integer in Markdown.

## 7.0.0-next.95

### Patch Changes

- 3924281: - `search` in `url()`, `Anchor`, `Form`, and `Button` takes an object with numbers, and leaves out a value that is `undefined`: `list.url({ search: { q, page: 2 } })`.

## 7.0.0-next.94

### Patch Changes

- 746e93b: - `url()` and the components add no `?` for a `search` that is empty.
  - `result.back`, and a refused submission's `url`, never take a page whose path starts with `//`.

## 7.0.0-next.93

### Patch Changes

- 9697ed8: - A valid `c.data()` result has `back`, the page the form was sent from when it is of this origin, to redirect to when a form is on more than one page.

## 7.0.0-next.92

### Patch Changes

- f0d9a4b: - A streamed file field takes one file, or with `multiple()` as many as its `max()`. More throw a `Multipart.Limit` from the stream, where every one was yielded.
  - A `.` before a parameter, as in `/files/.:name`, stays in the pattern, where it was dropped.
  - A passkey form on a route whose path has characters a URL encodes, such as `/café`, signs in.
  - A mixed `Schema.enum()` such as `["1", 2]` keeps a value it allows as read, and a bigint `Schema.literal()` or `Schema.enum()` converts an `int8` column to a bigint.
  - `Schema.enum()` with bigint values reports an issue, where it threw, and `Schema.date().min("0000-02-29")` is a date.
  - An `<ol>` with a blank `start` is numbered from 1 in Markdown.

## 7.0.0-next.91

### Patch Changes

- 4405e4c: - A page answering HEAD is not rendered, so an event stream does not hold the request open.
  - `c.etag()` answers 412 to a matching `If-None-Match` on a method other than GET or HEAD, such as a PUT, where it answered 304.
  - A route whose path has characters a URL encodes, such as `/café` or `/＠:username`, is found.
  - Each file of a streamed `Field.file().multiple()` is checked on its own, where every one was refused.
  - `Schema.date().min()` and `max()` throw for a day the calendar does not have, such as `2026-02-30`.
  - An `int8` or `numeric` column read with a numeric `Schema.literal()` or `Schema.enum()` is converted to a number.

## 7.0.0-next.90

### Patch Changes

- 9b99619: `form.component({ name }).props` is what an input, textarea, or select gives its control: its `id`, `name`, `required`, and the attributes that tie it to its description and issue. Spread it on a control of your own, such as a `<select>` of stars for a number, and the field's `Label` and `Issue` still name it.

## 7.0.0-next.89

### Patch Changes

- f89dbe4: - `Mcp`'s `instructions` can be a function, called when an agent asks, so it can name a route's tool with `route.tool.name()` from a module in an import cycle.
  - `route.url()` names the route and the parameter when a value is empty, `.`, or `..`, such as `Route "/@:username": parameter "username" is empty`.

## 7.0.0-next.88

### Patch Changes

- 6a10761: - `register.Form` takes a function child given `Field` and `Fields`, as a route's form does. `register.Field` and `register.Fields` are removed.
  - `auth.logout(c)` resolves nothing instead of `null`.
  - A `Limiter`'s `key` is given `req`, `url`, `ip`, and `session`, without `res` or `cookie`.
  - `Auth.Credential` is removed. A passkey row is `Schema.Infer` of `Auth.tables`' `auth_credentials`.
  - `Multipart.Options` takes `undefined` for `memory` and `payload`, as it does for `parts`.

## 7.0.0-next.87

### Patch Changes

- 87695a0: `Database.unique()`, Auth's duplicate and deleted-account refusals, and migration errors read the SQLSTATE from `errno` too, where Bun's `PostgresError` puts it.

## 7.0.0-next.86

### Patch Changes

- 5e0f5ea: - `c.etag()` answers 304 when `If-None-Match` holds the tag as a weak one, in a list, or is `*`, as a proxy that compresses the response sends it.
  - A route for `HEAD` runs for a HEAD request. One without its own still finds GET's.
  - A time at its `max()` passes when written with zero seconds, such as `17:00:00` for `17:00`.
  - In Markdown, an `<ol start={0}>` starts at 0.
  - `multipart.data()` keeps a field with an empty name, as `request.formData()` does.

## 7.0.0-next.85

### Patch Changes

- 287b4d7: `app.fetch` no longer takes the IP from a server passed as its second argument. On Bun, pass it as on any server: `app.fetch(request, { ip: server.requestIP(request)?.address })`.

## 7.0.0-next.84

### Patch Changes

- ea8500b: `app.fetch` takes the client's IP from a server passed as its second argument, as Bun's is, so `Bun.serve(app)` sets `c.ip`.

## 7.0.0-next.83

### Patch Changes

- 27f2631: Fixes from a second security review:

  - A list counts at most one part a cell for each of its rows, so an open-ended cell, such as `checkboxes` of a schema, does not multiply the 1000.
  - A form's parts stay within the app's own `multipart.parts`.
  - A streamed file is checked by its name and type, such as with `accept()`, before its body is read, one left empty is missing, and `result.stream` holds only the parts of streamed fields that pass.
  - The passkey script resolves its URLs against the page's own address, not a `<base>` added to the page, and its `src` is a whole URL. A submission that validation stops clears the signed passkey.
  - `auth.remove(c, id)` also disconnects the user's agents, and an agent cannot call it or `auth.disconnect`.
  - A `javascript:` URL is left out of `formAction`, `HREF` and other spellings of the URL attributes.
  - In Markdown, a carriage return ends a line as `\n` does, a field's label is one line, and a submit input that submits elsewhere says where.
  - An enum's issue writes its values once, not for each bad value.
  - A `Limiter` with a limit under one admits no one.

## 7.0.0-next.82

### Patch Changes

- db90ee2: An attribute name that would break its tag, such as a key from a user's object spread into props, is left out, as is a `javascript:` URL in `href`, `src`, `action`, `formaction`, `data` or `xlink:href`. A tag name that is not one throws. The passkey script only sends a passkey to the page's own origin.

## 7.0.0-next.81

### Patch Changes

- 3169889: Fixes from a security review:

  - A cookie's value ends at its `;`, so a quote in one cookie cannot take in the session cookie after it.
  - A refused submission is kept in the `__Host-form` cookie, which only the app's own host can set, at `Path=/`, so a `;` in the page's path cannot add attributes to it.
  - A field that takes any number of values, such as `Field.file().multiple()`, `lines()` and `checkboxes` of a schema, takes at most 1000, and `Multipart` takes at most 1000 parts by default, so a body of many tiny parts is refused before it is read.
  - A multipart limit set to `undefined` or `NaN`, such as from an unset environment variable, keeps its default instead of turning the limit off.
  - An MCP write that redirects with 307 or 308 is followed only to another tool.
  - `auth.remove(c, id)` signs the user out everywhere else.
  - In a page's Markdown, a submit input's value, a field's rule values and a code block's language are escaped.
  - A number field takes only decimal text, and spaces alone are empty.

## 7.0.0-next.80

### Patch Changes

- cfba9ec: `c.url` is parsed as the request starts again, and a schema's issues have their stacks again.

## 7.0.0-next.79

### Patch Changes

- 3cc00bb: Faster requests, rendering, Markdown, forms and multipart parsing.

  - An element whose child is text alone renders as one chunk with its tags, so iterating a render yields `<p>text</p>` whole.
  - `c.url` is parsed the first time it is read, and routes are matched from the request's path.
  - `App.Mount` has `tools`, the app's tools by name, which the MCP endpoint finds a called tool by.
  - A schema's issues have no stack.
  - Multipart parts' headers are checked once, and the boundary is searched for from two places at once.

## 7.0.0-next.78

### Patch Changes

- 4cba6ca: Remove type assertions and conditions TypeScript no longer needs, found with oxlint, which `npm run check` now runs.

## 7.0.0-next.77

### Patch Changes

- 788e49b: Inline values used once, share the origin check of the MCP endpoint's routes, and walk Markdown's elements with one finder.

## 7.0.0-next.76

### Patch Changes

- 9a53b59: Document every member the way v6 did, with `@param`, `@returns` and `@template` on functions and generic types, and write inline comments in v6's style.

## 7.0.0-next.75

### Patch Changes

- ff50886: A list's row controls start their IDs with the form's method and address too, as its other fields and its column labels do: `post_recipes_k3f9_cooks-ingredients.0.name`. They kept bare IDs, so two forms on a page with a list of one name shared them.

## 7.0.0-next.74

### Minor Changes

- 4c6498e: A form's field IDs start with its method and the address it posts to, named as a tool is: `post_items_2_rename-name`.

  They were the field's name for the first form on a page and numbered after it, `f2-name`, counted as each form started to render. A form whose component waited on a read was counted later than its place on the page, so which form was first, and so its IDs, could change from one request to the next. Now a form's IDs are the same on every request, and two forms on a page never share one. A form made with `Form.bind`, outside a route, keeps its fields' names as their IDs.

## 7.0.0-next.73

### Patch Changes

- 31a36b0: The multipart parser uses its own boundary search again on every runtime. The last release used Node's `Buffer.prototype.indexOf` on Node only, which made the parser behave differently by runtime.

## 7.0.0-next.72

### Patch Changes

- 4c17aa2: A multipart body is parsed about twice as fast on Node for large files.

  On Node the parser finds each boundary with `Buffer.prototype.indexOf`, read from the global so nothing imports `node:`, where there is at least 8 KB to search. A 100 MB file in 64 KB chunks parses in about half the time. Smaller searches, and Deno, Bun, and Workers, keep the parser's own search, since the native one is slower there.

## 7.0.0-next.71

### Patch Changes

- 512b520: A page's forms have IDs of their own, a forwarded write is followed, and the render-ahead limit is removed.

  - Two forms on a page with a field of one name both rendered `id="title"`, so a label could name the wrong input. The first form keeps the field's name as its ID, and each after it is numbered: `f2-title`, with its issue and description to match.
  - An agent's write that a route sends on with a 307 or 308 is followed within the app, with its method and body. It was reported as done, though the route that does it was never called.
  - The MCP endpoint answers a request from another origin with 403 on GET and DELETE too, where it answered 405.
  - The limit on how far a child renders before its turn, added in the last release, is removed: children render and queue as far as they can, as before.

## 7.0.0-next.70

### Patch Changes

- f6cba5f: A child renders at most about 256 KB before its turn.

  Children beside each other start together, and those after the one being sent queue what they render. One that streams a lot, such as a large list from a generator, behind one that is slow was rendered whole into memory before any of it was sent: 32 MB in a test. It now stops about 256 KB ahead and goes on as it is read. What each child waits for still starts as soon as the page does.

## 7.0.0-next.69

### Minor Changes

- ef93b5b: An MCP endpoint says what the app is, a tool says when it is safe to retry, and a route knows which agent is calling.

  ```ts
  new Mcp({
  	name: "posts",
  	title: "Posts",
  	version: "2.3.0",
  	websiteUrl,
  	icons,
  });

  Route.post("/posts/:id").describe("Change a post", { idempotent: true });

  const session = await c.session();
  session?.agent; // { id, name } for an agent's call, undefined for a person's
  ```

  - `Mcp` takes `title`, `version`, `description`, `websiteUrl`, and `icons`, sent as the server's info. The version was always `1.0.0`, which is still the default.
  - `describe` takes `idempotent: true` for a route that leaves the same result when called again with the same arguments. It is sent as `idempotentHint`, which a tool that reads always has.
  - A session made for an agent's tool call has `agent`: its client ID, which `auth.disconnect` takes, and the name it gave itself. An app can keep its own log of what each agent did.

## 7.0.0-next.68

### Minor Changes

- 066d073: `route.tool.name()` is a function, and `describe`'s function takes no argument.

  ```ts
  const publish = Route.post("/posts/:id/publish").describe(
  	() => `Publish a post. To undo it, call ${unpublish.tool.name()}.`,
  );
  ```

  - `route.tool.name()` gives a route's tool name anywhere, as `route.url()` gives its address. It was the property `route.tool.name`.
  - `route.tool` always exists. For a route with no description, which is no tool, `name()`, `title`, and `description` throw, where `route.tool` was `undefined`.
  - The function `describe` takes is given nothing: read the name from the route. It replaces `(tool) => ... tool(route)` from the last release.

## 7.0.0-next.67

### Minor Changes

- 03ea93c: `describe` takes a function, to name another route's tool in a description.

  ```ts
  const publish = Route.post("/posts/:id/publish").describe(
  	(tool) => `Publish a post. To undo it, call ${tool(unpublish)}.`,
  );
  ```

  A description is a string, written as its module loads, so two routes that named each other's tools could not both come first, and across modules it was an import cycle. The function is called once every route exists. `tool(route)` gives the route's tool name, so a renamed route updates every description that names it, and naming a route with no description is an error as the app starts.

## 7.0.0-next.66

### Patch Changes

- f7a8e37: A read that follows a redirect starts with `Read /page`, not `Redirected to /page`.

  An agent took `Redirected to` at the top of a read for a write having happened, which is what that line means after a write.

## 7.0.0-next.65

### Minor Changes

- 790a60f: `route.issues(c)` reads whether a submission to a route's form was refused, for the page around the form.

  ```tsx
  const refused = await create.issues(c);

  <details open={Boolean(refused)}>
  	<create.Form />
  </details>;
  ```

  A fold that holds a form could only open on a refusal from inside the form's function, which put the `<details>` inside the `<form>`: a fold that also holds other forms can't do that, since forms don't nest, and styles written for the usual order broke. A route with parameters takes them as its form does, `update.issues(c, { id })`.

## 7.0.0-next.64

### Patch Changes

- 7945932: A refused hidden field shows its issue, and its control is no longer marked.

  A hidden field that failed rendered `aria-invalid`, `aria-describedby`, and `autofocus` on an input nobody can see or focus, and no message, so `aria-describedby` named an element that was not there. The control now has none of them, and the field's `Issue` renders the message.

## 7.0.0-next.63

### Patch Changes

- 439b767: Forms at one address are told apart by their hidden values.

  A page of rows that each post to the same route with the same parameters, and differ only by a hidden field such as the row's ID, showed a refused submission in every row. A form given a hidden field's value in `values` now shows only a refusal that was sent with that value.

## 7.0.0-next.62

### Patch Changes

- 0b0ce3c: `describe` takes its options only on a route that writes, and `auth.guard` redirects to an absolute address.

  - `Route.get(...).describe("...", { destructive: false })` is a type error: a route that reads is never destructive, so the option did nothing there.
  - `auth.guard`'s redirect to the authentication page is an absolute URL, as the redirect of a refused form is, so a test compares the two the same way.

## 7.0.0-next.61

### Minor Changes

- 5555e9d: A route's `Form` takes `values`, and a function child that lays out its fields. `route.form()` is removed.

  ```tsx
  <update.Form params={{ id }} values={post} />

  <update.Form params={{ id }} values={post}>
  	{(form) => (
  		<>
  			<form.Field name="title" />
  			<button>Save</button>
  		</>
  	)}
  </update.Form>
  ```

  - There is one way to make a form: the route's `Form`. `values` fills its fields, and `params` is on the tag as it is for any route.
  - A function child is given the form's parts: `Field`, `Fields`, `component({ name })`, `issues`, and `values`. They are plain again, with no `c` and nothing to await, since the form has read the request before it calls the function.
  - To act on a refusal outside the fields, such as opening a `<details>`, put it inside the form's function, where `form.issues` is.

## 7.0.0-next.60

### Minor Changes

- 0b5ef33: `Database.Query` names the type of a query from `database.sql`.

  ```ts
  export const userOf = (id: string) =>
  	database.sql`SELECT * FROM ${database.users} WHERE ...`.parse(
  		database.users,
  	);
  ```

  An exported function that returns a query had no type a declaration file could name, so it was an error in a project that emits declarations, unless the function was `async` or its return type was written out as a `Promise`. `database.sql`, `sql.values`, `sql.set`, and `parse` return a `Database.Query`.

## 7.0.0-next.59

### Minor Changes

- 8f3c26c: A refused submission is shown only by the form it was sent to, and a form takes its route's parameters where it is made.

  ```tsx
  const save = update.form(recipe, { id });

  <save.Form>
  	<save.Field name="title" />
  	<button>Save</button>
  </save.Form>;
  ```

  - **Fixed:** a refused submission was shown by every form on the page with the same field names, such as the one in each row of a list, or another route's. Someone who corrected the first form they saw could save one record's edit into another. What is kept now names the form it was sent to.
  - `route.form(values, params)` takes the pattern's parameters, and its `Form` takes no `params`. Leaving them out for a route that has them is a type error. A form that starts empty is `route.form(undefined, params)`.
  - `Form`, `Field`, and `Fields` are components: calling one as a function, which lost the request with no error, is a type error.
  - A component whose context is typed with a route's parameters, such as `c: Context<{ id: string }>`, is no longer accepted as a tag, since it can be rendered on any page.
  - A form that posts to the address of the page it is on has no `_return` in its action, since a refusal returns there already.
  - The cookie that keeps a refused submission has a new format, so one kept before this version is not shown.

## 7.0.0-next.58

### Patch Changes

- 471e7bc: A route's form keeps less of its own state, and the docs describe forms and sessions as they are now.

  - The route's own `Form` is its bound form's, with no registry between them, and a form's fields read what a request kept through one function.
  - `auth.guard` uses the form's own `_return` name and the shared method names.
  - Docs: the `state` and `values` props are gone from the route page, examples that need someone signed in use `auth.guard`, and `Context.Session` is named.

## 7.0.0-next.57

### Minor Changes

- 768d35f: `Context` is what reads a request, and `Middleware.Context` is what answers it.

  ```tsx
  import type { Context, Middleware } from "ovr";

  // a component, or any function that only reads
  function NavLink(props: { href: string }, c: Context) {
  	c.url; // also req, ip, params, route, session(), memo(), cookie.get()
  	c.redirect("/"); // type error
  }

  // a function of your own that answers the request
  const gone = (c: Middleware.Context) => c.text("Gone", 410);
  ```

  - A component runs once the response has begun, so a header, a cookie, or a redirect from one was lost with no error. A component's `Context` no longer has them: `res`, `cookie.set`, `redirect`, `html`, `json`, `text`, `markdown`, `etag`, `data`, and `multipart` are a `Middleware.Context`'s.
  - A middleware's `c` fits wherever a `Context` is asked for. Name `Middleware.Context` only for a function that answers the request.
  - `auth.forms(c)`, `auth.login(c)`, and `auth.logout(c)` take a `Middleware.Context`, since they set cookies. `auth.passkeys(c)`, `auth.remove(c, id)`, `auth.agents(c)`, and `auth.disconnect(c, client)` take a `Context`, as a form's `issues(c)`, `values(c)`, and `component(c, props)` do.

## 7.0.0-next.56

### Minor Changes

- a5d086a: `auth.guard` wraps a route that needs someone signed in.

  ```tsx
  Route.get("/recipes").use(auth.guard(() => <Book />));

  Route.post("/recipes").use(
  	auth.guard(async (c) => {
  		const { user } = await c.session(); // never null here
  	}),
  );
  ```

  Anyone else is redirected to the authentication `page`, and comes back once they sign in: to the page they asked for, or to the page the form they sent was on.

- a5d086a: A route's form reads the request itself, so `route.form` takes no `c`, and the route's own `Form` shows a refused submission.

  ```tsx
  // the simplest form now shows what was refused
  <signup.Form />;

  // to lay out the fields, or start from a record
  const save = update.form(recipe);

  <save.Form params={{ id }}>
  	<save.Field name="title" />
  	<button>Save</button>
  </save.Form>;
  ```

  - `route.form(values)` is not awaited and takes no `c`. Its `Form`, `Field`, and `Fields` are components, which read the request from the context they are rendered for.
  - What a page reads outside of a component takes `c`: `await save.issues(c)`, `await save.values(c)`, and `await save.component(c, { name })`.
  - `<route.Form />` returns a refused submission to the page it is on, with what was sent and what was wrong.
  - Forms of one route on a page, such as one in every row, read what was refused once.

## 7.0.0-next.55

### Patch Changes

- 41feaa6: A response to a browser that sends the session cookie is `Cache-Control: no-store` before its route runs.

  Reading the session set the header, which a component that read it while the page streamed was too late to do: after its first `await`, the page went out without it. Nothing is looked up, a visitor's responses are as they were, and a route that reads no session can still set its own `Cache-Control`.

## 7.0.0-next.54

### Minor Changes

- 199a631: `JSX.Component` types a component taken as a value.

  ```tsx
  function Card(props: { icon: JSX.Component<{ size: number }> }) {
  	return <props.icon size={16} />;
  }
  ```

  A component fits it whether or not it reads the context, which is its second parameter.

## 7.0.0-next.53

### Minor Changes

- a77887d: `Context` is exported, and a render takes the `context` to give its components.

  ```tsx
  import { type Context, Render } from "ovr";

  function NavLink(props: { href: string }, c: Context) {}

  const html = await new Render({ markup: <Page /> }, { context: c }).string();
  ```

  - `Middleware.Context` is removed: import `Context`. `Middleware.Context.Cookie.Options` is `Context.Cookie.Options`.
  - A render of Markdown that is given a `context` resolves links against the request's URL, unless `base` is given.

## 7.0.0-next.52

### Minor Changes

- d47e21c: A component is given the request's context as its second argument, and `c.memo` shares a function's result for the request.

  ```tsx
  const friendsOf = (user: string) => sql`...`.parse(friends);

  async function Share(props: { user: string }, c: Middleware.Context) {
  	const friends = await c.memo(friendsOf)(props.user);
  }

  <Share user={session.user} />;
  ```

  - A page no longer passes `c` down to the components that need it. A render made on its own, outside of a request, has no context to give.
  - `c.memo(fn)` returns `fn`, run once for each set of arguments for the rest of the request, compared as `===` does. Components that each read the same rows query once, and the route shares the same results through its own `c`.

## 7.0.0-next.51

### Minor Changes

- 6c80bff: `auth.passkeys(c)` lists the signed-in user's passkeys, and `auth.remove(c, id)` removes one, as `auth.agents(c)` and `auth.disconnect(c, id)` do for agents.

  ```ts
  const passkeys = await auth.passkeys(c);
  // [{ id, name, created, origin, synced }]

  await auth.remove(c, id); // true when it was removed
  ```

  `remove` keeps an account's last passkey, also when two are removed at once, and returns `false` then or for an ID that is not the user's. Both throw when nobody is signed in. They replace reading and deleting `auth_credentials` rows yourself.

## 7.0.0-next.50

### Patch Changes

- 1f57f56: A route's own `Form` renders the route's fields again, so the shortest form needs no `const`: `<add.Form submit="Add" />`. It is the same for every request. The form that shows what a refused submission sent is still `route.form(c)`.

## 7.0.0-next.49

### Minor Changes

- addf34d: A route's form is bound to the request once, a refused submission is kept in a cookie in place of the URL, and every field keeps what was sent.

  **`route.form(c, values)`** returns the route's form as the request sees it: `Form`, `Field`, `Fields`, `component`, and the `issues` and `values` of a refused submission. It replaces the `state` and `values` props, `route.Field`, `route.Fields`, `route.component()`, and `route.state()`.

  ```tsx
  // before
  <update.Form params={{ id }} state={c.url}>
  	<update.Field name="title" values={post} state={c.url} />
  	<button>Save</button>
  </update.Form>;

  // after
  const save = await update.form(c, post);

  <save.Form params={{ id }}>
  	<save.Field name="title" />
  	<button>Save</button>
  </save.Form>;
  ```

  - `save.component({ name })` is no longer awaited, and `save.issues` replaces `await route.state(c.url)`.
  - A component that lays out fields for more than one route takes the form, typed `Field.Bound<typeof fields>`.
  - A route's own `Form`, such as `<remove.Form params={{ id }} />`, is a plain form with a submit button. It no longer renders the route's fields.

  **A refused submission is kept in a cookie.** It is compressed, lasts an hour, is sent only to the page the form is on, and cannot be read by a script. The redirect's address names it with a short ID, `?_form=3f9a2c1e`, so nothing a person typed is in an address, a history, or a log. A cookie holds a long form: a recipe of 100 ingredients with its steps and notes.

  **`persist()` is removed.** Every field keeps what was sent, except a file and a password. Delete each `.persist()`.

  **A GET form's state is its URL.** `route.form(c)` fills its fields from the search params and shows what is wrong with them once the URL has any. There is no `_form` for a GET form, and a GET route renders its form in place of redirecting to `result.url`.

  **`auth.forms(c)` returns forms of the same shape:** `register`, `login`, `add`, `link`, and `logout`, each with a `Form`.

  ```tsx
  // before
  const { Register, Login } = auth.forms(c);

  <Register>
  	<Register.Field name="email" />
  	<Register.Issue />
  </Register>;
  <Login />;

  // after
  const { register, login } = auth.forms(c);

  <register.Form>
  	<register.Field name="email" />
  	<register.Issue />
  </register.Form>;
  <login.Form />;
  ```

  `add.Form` returns to the page it is on, without a `state` prop.

  `result.search` is removed from a refused result: redirect to `result.url`.

## 7.0.0-next.48

### Minor Changes

- c941740: A form's state is compressed with the platform's own `CompressionStream`, which makes it a third the length it was uncompressed: a recipe of 100 ingredients with its steps and notes is kept whole. Reading and writing the state is asynchronous now, so three calls are awaited:

  ```ts
  const invalid = await result.invalid({ email: "Already registered" });
  const refused = await create.state(c.url);
  const Items = await save.component({ name: "ingredients", state: c.url });
  ```

  `c.data()`, and the `Form`, `Field`, and `Fields` components, are used as before.

## 7.0.0-next.47

### Minor Changes

- d923b28: A form's state is compressed in the URL, so a long form keeps what was typed when a submission is refused. A recipe of 50 ingredients with its steps and notes is kept whole, where 20 ingredients lost the steps and the notes. A single value is no longer limited to 512 characters. The state is at most 5 KB in the URL, shorter than before for a form that already fit, and values are still left out from the last field back when it is larger.

  Nothing changes in an app: fields opt in with `persist()` as before. A URL with state from an earlier version is ignored.

## 7.0.0-next.46

### Patch Changes

- 00b4884: `Tester` finds the app's `Auth` itself, as it does the MCP endpoint, so it no longer takes `auth`: `new Tester({ app, user: "user-1" })`.

## 7.0.0-next.45

### Minor Changes

- e9c9e74: `Schema.date()` takes an earliest and latest date with `min()` and `max()`, written as a date field's are: `Schema.date().min("2026-01-01")`, or a date and time such as `"2026-12-31T23:59:59Z"`. One that is not a date throws where it is written.

## 7.0.0-next.44

### Minor Changes

- ac5baaa: `step(n)` checks that a number is a multiple of `n`, such as halves or fives. A number or range field's control gets it as its `step`, so the browser checks it too, and the tool's JSON Schema gets `multipleOf`.

  ```ts
  Field.number().min(0.5).max(5).step(0.5); // 0.5, 1, 1.5, to 5
  ```

  It replaces `control({ step: 0.5 })` with a `refine` beside it. `step` is now a type error in a number or range field's `control()`, as `accept` and `pattern` are, since only the browser checked it there.

## 7.0.0-next.43

### Patch Changes

- ccd182e: `pattern(source)` no longer needs a message. A browser shows the control's `title` when a value does not match, and that is now the field's hint, or its description, which already says what the value must be. The message is optional, as every other check's is, and is `Expected pattern …` by default.

  ```ts
  Field.text()
  	.hint("3 to 30 lowercase letters, numbers, or _")
  	.pattern("[a-z0-9_]{3,30}");
  ```

## 7.0.0-next.42

### Minor Changes

- 8e2f846: A field's constraints are written once and checked by the browser, the server, and shown to agents.

  - `min()` and `max()` write `minlength` and `maxlength` on text inputs and textareas, and `min` and `max` on number and range inputs. They were only checked on the server.
  - A number or range input that is not `int()` gets `step="any"`, so the browser takes the decimals the server does. Remove `control({ step: "any" })`.
  - Date and time fields take an earliest and latest value: `Field.date().min("2026-01-01").max("2026-12-31")`, and the same for `datetime`, `month`, `week`, and `time`, each written as its picker writes a value.
  - `pattern(source, message)` checks that the whole string matches, as an input's `pattern` attribute does. A text input gets the attribute, with the message as its `title`, and the tool's JSON Schema gets the pattern. It replaces a `pattern` in `control()` repeated in a `refine`.
  - `Field.file().accept(["image/jpeg", "image/png"])` sets the picker's types and refuses any other on the server, also a file that does not say its type. Agents read the types in the tool's description.

  `accept` and `pattern` are now a type error in `control()`, where only the browser checked them. Use the methods.

## 7.0.0-next.41

### Minor Changes

- fdc1d89: `Tester`, from `ovr/test`, tests an app as a signed-in person and as their agent, without a browser, a passkey, or an agent.

  ```ts
  import { Tester } from "ovr/test";

  const ross = new Tester({ app, auth, user: "user-1" });

  // as the person: the route's own request, signed in
  const saved = await ross.fetch(create, { data: { title: "Chili" } });

  // as their agent: a tool call through the MCP endpoint
  const result = await ross.call(create, { title: "Chili" });
  ```

  `fetch` sends a form's fields as its form does, a list as rows and a file as a `File`, and keeps the cookies the app sets. `call` returns the tool's result, and throws when the endpoint refuses the request. Run tests against a database of their own: signing in and connecting the agent write real rows.

  `route.state(url)` reads what a URL holds for the route's form after a refused submission: its issues, and the values kept. Use it in a test, or on a page to open the `<details>` a form is in instead of reading `_form` yourself:

  ```tsx
  <details open={Boolean(create.state(c.url)?.issues)}>
  ```

## 7.0.0-next.40

### Patch Changes

- 6a8caab: A radio or checkbox group in a list's cell is a `<fieldset>`, named by its column's heading, where it was a `<div role="group">`. It carries the group's description for an agent in the browser, which reads it only from a fieldset.

## 7.0.0-next.39

### Patch Changes

- 20bb4d8: A radio or checkbox group gives an agent in the browser its description on its `<fieldset>`, where Chrome reads a group's `toolparamdescription`. It was on each box, which Chrome does not read, so a group had no description.

## 7.0.0-next.38

### Patch Changes

- 0e9715a: The option types of a render are `Render.Options.Markup` and `Render.Options.Markdown`, where they were `Render.Markup.Options` and `Render.Markdown.Options`. Inside, `Render` drives the renderers itself, without a class of each between.

## 7.0.0-next.37

### Minor Changes

- c15a886: A render is made with `new Render`, which takes the element by what to render it to, as `Render.raw` and `Render.escape` take theirs: `new Render({ markup: element }, options)` and `new Render({ markdown: element }, options)`, where they were `Render.markup(element, options)` and `Render.markdown(element, options)`.

## 7.0.0-next.36

### Minor Changes

- 9c1bfab: `Render.raw` and `Render.escape` name markup `markup`, where it was `html`, like `Render.markup`: `Render.raw({ markup, markdown })` and `Render.escape({ markup })`.

## 7.0.0-next.35

### Minor Changes

- 599e2c5: `Render.escape` takes the text by where it goes, and escapes Markdown too: `Render.escape({ html })` for an element's content, `Render.escape({ attr })` for an attribute's value, where it was `Render.escape(text, true)`, and `Render.escape({ markdown })`, for text put into the Markdown `Render.raw` is given.

## 7.0.0-next.34

### Minor Changes

- 3906e66: `Render` is the one export for rendering, in place of `Markup` and `Markdown`:

  - `Render.raw({ html, markdown })` writes what is already rendered, for `Markup.raw(html)` and `Markdown.raw(markdown, html)`. With only `html`, agents get the markup too; with only `markdown`, the page shows nothing; and an empty `markdown` hides the markup from agents.
  - `Render.markup(element, options)` and `Render.markdown(element, options)` return a render: an async iterable with `stream()` and `string()`, for `new Markup(element)`, `Markup.stream(element)`, `Markup.string(element)`, and the same of `Markdown`.
  - `Render.escape(text)` for `Markup.escape(text)`.
  - The types are `Render.Chunk`, `Render.Markup.Options`, and `Render.Markdown.Options`.
  - `c.markdown(body)` for `c.md(body)`.

## 7.0.0-next.33

### Patch Changes

- c5defc5: `Markdown.raw(markdown, html)` with one line of source stays in its line, such as a separator only agents read, `Markdown.raw(" · ", "")`, inside a list item. It was always its own block, which broke the line apart anywhere but a paragraph. Source of several lines, or whose HTML starts with a block element, is still its own block.

## 7.0.0-next.32

### Minor Changes

- 48fe2ab: A route's `Form` gives an agent in the browser more of what the MCP endpoint does:

  - `tooltitle`, the tool's title, which `route.tool.title` now holds.
  - `toolparamdescription` on a field's control when the field has a description, its label and description, and on each cell of a list, which has no label of its own. Chrome otherwise describes an argument with its label alone, and a list's cell with nothing.

## 7.0.0-next.31

### Minor Changes

- cff818b: `auth.agents(c)` lists the agents the signed-in user has connected, each with its `id`, the `name` it gave when it was approved, when it was `connected`, and when the connection `expires`. It replaces querying `auth_tokens` yourself. `auth_tokens` has a `name` column for it, in the `auth:1` migration.

## 7.0.0-next.30

### Minor Changes

- f1fd8db: - The MCP endpoint no longer serves resources: `resources/list`, `resources/templates/list`, and `resources/read` are gone, with the `page://` names. An agent reads a page with its GET route's tool, as every client we connected already did. A file in a tool's result is named by its address.
  - A tool whose route answers with JSON, such as `c.json()`, gives the value as `structuredContent` beside the text, when it is an object.
  - `auth.consent(c)` returns the host the user goes back to as `returns`, where it was `redirect`, since it is a host and not an address.

## 7.0.0-next.29

### Minor Changes

- b7f68be: A tool's name no longer ends with a hash when its pattern has punctuation: `/@:username` is `get_username`, where it was `get_username_1jl2rtc`, and `/api_keys` is `get_api_keys`. Two described routes whose names would then be the same, such as `/a/b` and `/a_b`, throw when the app starts, as other clashing names do. Only a name longer than 64 characters still ends with a hash.

## 7.0.0-next.28

### Patch Changes

- 6b5218e: A `<script>` takes any `type`, so a block of data such as `<script type="application/ld+json">` type checks. `module`, `importmap`, `speculationrules`, `application/ld+json`, and `application/json` are still suggested.

## 7.0.0-next.27

### Patch Changes

- c7045d9: A JSON Schema for a literal or an enum says its values' type beside them, such as `{ "type": "string", "enum": ["dinner", "lunch"] }`, so a select, radio, or checkboxes field in an MCP tool's input has a type, which some clients and directories require of every parameter. Values of several types list each one.

## 7.0.0-next.26

### Minor Changes

- 23ac836: - An MCP tool has a `title`, the first sentence of its route's description.
  - A tool says `destructiveHint`: `true` for one that writes and `false` for one that reads. Clients already assumed a write may be destructive, so they behave as before, and directories that require the hint now get it.
  - `describe(description, { destructive: false })` marks a route that only adds, such as one that creates a record, and never changes or deletes what is there. Its tool says `destructiveHint: false`, so a client need not confirm it. `route.tool.destructive` reads it.

## 7.0.0-next.25

### Patch Changes

- d82e9b9: The error for `preprocess()` on a table column says what to do: convert the value in your handler before inserting, or have the field reject what should not be stored.

## 7.0.0-next.24

### Patch Changes

- A tool's form lists every choice given as the page renders, however many there are.

## 7.0.0-next.23

### Patch Changes

- 07985dd: A tool's form with more than 20 choices given as the page renders lists the first five and how many there are, such as `options: 5 of 70`, so a page with a select of every record stays short for an agent. A form an agent submits itself still lists every choice.

## 7.0.0-next.22

### Patch Changes

- aec8805: When adding a passkey asks for a recent sign-in, the `Add` form confirms the person with a passkey they already have, and they press the button once more to add the new one. They no longer sign out and in again.

## 7.0.0-next.21

### Patch Changes

- cdfc7de: Adding a passkey asks for a sign-in within the last ten minutes, in that browser. A passkey outlasts the session that adds it, so a session taken over later cannot make itself a permanent way in. The form says to sign in again.

## 7.0.0-next.20

### Patch Changes

- b226add: - A list reads its rows in one pass. Before, a request with many rows cost the whole form again for every cell, so a large one could hold the server for seconds. A list also takes no more rows in one request than its `max()`, or 1,000 without one.
  - A `_return` path with a tab or a new line in it, which a browser reads as another site, is not followed after sign-in.
  - Form state in a URL shows no more rows of a list than it takes, and never sets a row's hidden value.
  - The page a sign-in link opens is sent with `Referrer-Policy: no-referrer`.
  - A file's name in an agent's tool result is only a name.
  - A write that redirects answers an agent `Redirected to /recipes`, without the `Done.` that next.18 put before it.

## 7.0.0-next.19

### Minor Changes

- 67d0646: - `result.updates` from `c.data()` is what a request sets, to update a record with: each field it sent, `null` for one sent empty, and nothing for one it left out, which keeps its value. A form sends every field it has, and an agent's tool call only the arguments it gives, so an agent that leaves a field out no longer clears it. `database.sql.set(table, result.updates)` writes it.
  - A page a route sends with `Content-Disposition: attachment` is HTML for an agent too, and its tool result is the file, an embedded resource, where before it was read as Markdown. Use it for a page an agent passes on, such as one to print.

## 7.0.0-next.18

### Minor Changes

- d47e587: An agent's tool call that writes and redirects to a page is answered with one line, such as `Done. Redirected to /recipes`, where before it got the whole page it redirected to. A read still follows its redirect. An agent that needs the page reads it, so put what it needs after a write, such as a new record's ID, in the address.

## 7.0.0-next.17

### Patch Changes

- 73ab2d5: - A date, date and time, month, week, time, or color field checks its value's format, and that a date is a real day. Before, any text passed, so an agent's `11/12/2026` reached the handler and failed there. It now gets an issue such as "Enter a date as YYYY-MM-DD".
  - A sign-in link lasts five minutes, and `auth.link` no longer takes `minutes`.

## 7.0.0-next.16

### Minor Changes

- 9d8f561: - A passkey has what tells it apart in a list: `created`, the `origin` it was made at, and a `name`, which the `Add` form takes as an optional field.
  - `auth.link(user, { origin, minutes })` makes a link that signs a user in once, for an origin where they have no passkey or after losing their device. It opens the authentication `page`, where `<Link />` from `auth.forms(c)` is the button that signs them in. Only the link's hash is stored, in the new `auth_links` table.
  - `auth:1` changed for these, since v7 is not released: `auth_credentials` has three more columns and `auth_links` is new. A database migrated with an earlier prerelease needs the same changes made by hand, and the migration's checksum updated.

## 7.0.0-next.15

### Minor Changes

- 3d16902: `auth.forms(c)` has an `Add` form that adds another passkey to the account signed in, such as for a second device or one that replaces a lost device. It asks for a passkey for the same account, skips an authenticator that already holds one of the account's, and returns to the page it is on. The docs show how to remove a passkey and how to sign a user in once at a new origin so they can add one there.

## 7.0.0-next.14

### Patch Changes

- a1503de: - A persisted `lines()` keeps each line of up to 512 characters, where before the whole text had that limit. The same goes for each value of a checkbox group or a select with `multiple()`.
  - Attributes passed to a radio or checkbox group, such as `class` and `id`, are its fieldset's, as a list's are. Before, every box had them. Each box still has what `control()` set, and `required`.
  - A radio or checkbox group's description follows its legend, before its options, as a list's does.

## 7.0.0-next.13

### Minor Changes

- 50bd4db: - `Field.hint(text)` is what people read under a control in place of the field's description, for a description written to be complete for an agent. Agents still read the description, and an empty hint shows people nothing. A list's table lists each column's hint.
  - A label in `options` given as a form renders may be an element, such as an image. An agent reading the page reads an image in a label by its `alt`.

## 7.0.0-next.12

### Patch Changes

- 55bf74e: A list's table is in a `<div>` of its own, so a wide table can scroll sideways alone, with `overflow-x: auto` on it, and the text around it keeps the fieldset's width.

## 7.0.0-next.11

### Patch Changes

- ac0b834: - A list's description follows its legend, before the rows it explains.
  - In a list's table, a column's heading holds only its label, which names each cell, and the fields' descriptions are listed once under the table, where a long one has room.
  - Attributes passed to a list, such as `class` and `id`, are its fieldset's. Before, each row's control had them and the fieldset had none.
  - An issue shown under a list says the field by its label, such as "Row 2, Ingredient: Required field".

## 7.0.0-next.10

### Minor Changes

- 5e45c54: - `Field.select()`, `Field.radio()`, and `Field.checkboxes()` take an object of each value and its label, such as `Field.select({ dinner: "Dinner", crockpot: "Slow cooker" })`. People see the label, the value is what is sent, and the tool's description tells agents each value's label. `options` given as a form renders takes the same, such as `{ [recipe.id]: recipe.title }`, which a list passes to each row.
  - `placeholder` on a select is the text of its empty first choice, such as `control({ placeholder: "Any meal" })`. A select that must be chosen starts with that choice too when it has one.
  - A list of several fields renders as a table: a column for each field, named and described once in its heading, and a row for each item with each cell's control and issue. A list of one field is unchanged.

## 7.0.0-next.9

### Patch Changes

- f5b3830: - A table that lays out a list's rows is left out of the page an agent reads through MCP, since the tool's form already lists the items as the array it takes. In a table that is kept, a checkbox says when it is checked and a select shows the option chosen.
  - A row's control from `component` is no longer read with a description it may not render. The default layout, which renders each cell's description, still is.
  - An issue of a row that is not shown again, in a list that is not persisted or has too many rows to keep, is shown under the list and says where it was, such as "Row 2, name: Required field".
  - `min()` and `max()` say "At least 2" and "At most 7", and "At most 80 characters" for text, instead of "Expected maximum 7".

## 7.0.0-next.8

### Minor Changes

- b70f101: - `min()` and `max()` count an array's items: `Schema.array(schema).max(5)`, `Field.textarea().lines().max(10)`, `Field.checkboxes(tags).max(3)`, and `Field.list(item).min(2)`. They are `minItems` and `maxItems` in its JSON Schema. Before `lines()`, they still check each line's text.
  - `Field.list(item).control({ rows })` sets how many rows the list shows wherever it renders, and `rows` on one form overrides it, as with any field's attributes. A list never shows more rows than its `max()`, so a full list has no empty row.

## 7.0.0-next.7

### Minor Changes

- 63bc0c6: `Field.lines()` is now `Field.textarea().lines()`: a textarea is text, and `lines()` takes it as a list of its lines. Each line is checked as the textarea checks its text, so `Field.textarea().max(80).lines()` limits each line, and its label, description, and control attributes are kept.

## 7.0.0-next.6

### Minor Changes

- 8ae55b4: `Field.list()` and `Field.lines()` are lists a route gets as an array, from people and agents alike, so one route serves both.

  - `Field.lines()` is a list of text, such as steps or tags. People write one on each line of a textarea and agents send an array of strings.
  - `Field.list(item)` is a list of items in order, where an item may repeat. Each item is one field, such as `Field.list(Field.select(Schema.string().uuid()))`, or several by name, such as `Field.list({ amount: Field.number(), name: Field.text() })`. It renders a row for each item and an empty one, and agents send an array. `rows` sets how many rows to show, and `component` gives each row's components for a custom layout.
  - An agent reading an edit form's page through MCP sees a list's current items as the array its tool takes.

### Patch Changes

- 8ae55b4: - A select that may be left empty, such as `Field.select(options).optional()`, starts with an empty choice. Before, the browser chose its first option, so it could not be left empty.
  - Text sent to a number field, such as an agent's `"Keep"`, is answered with "Enter a number" instead of "Required field". A number field left empty is still a required field.
  - A date, time, month, week, or color field without a description of its own ends its format as a sentence, such as `Date as YYYY-MM-DD.`

## 7.0.0-next.5

### Minor Changes

- 6cdc44e: `Field.taken(message)` is what to say when a user already has a public value no two users share, such as a username. Registration checks a users table's `taken()` fields before the passkey prompt and shows the message on the field. Other conflicts, such as an email's, stay generic.

### Patch Changes

- 8f8e748: - A registration field that fails its schema shows its own message, such as a `refine()`'s, in place of "Check this field." The registration options endpoint answers 422 with `{ fields: { name: message } }`.
  - The agents docs give both codes for a missing resource: -32602, and -32002 for clients of the 2025 versions.

## 7.0.0-next.4

### Patch Changes

- 554b09d: A field's description joined with more, such as a date's format, always ends as a sentence, whether or not the description has its own period.

## 7.0.0-next.3

### Patch Changes

- fb72889: - Choices given as a page renders, from a field made with a schema such as `Field.checkboxes(Schema.string().uuid())`, are listed under the form's tool when an agent reads the page through MCP, since the tool's input schema can't hold them.
  - A field's description keeps its last period in the tool's input schema. When it is joined with more, such as a date's format or a file's guidance, the whole description ends as a sentence.
  - The package includes `CHANGELOG.md`.

## 7.0.0-next.2

### Minor Changes

- 2aef12e: - `Field.checkboxes()`, `Field.radio()`, and `Field.select()` take a schema that checks each value, such as `Schema.string().uuid()`, as well as a list of options. The options are given as the page renders, as `options` on the field's `Field` or `component`, for choices such as a record's own photos.
  - `auth.forms(c)` reads `_return` from the login page's URL, so `/login?_return=/recipes/1` brings the user back there after they register or log in. Only a path of the app's own origin is followed.
  - `Markdown.raw(markdown, html)` renders the HTML on pages and the Markdown source for agents reading the page as Markdown.

### Patch Changes

- 9970bef: A file field's `describe()` text reaches agents in its tool's input schema, before how to send the file, where the file guidance replaced it. A tool call over the app's `multipart.memory` says the limit, in the message and as `data.limit`, so an agent knows how far to shrink a file.

## 7.0.0-next.1

### Patch Changes

- A tool's `.json(schema)` field takes the value its schema describes, such as an array of objects, and the route receives it as one JSON value. Its input schema asked for a string of JSON, which agents had to escape.

## 7.0.0-next.0

### Major Changes

- fc30a95: Routes are defined with a chain. `Route.get(pattern)`, `Route.post(pattern)` and `new Route(method, pattern)` take no middleware; add it with `route.use(...middleware)`, and form fields with `route.fields(shape)`:

  ```ts
  // before
  const create = Route.post("/posts", { title }, handler);

  // after
  const create = Route.post("/posts").fields({ title }).use(handler);
  ```

  - **Chain:** each step returns the route. `route.params(schemas)` checks and converts pattern parameters before the middleware runs, types `c.params` with the converted values, and responds 404 when one fails. `route.describe(text)` describes the route for AI agents; undescribed routes are never served to them. `Route.post(pattern)` requires a pattern, and the generated hash patterns are removed.
  - **Middleware on its own:** a `Middleware` written outside a route fits any route, including one with fields or converted parameters, where it was a type error on a route with fields. Its `c.params` values are `unknown`, and `c.data()` is the route's parsed fields or `null`.
  - **Mounting:** `route.middleware` is a read-only copy; add middleware with `use`. Once `app.use()` mounts a route, it is final, and configuring it throws.
  - **URLs:** `route.pathname()` is removed: `route.url({ params })` builds the path, typed exactly when it has no `search` or `hash`. It fills parameters and wildcards anywhere in a segment, such as `/file-:id` and `/files-*`, and takes a parameter as a string, a number, or a bigint, as a `params` schema may have converted it, as do `Anchor`, `Form`, and `Button`. It throws for a parameter that would leave its segment, be empty, `.`, or `..`, and when a value would make the path start with `//`, which browsers read as another host.
  - **Encoding:** `url()` and the route components encode parameter values, so a value such as `a/b?c` stays in its own segment, and a wildcard keeps its slashes. Matched parameters are decoded for handlers and `params` schemas: `/api/a%20b` gives `"a b"`. A wildcard keeps an encoded `/` or `\`, so a request cannot add segments to its path, and a malformed escape is left as sent. Apps that decode parameters themselves should stop.
  - **Wildcards:** a wildcard param never starts with `/`: `/files//etc/passwd` gives `"etc/passwd"`, so joining it to a folder cannot leave the folder.
  - **Trailing slash:** a request no route matches is redirected only when the other spelling of its path matches a route. A matched route always answers, so its handler no longer runs and is then replaced by a redirect.
  - **Request data:** `c.data()` reads a route's fields from the request body for every method except GET and HEAD, which read the URL. PUT, PATCH, and DELETE routes with fields read the URL before.
  - **Responses:** a returned `Response` keeps each of its `Set-Cookie` headers, added to cookies already set. Content returned with a `Content-Type` such as `Text/HTML` or `text/html ; charset=utf-8` is escaped as markup, since media types ignore case and spaces. Parameter names in `Content-Type` and `Content-Disposition`, such as `Boundary`, match in any case.
  - **Runtimes:** ovr uses native Base64 and WebAuthn JSON APIs, such as `Uint8Array.toBase64` for form state, and supports only the latest Node.js LTS release and current browsers. The runtime support policy is documented, without a package `engines` restriction.
  - **CSRF:** the app allows requests with neither `Sec-Fetch-Site` nor `Origin` and without cookies. Browsers always send at least one of the headers, so non-browser clients, such as an agent submitting a form, can post.

- fc30a95: Forms are a route's fields, set up by chaining, like a field's rules and like a route:

  ```ts
  Field.url()
  	.label("URL")
  	.describe("An http or https address")
  	.control({ placeholder: "https://" })
  	.max(300);
  ```

  - **Fields from a shape:** `route.fields(shape)` is the one way to give a route fields, and `Form` is internal. A route renders them with `Field`, `Fields`, and `component`, and no longer has the form's `parse`, `shape`, `names`, `parts`, `extend`, `pick`, and `omit`. To share fields, reuse the shape object, typed `Field.Shape`. Parsed fields are typed `Field.Parse.Data<typeof shape>`, and a form's kept values `Field.Value` and `Field.State`. `Form.from()` and `Route.Schema` are removed, and a field's own `render()` and `component()` are no longer part of the API.
  - **Label, description, and attributes:** `label()` names the field, and the `label` property is removed. `describe()` says how to fill it in: people see it in a paragraph under the control, which the control names in `aria-describedby`, and `component()` has a `Description` part to place it in a custom layout. `control()` gives the control its attributes. The object each field took is removed: `Field.text({ placeholder: "Name" })` becomes `Field.text().control({ placeholder: "Name" })`, and `Field.select(options, attributes)` becomes `Field.select(options).control(attributes)`. Each of the old forms is a type error. A table's field carries all three into every form and tool that uses it.
  - **Choices:** a field's choices are its `options`, as the `<option>` elements they render, so `values` means only a record's values: `field.options`, and `options` on a select's, a radio group's, or a checkbox group's components.
  - **Many values:** `multiple()` takes more than one value, chained like a field's other rules: `Field.file().multiple()` and `Field.select(options).multiple()` replace `Field.files()` and `Field.multiselect(options)`. `Field.checkboxes()` and `Field.radio()` stay, since each is a group of controls.
  - **Editing a record:** route forms and fields accept `values`, under any values restored from an invalid submission. Valid `c.data()` results add `invalid(messages)` to put issues found after parsing, such as a database constraint, on fields. Cleared persisted fields stay empty in invalid form state, so they stay cleared over initial values.
  - **Submit button:** a route's `Form` renders its fields, if any, and a submit button labelled with `submit`, so one without fields, such as a delete, is no longer empty; children replace both.
  - **Filling from the URL:** only a GET route's form fills its fields from search params of the same name. Other forms restore just the values they persisted in `_form`, so a link such as `/account/edit?role=admin` can no longer fill in a form, its hidden and password fields included, over the `values` passed to it.
  - **Required:** generated controls are `required` when leaving them empty fails validation, except checkboxes, so browsers, screen readers, and agents reading Markdown know before submitting. Pass `required={false}` to leave it out.
  - **Messages:** radio, select, and checkbox fields say "Select an option" when nothing or an option that is not offered is sent, instead of "Required field". Field names such as `constructor` are unexpected fields, not inherited properties.
  - **Numbers:** `Field.number()` and `Field.range()` reject integers beyond `Number.MAX_SAFE_INTEGER` instead of rounding them.

- fc30a95: Schemas describe themselves as JSON Schema, and parse about twice as fast.

  - **JSON Schema:** `schema.toJsonSchema()` and Standard JSON Schema support through `~standard.jsonSchema`, targeting draft 2020-12 or draft-07. A field's label is its `title`, and a `Field.checkbox()` is optional in input schemas, with a default of `false`, as an unchecked box is left out of a form.
  - **Descriptions:** `describe()` is a method of every schema: `Schema.string().uuid().describe("The bookmark's ID")` is that value's `description` in its JSON Schema, so a route's `params` describe a tool's arguments to agents. A field inherits it, and also shows the text under its control. `schema.description` reads it back, through what wraps it, such as `optional()`.
  - **New schemas:** `Schema.date()` and `.uuid()`. Schemas keep the definition they were built from in `schema.def`.
  - **Issue types:** declaration files name `Schema.Issue` and `Schema.AggregateIssue`, where they copied their members.
  - **Construction:** `new Schema(def)` and `schema.derive()` are protected, so a schema is made with `Schema`'s static methods.
  - **Strings:** `min` and `max` count Unicode characters instead of UTF-16 code units, matching JSON Schema and Postgres, so an emoji counts as one character.
  - **Speed:** nested schemas share one issue path, copied only into issues, and build one `Schema.AggregateIssue`.
  - **Fixes:** a `__proto__` key is kept as data, in an object's shape, passed through by `loose()`, or named by `pick` or `omit`, instead of changing the parsed object's prototype, and is an own property in JSON Schema. Unions and arrays with very many issues no longer overflow the stack. The published types compile without Node's types.

  The unused `Schema.Parse.Constructor` type is removed.

- fc30a95: Elements render to markup with `Markup` and to Markdown with `Markdown`, several times faster.

  - **`Render` is `Markup`:** it renders HTML and other markup such as XML. `Render.html` is `Markup.raw`, `Render.Options` is `Markup.Options`, and `Render.Chunk` is `Markup.Chunk`. The `safe` option is `raw`, like `Markup.raw`. `Markup.string(element)` is static, like `Markup.stream`, and declaration files name `Markup.Chunk`.
  - **Strings:** `Markup` yields strings of markup, as `Markdown` yields strings of Markdown, instead of chunks to call `toString()` on.
  - **JSX:** `JSX` is exported as a type only. The JSX runtime is `ovr/jsx-runtime`, which TypeScript and bundlers load from `jsxImportSource`. A class is a type error as a JSX tag, where it compiled and failed when rendered. SVG `<linearGradient>` and `<radialGradient>` accept their `<stop>` children.
  - **Markdown:** `Markdown` renders any element to Markdown, as an async iterable, `Markdown.stream`, or `Markdown.string`, written from the rendered elements as they stream, without parsing HTML. Requests that prefer `Accept: text/markdown` receive pages as Markdown, and `c.md(source)` responds with a page's own Markdown, such as a post's source, when it is asked for. HTML responses include `Vary: Accept`. Only the page's `<main>` is written when there is one, found inside any wrapper, and HTML from `Markup.raw` is written as it is.
  - **Markdown forms:** forms are written with their fields, values, and errors, and say how to encode their body, such as `POST https://example.com/todos` as `multipart/form-data`. A form in a table's cell is kept: one that is only a button, such as a delete in each row, is written in the cell, and one with fields after the table. A form around a table keeps the table and its links, with each control named in its cell. A button with a `formaction` says where it submits, and a `<pre>`, a link, and raw markup in a form are kept as they are.
  - **Markdown structure:** an inline element that holds blocks, such as a custom element around a card, is read as a container, so its headings, lists, code, and forms are kept. A code block in a `<dd>` or `<figcaption>` keeps its lines. Raw markup is its own block only when it starts with a block element, so `Markup.raw("&euro;")` stays in its sentence. A list keeps items inside a wrapper element and a list placed directly in a list, and paragraphs in one item stay apart.
  - **Markdown escapes:** text loose in a form, a backtick in a form's action, a run of `~`, a `>` or a line of `=` at the start of a line, and a character reference such as `&amp;` are escaped. An ordered list marker in text is escaped after its number (`1\.`), where the escape works.
  - **Speed:** a page renders to HTML about 9 times faster and to Markdown about 5 times faster: the renderer walks the tree with its own stack and only awaits what has to be awaited. A request for a small page through `App.fetch` goes from about 4,700 to 37,000 a second. A streamed response sends what is ready together, up to 2 KB for each read, where each element was a chunk of its own. The bytes and their order are the same, and nothing is held back for something that is still loading.
  - **Fixes:** a chunk rendered while an earlier sibling is still rendering is no longer changed, so a `Markup.raw()` value used in more than one place renders the same each time. `Markup.raw("")` in a streamed page is skipped, where it ended the stream with an error. A long table read as Markdown holds less than half of the memory it did until the table ends.

- fc30a95: The multipart parser is named `multipart` wherever it appears, so "form" means a route's fields and the `<form>` they render: `c.form()` is `c.multipart()`, and `new App({ form })` is `new App({ multipart })`.

  - **Errors:** the errors are `Multipart.Limit`, `Multipart.Malformed`, and `Multipart.Unsupported`, so a route that catches them can tell them apart from its own errors. They and `Multipart.Part` are types too, which declaration files name, so an app that exports a function returning a part or checking an error builds its declarations. A body the client got wrong is answered instead of thrown out of `app.fetch` when the route does not catch it: 413 for a body over a limit, 415 for a content type other than multipart form data, and 400 for malformed form data. Global middleware that catches errors sees the answer and not the error, so an error page is not shown for a client's mistake, and the answer keeps the headers middleware set, such as for CORS.
  - **Not a `Request`:** `Multipart` no longer extends `Request`, since it reads the request's body and every body method it inherited threw. It is the async iterable of a request's parts, with `data()`; read the request's headers and URL from the request. Each `Multipart.Part` is still a `Request`, whose body is the part's.
  - **Other servers:** form submissions work on servers that pass their own request object, such as srvx. The parser copied the request with the platform's constructor, which only accepts its own requests, so `c.data()` threw on every POST there.
  - **Parsing:** the parser skips the rest of a part its reader stopped reading, so a file's bytes are never parsed as further fields. A part that ends without its boundary, a body without the closing delimiter, and one without an opening boundary are malformed; a form without fields, only the closing delimiter, still parses. Only a delimiter starting the body or a line opens the first part, a line in a part that starts with the boundary rejects the body, as RFC 2046 does not allow it, and nothing after the closing delimiter is parsed. Spaces and tabs after a delimiter are ignored, as RFC 2046 requires of receivers.
  - **Boundaries:** boundaries must be 1 to 70 RFC 2046 characters; a boundary of 252 or more characters made parsing loop forever. Boundary searches are linear whatever boundary the client chooses.
  - **Headers:** quoted header parameters can contain `;` and escaped quotes, and decode only `%22`, `%0D`, and `%0A`, the escapes browsers write in filenames, so a file named `100%41.txt` keeps its name. Field names and filenames keep the UTF-8 browsers send, such as `レポート.pdf`, and a part header that is not UTF-8 is malformed.
  - **Memory:** a request or response body read whole is no longer held twice as it is joined.

- fc30a95: Mistakes in your own code are type errors instead of runtime checks, so they are found while you write the code and cost nothing at runtime:

  - `new Auth()` needs `Auth.tables` and its users table in its database, a users table with an `id` and without the `credential`, `ceremony`, or `bootstrap` fields passkey forms send.
  - `new Limiter()` needs `Limiter.table` in its database.
  - `c.redirect(route)` needs a route without parameters; use `route.url({ params })`.
  - `new Table()` needs a name, and `default` lists its own columns. An empty table, column, or schema name, or one with a NUL character, is a type error too, as is a column that may be left out, with `optional()` or `nullish()`; use `nullable()` or the `default` option.
  - A route pattern written out must start with `/`, and cannot hold a query, a fragment, or whitespace, and an MCP endpoint `path` must be a fixed path of the app's own.
  - `params()` or `fields()` called after `use()`. `use()` returns the route with neither, since its middleware is typed by them.
  - An Auth `page`, `redirect`, or `consent` path that is not a local path of the app's own, such as `https://example.com`, `/login?next=1`, or `/login/`, and a `page` that is one of Auth's endpoints. A path that is not written out, such as one read from the environment, is taken as it is.
  - A route pattern cannot run a parameter into the wildcard, as in `/:id*`, since nothing tells where one ends and the other starts; use `/:id/*`.
  - `route.describe()` needs text that is not blank, whatever whitespace it holds, and a pattern without both a `:wildcard` parameter and a `*` wildcard, which would both be the tool's `wildcard` argument.

  Checks stay at runtime where a type cannot see the value: options often read from the environment, such as Auth's origin and secret; values from requests, files, or the database; what else is mounted; and mistakes that would open a hole for an attacker, such as calling `sql` with a string instead of a template.

  Numbers in options are not checked, such as a `Limiter`'s `limit` and `interval` or Auth's session times, so a value read from the environment needs to be a number that makes sense.

### Minor Changes

- fc30a95: Apps are usable by AI agents, through MCP, WebMCP, and pages read as Markdown.

  - **MCP:** `app.use(new Mcp({ instructions }))` serves a Model Context Protocol endpoint at `/mcp`, implementing the 2026-07-28 Streamable HTTP transport, and the earlier 2025-11-25 and 2025-06-18 versions clients such as ChatGPT's start with `initialize`, all without sessions. It is tested with the official MCP conformance suite. Requests from another `Origin` are rejected, as is a browser request that reaches the endpoint from the same machine for a host that is not local, when the server passes the client's `ip` to `app.fetch`. Request IDs are strings or integers, and `Mcp-Method` and `Mcp-Name` headers must match the request. A request missing `protocolVersion` or `clientCapabilities` in `_meta` is an invalid params error (-32602) with status 400, a version header that differs from the body is a header mismatch, and `ping` and `initialize`, which 2026-07-28 removed, are not found on that version.
  - **Tools and resources:** only described routes are served, so adding a route or page never lets agents call or read it. A route becomes a tool, with an input schema from its parameters and fields, and described GET routes are Markdown resources. `route.tool` is the name, description, and hints agents call it with. A tool call runs the route's handlers as a request: arguments become form data or search parameters, and parameters fill the path anywhere in a segment.
  - **Input schemas:** a form's tool takes no other arguments, and one it does not have is an issue naming it. A number field lists with its type and rules, such as `integer` with a `minimum`, and as required when it is. A date, time, month, week, or color field describes the format its picker sends, such as `YYYY-MM-DD`. A file field's argument is the file's `name`, an optional media `type`, and its contents as `text`, or as `base64` when it is not text, and the route receives it as a `File` like one a browser uploads. A request to the endpoint is limited by the app's `multipart.memory`, 4 MB by default.
  - **Results:** form issues, and parameters a route's `params` schema rejects, are returned to the agent as issues. Redirects to described pages are followed; a redirect to another page of the app returns only that it redirected, keeping its address private, and one to another site returns its URL. A write that redirects is done: when the page it redirects to cannot be read, such as on a rate limit, the result says so without being an error, so an agent does not repeat the write. A refused request's `Retry-After` is included. A route that answers with a file returns an image or audio as its own content, and any other type, such as a PDF, as an embedded resource, or a `blob` from `resources/read`. A route that answers with an event stream returns the stream's address as a resource link, for the agent to open and close itself.
  - **Errors:** an answer with a status of 500 or more is a JSON-RPC internal error (-32603), and an error nothing in the app catches still leaves `app.fetch`, as from any route. A resource read the app refuses, such as with a 403, is an error about the request (-32602) with its status, and a missing resource is an invalid params error that names its URI.
  - **Pages for agents:** a page an agent reads through MCP gives each form as the call to its tool, with the arguments the form's address holds and the form's current values, including hidden ones, and messages: ``Delete ovr: tool `post_bookmarks_id_delete`, `id`: `0b8f5d0a` ``. A single checkbox's value is `true` or `false`. A form that submits to a route that is not described is left out, since the agent has no tool to submit it with. Pages read as Markdown over HTTP give the form's address instead. `resources/read` results carry `ttlMs` and `cacheScope`, private when agents sign in.
  - **Language:** an MCP client's language preference reaches the route a tool or resource runs as `Accept-Language`, from the request's `_meta` or its header, and the route's `Content-Language` is reported in the result's `_meta` and the response header.
  - **Outside middleware:** the endpoint runs outside the app's global middleware, and the request it makes to a route for each tool call or resource read passes through global middleware once, as the agent's user, so a `Limiter` passed to `app.use` counts each call once. The endpoints an agent signs in through run outside global middleware too: both metadata documents, `/oauth/authorize`, and `/oauth/token`, each still refusing a request for another host. The protected resource metadata names the endpoint at Auth's configured origin, where it named whatever host the request used.
  - **WebMCP:** a route's `Form` adds the declarative WebMCP attributes, `toolname`, `tooldescription`, and, for GET forms only, `toolautosubmit`, so agents in the browser call it as the same tool and the user submits forms that change data. Forms of routes with parameters and of undescribed routes are not annotated.
  - **Agent sign in:** with `new Mcp({ auth })` and a consent page, `/connect` by default, agents sign in through OAuth 2.1 with PKCE: the user approves the agent with their passkey, asked for again on Allow, where the browser offers only that user's passkeys, so a script driving a signed-in browser cannot approve it, and the agent's tool calls act as that user through `c.session()`. Authorization errors are answered with a 400 page, never redirected to the agent, and browser preflights for the OAuth endpoints are answered. With `auth`, a page's resource name is `page://host/path`, since the specification keeps `https` names for what an agent can fetch itself; `resources/read` takes either form.
  - **Agent identity:** agents identify themselves with client ID metadata documents, written exactly as their URL and fetched only from public addresses, which requires Node.js or Bun. A document that declares token endpoint authentication other than `none`, or grant or response types other than `authorization_code` and `code`, is not accepted, and a token request that authenticates its client is refused with `invalid_client`. Downloads are limited per IP, per document host, and at once, two per IP, with IPv6 counted per /64; requests for the same agent share one download, found agents are kept for 5 minutes, and a client ID without a valid document is remembered for a minute. When a download is refused, or fails in a way that may pass, an agent found in the last hour is served from its last document.
  - **Tokens:** Auth stores hashed tokens, bound to the exact MCP endpoint, in a table Auth's migration creates. A connection ends 30 days after approval, however often its tokens are refreshed. A used code or refresh token is kept until its tokens expire, so using it again revokes them. The code exchange needs `redirect_uri` when the authorization request named it. `auth.consent(c)` returns the request, whose `client` has the agent's `id`, its metadata document URL, and `name`, and `auth.disconnect(c, client)` revokes an agent's tokens, including ones a refresh is issuing at the same time.
  - **Memory:** a tool call builds only the tool it calls, about 0.1 MB and 0.1 ms for an app with 1,000 tools. A file sent to a tool is held once inside the route, and the request's bytes are let go before its JSON is parsed.

- fc30a95: Passkey authentication and rate limiting, stored in the application's Postgres database.

  - **Auth:** mounted with `app.use(auth)`, with registration, login, logout, revocable sessions read with `c.session()` that renew while used, up to their `lifetime`, and customizable forms whose message parts are `Register.Issue` and `Login.Issue`, as a field's is its `Issue`. Accounts are created in the application's users table, and Auth's own tables come from `Auth.tables`, whose versioned migrations `database.migrate` applies before the application's. `/login` is the default combined login and account creation page.
  - **Ceremonies:** registration fields are bound to stored challenges, and outstanding ceremonies are limited per browser. Browsers without WebAuthn's JSON helpers are told passkeys are unavailable before any challenge is requested. Signing secrets rotate, and a signature is accepted only in the spelling it was issued in.
  - **Limits:** sign-in is limited per client with fixed limits. `Limiter` rate limits your own routes, each limiter named by its first argument, with buckets stored under a hash of their name, policy, scope, and identity. `Limiter.Context` includes `session`, so a `key` can count each signed-in user. An unavailable limiter throws to the app instead of admitting the request.
  - **Client IP:** `App.fetch` takes the trusted client IP from the server.

- fc30a95: Add `Table` and `Database` for Postgres:

  - **Tables** are defined with schemas or form fields. Dates inside JSON columns are stored as ISO strings and read back as dates, in union branches too.
  - **Queries:** `database.sql` queries with bound parameters and validated rows. `Database.unique(error, constraint)` recognizes unique violations, for example to show them as form errors.
  - **Transactions:** pass `database.sql` a callback. Queries the callback did not wait for finish before the commit, so one that fails rolls the transaction back.
  - **Migrations:** SQL migrations with checksums and locking, each committed with its history record in one transaction, so `BEGIN`, `COMMIT`, and `ROLLBACK` are not allowed in them. The migrations of library tables such as `Auth.tables` are applied first, in the order each library lists them.
  - **Checks:** `database.check()` is a basic compatibility check of the live database's columns, and of the foreign keys library tables need, such as Auth's to the users table.

  Applications supply a pg-compatible pool.

## 6.2.5

### Patch Changes

- 002cac3: Improve rendering and multipart parsing performance:

  - Forward already-rendered HTML chunks directly from generators, avoiding redundant Render instances and async iterator delegation. A benchmark rendering 500 sibling JSX elements took about **19% less time** (1.34 → 1.08 ms).
  - Compact the multipart buffer only when more space is needed, avoiding repeated copies of unread bytes after each delimiter. Parsing 1,000 × 1 KiB fields received in 1 MiB chunks took about **54% less time** (26.8 → 12.4 ms), or **2.15× throughput**.
  - Scan incoming file bytes directly, copying output into independent storage or a BYOB destination and preserving unread bytes before yielding control. This retains Request parts and byte-stream behavior. Consuming a 10 MiB file with a reusable 64 KiB BYOB destination took about **39% less time** than the compaction-only version (3.30 → 2.02 ms), averaged across forward and reverse parser orders. Default-reader timings varied between runs; the field workload was roughly unchanged.

  These are local Node 24.19.0 benchmark results; gains depend on the workload.

## 6.2.4

### Patch Changes

- 15bd7fe: Improve parallel rendering performance by scheduling generator reads through a settled-result queue instead of repeatedly racing every active child. Compiled Vitest benchmarks on Node 26 render 10 sibling elements 1.6x faster, 100 sibling elements 3.8x faster, and 500 sibling elements 13x faster.

  Removing redundant promise wrapping and completed-generator cleanup improves the settled-result queue by another 1.1x with 10 or 100 siblings and 1.13x with 500 siblings. Returning fragment children directly makes a 100-fragment render 1.28x faster, while a mixed 500-component render improves 1.06x.

- 15bd7fe: Improve server request routing by passing an incoming `Request` directly when no `RequestInit` overrides are supplied instead of cloning it. Compiled Vitest benchmarks on Node 26 measure 1.5x higher throughput (about 34% lower latency) across a 12-request routing workload.
- 15bd7fe: Improve route matching performance by traversing the trie with pathname offsets instead of allocating a new substring for each node. Compiled Vitest benchmarks on Node 26 measure direct trie matching approximately 7–8% faster.
- a18009e: Improve TypeScript 7 compatibility by accurately typing optional values forwarded internally with `exactOptionalPropertyTypes`. Optional properties remain omittable and now also accept an explicitly forwarded `undefined` where supported.

## 6.2.3

### Patch Changes

- 44224ef: Fix `Schema.optional()`, `Schema.nullable()`, and `Schema.nullish()` types for newer TypeScript inference.

  Fix JSX declaration emit for newer TypeScript versions so `ovr` builds without private field export errors.

- dd961e7: Fix `Render.stream()` generator cleanup and related TypeScript issues in `render`, `jsx`, and test files.

## 6.2.2

### Patch Changes

- a8c0f85: fix(schema): Fields that resolve to `undefined` are omitted from parsed object output instead of being returned as `key: undefined`. This makes `Schema.Infer` and `Form.Parse.Data` infer optional properties for optional fields.

## 6.2.1

### Patch Changes

- 8a5c7cd: fix(form): make `result.search` URLSearchParams-compatible

  The undocumented `result.search` value returned from invalid form parses is now exposed as a single-entry search params init (`[["_form", value]]`). This lets it work directly with `new URLSearchParams(...)`, route `url({ search })` helpers, and similar URL APIs without reshaping the value first.

- 6e5febf: fix(schema): avoid TS7056 on exported object schemas using mode helpers

  `Schema.object(...).strict()` and `Schema.object(...).loose()` now return the public object schema alias instead of exposing the concrete internal object schema type. This avoids declaration emit failures like TS7056 when exporting larger object schemas. The same return-type cleanup also applies to `pick()` and `omit()`.

## 6.2.0

### Minor Changes

- 9a1256d: feat: Redirect directly to a `Route` instead of having to call `Route.pathname()`

  ```tsx
  import { Route } from "ovr";

  const form = Route.get("/signup", () => {
  	// ...
  });

  const redirect = Route.post((c) =>
  	c.redirect(
  		form, // redirect to the route directly
  		303,
  	),
  );
  ```

- 9a1256d: feat(schema): add `Schema`, `Field`, and `Form` helpers for typed parsing and form rendering

  This adds a built-in schema layer for validating values, parsing search params and multipart form data with `c.data()`, and rendering forms with reusable field helpers.

  Highlights:
  - `Schema` for parsing, refinement, transformation, and object/array composition
  - `Field` and `Form` helpers for typed HTML controls and render-state handling
  - Support for persisted invalid form values and streamed multipart uploads

  Docs: https://ovrjs.com/07-schema

- 9a1256d: feat(multipart): `Multipart.Part` now has a `value` method to get the `FormDataEntryValue` from the part.

  ```ts
  for await (const part of new Multipart(req)) {
  	const formDataEntryValue = await part.value(); // string | File
  }
  ```

### Patch Changes

- 9a1256d: fix(router): throw on conflicting param names at the same path segment

  Adding sibling routes like `/:id` and `/:name` at the same segment now throws a conflict error instead of registering ambiguous parameter names.

- 9a1256d: fix(form): fail fast when `c.data()` is called after consuming `c.form()`

  `c.form()` no longer caches a multipart parser on the context. If the request body has already been consumed through `c.form()`, a later call to `c.data()` now throws immediately instead of reusing stale parser state.

- 9a1256d: fix(types): fix secure cookie type

## 6.1.0

### Minor Changes

- cf7d0ac: feat(jsx): Support XML rendering

  This adds support for rendering XML and returning XML from `Middleware`, [see SEO sitemap example here](https://ovrjs.com/demo/seo).
  - Declaration tag

  ovr will automatically add question marks into the XML declaration element.

  ```tsx
  <xml version="1.0" /> // <?xml version="1.0"?>
  ```

  - No XML void elements

  For example `<link>` tags are void elements in HTML (do not require a closing tag). ovr will now detect if the link has children to render it correctly.

  ```tsx
  <link href="style.css" /> // rendered as void element: <link href="style.css">
  <link>https://ovrjs.com</link> // rendered with closing tag and children: <link>https://ovrjs.com</link>
  ```

  - All markup types are now escaped be default

  In addition to HTML, if the `content-type` header is set to an `xml` type, the render contents will automatically be escaped.

### Patch Changes

- cf7d0ac: fix(types): `Context.json` no longer accepts `bigint` as an input since `bigint` cannot be passed into `JSON.stringify`.

## 6.0.1

### Patch Changes

- 60c2595: fix(multipart): Support other `multipart/*` types than just form data
- e2bb168: fix: Util type export issues

## 6.0.0

### Major Changes

- 3b6e581: remove!: Remove `Context.page`, `Context.head`, `Context.layouts`, and `Context.base`

  BREAKING CHANGES: ovr now expects the full page to be returned from each handler. This makes ovr more type safe and prevents bugs like forgetting to set the `head` elements on a page. Now wrap each page in a `Layout` component.

- 3b6e581: refactor(Render)!: Refactor `toGenerator`, `toStream`, and `toString` into a `Render` async iterable class.

  BREAKING CHANGES: Rendering functions are now all included within the `Render` class, `Chunk` methods are now also included here as well for everything to be accessible in one place.

  ```diff
  - import { toGenerator, toString, toStream, Chunk } from "ovr";
  + import { Render } from "ovr";

  - toGenerator(el);
  + new Render(el);

  - toStream(el);
  + Render.stream(el);

  - toString(el);
  + Render.string(el);

  - Chunk.safe(el);
  + Render.html(el);

  - Chunk.escape(el);
  + Render.escape(el);
  ```

- 3b6e581: refactor(context)!: Move `body`, `status`, and `headers` into a separate `res` object. Removes the `res` method.

  ```ts
  Route.get("/api/:id", (c) => {
  	c.res.body = "# Markdown"; // BodyInit | null | undefined
  	c.res.status = 200; // number | undefined
  	c.res.headers.set("content-type", "text/markdown; charset=utf-8"); // Headers
  });
  ```

- 3b6e581: refactor!: The same `Route` class is now used within the router and app. `Route` can now be used to create a route with any method.

  BREAKING CHANGES:
  - Makes router `Trie` class private
  - `Get` and `Post` helpers are now `Route.get` and `Route.post` respectively.
  - POST Route components (`<Form>`/`<Button>`) default to set `enctype=multipart/form-data`

  ```diff
  - import { Get, Post } from "ovr";
  + import { Route } from "ovr";

  - const page = new Get("/", () => {})
  + const page = Route.get("/", () => {})

  - const post = new Post(() => {})
  + const post = Route.post(() => {})

  + const route = new Route("DELETE", "/delete", () => {})
  ```

- 3b6e581: remove(memo)!: Removes `Memo` from the library.

  BREAKING CHANGE: See this [blog post](https://blog.robino.dev/posts/simple-memo) if you want to implement your own.

- 3b6e581: refactor(app)!: Merge `App.add` and `App.on/get/post` with `App.use`.

  `App.use` is now the single way to add middleware and routes to an app. Routes are now exclusively created using the `Route` class and then added to the app.

  ```ts
  import { App, type Middleware, Route } from "ovr";

  const app = new App();

  const mw: Middleware = (c, next) => {
  	console.log(c.req.method);
  	return next();
  };

  const route = Route.get("/", () => "hello world");

  app.use(mw, route);
  ```

  ```diff
  - app.get("/", () => {});
  + app.use(Route.get("/", () => {}));
  ```

### Minor Changes

- 3b6e581: feat: HEAD Request handling

  ovr now automatically handles [`HEAD`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Methods/HEAD) requests, each will be routed to the corresponding `GET` route. Middleware will execute but `Context.res.body` will cleaned up and set to `null` before building the final response.

- 3b6e581: feat(Multipart): Adds streaming `Multipart` form data parser to handle large file uploads.

  [See documentation here](https://ovrjs.com/06-multipart)

- a6f763d: feat(Cookie): Adds `Context.cookie` class to easily get cookies from the current request headers, and set them on the response.

  ```ts
  import { Route } from "ovr";

  const route = Route.get("/", (c) => {
  	c.cookie.get(name);
  	c.cookie.set(name, value, options);
  });
  ```

### Patch Changes

- 3b6e581: fix: refactor `Route.Params` into a helper type to extract the params.

  This fixes an issue where `Route.Params` was interpreted as a runtime property instead of a type.

  ```diff
  import { Route } from "ovr";

  const page = Route.get("/:name", (c) => c.params.name);

  - type PageParams = typeof page.Params;
  + type PageParams = Route.Params<typeof page>;
  ```

## 5.0.0

### Major Changes

- 41b2c84: feat(jsx)!: prefix `<html>` opening tag with `<!doctype html>`.

  BREAKING CHANGE: If you were manually sending the doctype tag before, you no longer need to.

- 41b2c84: refactor(context)!: Refactor properties on `Context`

  BREAKING CHANGES:

  ### `head` and `layouts`

  Expose `layouts` and `head` directly instead of through helper methods. This provides greater control over which layouts are used for each handler. For example, you can `unshift` the root layout to remove it now instead of just appending.

  ```diff
  - c.layout(Layout);
  + c.layouts.push(Layout);
  ```

  ```diff
  - c.head(Layout);
  + c.head.push(Layout);
  ```

  ### `memo`

  `Context.memo` is now the actual `Memo` instance instead of a wrapper for `memo.use`.

  ```diff
  - c.memo(fn);
  + c.memo.use(fn);
  ```

- 41b2c84: refactor(app)!: Refactor properties between `App` and `Context`.

  BREAKING CHANGES:

  ### base

  Remove `App.base` in favor of setting `Context.base` and default to `""` instead of preset html template.

  If the default HTML template was being used, you will now need to set it instead. The default was rarely used, in most cases you either set your own, or send partials. So this change saves you from having to set it to the empty string before sending partials making it easier for HTMX users for example.

  To keep the old template default, set it within middleware:

  ```tsx
  import { App } from "ovr";

  const app = new App();

  app.use((c, next) => {
  	c.base =
  		'<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body></body></html>';

  	return next();
  });
  ```

  ### trailingSlash

  Trailing slash preference is now set in the `App` config instead of a property.

  ```diff
  + new App({ trailingSlash: "always" })
  - app.trailingSlash = "always"
  ```

  ### notFound

  Custom `notFound` handler is now set exclusively within `Context`, not on the `App`.

  ```diff
  const app = new App();

  const notFound = (c) => {
  	// ...
  };

  - app.notFound = notFound;
  + app.use((c, next) => {
  +	c.notFound = notFound;
  +	return next();
  + });
  ```

  ### error

  `error` has been removed in favor of using user middleware instead.

  ```diff
  const app = new App();

  const errorHandler = (c, error) => {
  	// ...
  };

  - app.error = errorHandler;
  + app.use(async (c, next) => {
  + 	try {
  +		await next();
  +	} catch (error) {
  +		errorHandler(c, error);
  +	}
  + });
  ```

- 41b2c84: refactor(app)!: Move to web standard APIs.

  ovr now runs more reliably in non-Node runtimes. This change removes reliance on `node:` built-in APIs, specifically `async_hooks` created [various issues](https://github.com/issues/created?issue=oven-sh%7Cbun%7C24199) across platforms.

  BREAKING CHANGES:

  ### Generator type

  Synchronous generators are now distinguished from other iterables by checking if they have a `next` property, instead of `util.types.isGeneratorObject`.

  ### Async Local Storage removal
  - Without `AsyncLocalStorage`, the `search` option within `Helper.url` and the `search` component prop no longer can take `true` as a value. You must pass in `Context.url.search` manually.
  - `Context.get` has been removed. You can implement the feature if needed, see below.

  ```tsx
  import { AsyncLocalStorage } from "node:async_hooks";
  import { App, type Context } from "ovr";

  const app = new App();

  const storage = new AsyncLocalStorage<Context>();

  /**
   * Call within the scope of a handler to get the current context.
   *
   * @returns `Request` context
   */
  const getContext = () => {
  	const c = App.storage.getStore();

  	if (!c)
  		throw new ReferenceError(
  			"Context can only be obtained within a handler.",
  		);

  	return c;
  };

  app.get("/", (c) => {
  	return storage.run(c, async () => {
  		return <Component />;
  	});
  });

  const Component = () => {
  	const c = getContext();
  	return <div>{c.url.pathname}</div>;
  };
  ```

- 41b2c84: feat(app)! Built-in basic CSRF protection.

  `csrf` middleware is now built in to `App` instead of a separate middleware. Set `options.csrf` to `false` to disable. If you were using the middleware, you can remove.

  In addition, the protection now checks the [`Sec-Fetch-Site`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-Fetch-Site) header and falls back to checking the `Origin`.

### Minor Changes

- 41b2c84: feat(app): Align `App.fetch` signature to `window.fetch`.

  The `App.fetch` method now has the same call signature as the standard [`fetch`](https://developer.mozilla.org/en-US/docs/Web/API/Window/fetch).

  In addition to inputting a `Request` to `App.fetch`, you can now input a `string` or `URL`. A second `options` parameter is also available to provide options to apply to the request.

  ```ts
  app.fetch(new Request("http://example.com"));

  // now these also work:
  app.fetch("http://example.com");

  const url = new URL("http://example.com");
  app.fetch(url);
  ```

### Patch Changes

- 41b2c84: fix(context): `Context.redirect` sets Response body to `null`
- 41b2c84: fix(context): Default `notFound` middleware sets `cache-control` to `no-cache`.

## 4.6.0

### Minor Changes

- 6935fc4: feat: Adds `Render.safe` method as an alias for `new Chunk(html, true)`.

### Patch Changes

- 6935fc4: perf: Use a time based strategy to yield back to the event loop instead of iterations for more consistent streaming for sync iterators. Other refactors and minor perf optimizations.

## 4.5.1

### Patch Changes

- 3e9cca7: types: add `command` attribute to `button`, add `closedby` attribute to `dialog`

## 4.5.0

### Minor Changes

- 3d77e9c: feat: Adds the `true` option to the `search` option in `Helper.url` and component props to forward the current requests search params.

  ```tsx
  import { Get } from "ovr";

  const page = new Get("/", () => {
  	// `search={true}` forwards the search params to the `href` attribute
  	return <page.Anchor search>Home</page.Anchor>;
  });
  ```

## 4.4.0

### Minor Changes

- 68ed951: feat: Adds [`Helper.url`](http://ovr.robino.dev/04-helpers#relative-url) to create a _relative_ URL for a route.
- 68ed951: feat: Adds [`search` and `hash` props](http://localhost:5173/04-helpers#props) to `Helper` components to append search params or a hash to the `href` or `action` accordingly.

### Patch Changes

- 68ed951: types: Add JSDoc to helper component props
- 68ed951: types: Add `number` type in addition to `string` for a variety of common HTML attributes (no runtime changes).

  For example, you can now pass a `number` directly to the `<input>`'s `value` attribute without getting a type error.

  ```diff
  - <input value={String(1)} />
  + <input value={1} />
  ```

## 4.3.0

### Minor Changes

- 46da501: feat: Add `toStream` helper function to create a `ReadableStream` from a `JSX.Element`.

## 4.2.7

### Patch Changes

- 363b93c: fix: `crossorigin` attribute should be `boolean` instead of `true`

## 4.2.6

### Patch Changes

- 5796b5d: fix: allow `crossorigin` boolean attribute

## 4.2.5

### Patch Changes

- 87fab37: fix: Adds `ResponseFinalized` errors to any properties of `Context` that cannot be set after the `Response` has been finalized.

## 4.2.4

### Patch Changes

- 6ad1ed2: fix: Better error handling for `Context.head`.

  If `Context.head` is called after the response is already being read, an error will be thrown since it will have no effect.

## 4.2.3

### Patch Changes

- 4e64d54: fix: Remove unneeded check from `Context.page`

## 4.2.2

### Patch Changes

- e801bee: patch: Removes undocumented support for `className` and `htmlFor` - if used, just use `class` and `for` respectively
- e801bee: perf: Update `toString` to use `Array.fromAsync`

## 4.2.1

### Patch Changes

- 2170567: perf: Stream optimizations

## 4.2.0

### Minor Changes

- a6e7dfc: feat: Add `pathname` and `Params` to helpers.

  Helpers have a two new properties.

  ```tsx
  const get = new Get("/hello/:name", (c) => <h1>Hello {c.params.name}</h1>);
  ```

  ### Params

  `Params` is a type helper to get the specific params of the route based on the pattern.

  ```ts
  typeof get.Params; // { name: string }
  ```

  ### Pathname

  The `pathname` method inserts params into the pattern. It provides type safety to ensure you always pass the correct params (or no params) to create the pathname.

  ```ts
  get.pathname({ name: "world" }); // `/hello/${string}`
  get.pathname({ name: "world" } as const); // "/hello/world"
  ```

  Using incorrect params results in an error:

  ```ts
  get.pathname({ id: "world" });
  // Error: 'id' does not exist in type '{ name: string; }'
  ```

  You can even create a list of exact pathnames for given params.

  ```ts
  const params = [
  	{ name: "world" },
  	{ name: "ross" },
  ] as const satisfies (typeof get.Params)[];

  const pathnames = params.map((p) => get.pathname(p));

  // ("/hello/world" | "/hello/ross")[]
  ```

### Patch Changes

- a6e7dfc: chore: Refactor helpers to extend a shared `Helper` class.

## 4.1.1

### Patch Changes

- 686ebc3: perf: minor performance improvements

## 4.1.0

### Minor Changes

- 5e53fc6: feat: Adds [more components](https://ovr.robino.dev/04-helpers) to `Get` and `Post` helpers.

## 4.0.0

### Major Changes

- 4aa4ae5: rename: Renames `Page` and `Action` helpers to `Get` and `Post` respectively.

### Minor Changes

- 4aa4ae5: feat: Allow empty `app.base` to return HTML partials

### Patch Changes

- 4aa4ae5: fix: yield with `setImmediate` every 50 iterations to properly cancel request for sync generators.
- 4aa4ae5: fix: memory leak in `merge` with promise that never resolved

## 3.0.1

### Patch Changes

- 5a757b5: publish source and declaration maps for go to definition
- 22b88a2: fix: Adds better JSDoc and types for `jsx` function.
- b5ebc6c: fix: single falsy child not being rendered

  For example:

  ```tsx
  <div>{0}</div>
  ```

  Was not rendering. Now it correctly produces `"<div>0</div>"`

## 3.0.0

### Major Changes

- 7c5a307: feat: Escape content and attributes automatically.

  This fixes one of the major shortcomings of ovr, previously it did not automatically escape content or attribute strings. Now ovr will automatically escape any children and attribute content.

  `jsx` and `toGenerator` now are `AsyncGenerator<Chunk>` instead of `AsyncGenerator<string>`. When a `Chunk` is created, its `value` is escaped by default.

  Now, to render HTML directly without escaping, create a new `Chunk` with the second argument `safe` set to `true`.

  ```tsx
  import { Chunk } from "ovr";

  const html = "<p>Safe to render</p>";

  function Component() {
  	return <div>{new Chunk(html, true)}</div>;
  }
  ```

- 7c5a307: breaking: `escape` is now a static method of the `Chunk` class

## 2.1.0

### Minor Changes

- bfbf643: feat: add CSRF middleware

## 2.0.4

### Patch Changes

- c41f753: fix: better error handling for streams

## 2.0.3

### Patch Changes

- f01c132: fix: Prevent event loop blocking during large HTML generation

  Added periodic event loop yielding to prevent blocking when generating large amounts of HTML. This ensures streaming chunks are properly flushed to the browser even when processing thousands of elements.

  Previously, generating large HTML structures (like tables with many rows) could block the event loop, causing the browser to stop receiving chunks mid-stream. The page would appear to load partially then hang, especially noticeable with datasets over 1000+ items.

  Now ovr automatically yields control back to the event loop periodically, allowing the streaming response to flush chunks consistently throughout the generation process.

- f01c132: fix: Prevent memory buildup when rendering large sync generators

  When a synchronous generator function is encountered, ovr now processes and streams each yielded element individually instead of collecting all values into memory first. This prevents memory exhaustion when rendering large datasets like tables with thousands of rows.

  ```tsx
  const Component = () => {
  	return (
  		<div>
  			{function* () {
  				for (const item of items) {
  					yield <Item item={item} />;
  				}
  			}}
  		</div>
  	);
  };
  ```

  Previously, a generator yielding 10,000 JSX elements would create all 10,000 objects in memory before streaming began. Now each element is processed and streamed immediately, keeping memory usage constant regardless of dataset size.

  Users can still choose arrays when parallel processing is important than memory efficiency.

  ```tsx
  const Component = () => {
  	return (
  		<div>
  			{items.map((item) => (
  				<Item item={item} />
  			))}
  		</div>
  	);
  };
  ```

## 2.0.2

### Patch Changes

- 16621f3: fix: autocomplete other attributes for Action.Form and Page.Anchor
- 492dbc5: add `webkitdirectory` attribute to input element type

## 2.0.1

### Patch Changes

- 678d183: fix: don't yield empty strings

## 2.0.0

### Major Changes

- b32c519: Changes `context()` to a static `get` method on `Context`
- 772afad: removes `app.mount`

  There were many features not supported when mounting a router to another. May revisit at some point.

- 2d11a81: Moves `App` config out of the constructor to top level properties that are passed through to `Context`.
- dc1425b: Removes `start`/`c.state` to simplify the API.

  Use `app.use` to run global middleware instead.

- 5642431: feat: Return `JSX.Element` or a `Response` from middleware

  This is breaking, if you were returning something random from middleware before it will now be used.

- bd8a561: Removes `Suspense` component - too hacky to use this css only implementation.
- 78055a1: Renames `Router` to `App`

### Minor Changes

- 9edb66b: feat: add `Memo` - `context.memo` will memoize functions per request. Or use independently with `Memo.use`.
- 031942e: feat: adds `Page` and `Action` helpers, and `app.add` register

### Patch Changes

- bd8a561: fix: only inject extra `<div>` for safari streaming bug if UA is safari

## 1.4.0

### Minor Changes

- 893f441: feat: add `context` async local storage function to get the context anywhere.

## 1.3.0

### Minor Changes

- a97873a: feat: use multiple methods with `on`

## 1.2.4

### Patch Changes

- 7093dbe: intrinsic element interface

## 1.2.3

### Patch Changes

- 455e4cd: fix: text headers

## 1.2.2

### Patch Changes

- 39bb91e: types: update `popover` attr type

## 1.2.1

### Patch Changes

- b72bd26: fix: `true` should not render instead of rendering `"true"`

## 1.2.0

### Minor Changes

- 926b0a7: feat: `Router.use` method to add global middleware

## 1.1.0

### Minor Changes

- 2651306: feat: add `Suspense` component - CSS only fallback loader for in-order streaming

### Patch Changes

- 0c92714: fix: safari streaming bug workaround
  - https://bugs.webkit.org/show_bug.cgi?id=252413
  - https://github.com/sveltejs/kit/issues/10315

- 091f36a: fix: type for void elements

  Omitting `children` broke attribute types, now `children = undefined` for void elements.

## 1.0.0

### Major Changes

- a99b756: release v1

## 0.1.1

### Patch Changes

- 435547a: allow other properties on the router

## 0.1.0

### Minor Changes

- 284a03f: release 0.1
