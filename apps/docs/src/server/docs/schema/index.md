---
title: Schema
description: Type-safe validation and form generation with ovr.
---

ovr's `Schema` API is modeled after [Zod](https://zod.dev/) and implements [Standard Schema](https://standardschema.dev/). Use it on its own to parse arbitrary values, or use `Field` to turn those validations into HTML forms.

## Parse

A schema's `parse` safely parses an `unknown` into a `Schema.Parse.Result`.

```ts
import { Schema } from "ovr";

const user = Schema.object({
	name: Schema.string().min(2),
	age: Schema.number().int().min(13),
});

// create a type based on the schema
type User = Schema.Infer<typeof user>;

const result = user.parse({ name: "Frodo", age: 33 });

if (result.issues) {
	result.issues; // [Schema.Issue, ...Schema.Issue[]] ([Error, ...Error[]])
	throw result; // Schema.AggregateIssue (AggregateError)
} else {
	result.data; // User
}
```

- When **invalid**, the result is a `Schema.AggregateIssue` containing a non-empty `issues` tuple.
- When **valid**, the result contains the type-safe `data`.

| Schema                                                    | Parses                              |
| --------------------------------------------------------- | ----------------------------------- |
| `string()`, `number()`, `bigint()`, `boolean()`, `date()` | A value of that type                |
| `literal(value)`, `enum([a, b])`                          | That value, or one of those         |
| `array(item)`, `object(shape)`                            | Each item, or each key of the shape |
| `union([a, b])`                                           | The first schema that parses        |
| `instance(Class)`                                         | An instance of the class            |
| `unknown()`                                               | Anything                            |

Every schema takes these:

- `optional()`, `nullable()`, and `nullish()` also accept `undefined`, `null`, or either. `default(value)` is used for `undefined`.
- `refine(check, message)` adds a check, `transform(fn)` changes the parsed value, `preprocess(fn)` changes the input before parsing, and `pipe(schema)` parses the result again with another schema.
- A string takes `min()`, `max()`, `email()`, `url()`, `uuid()`, `pattern()`, and `json(schema)`, which parses the string as JSON. A number takes `min()`, `max()`, `int()`, and `step()`, and a date or an array `min()` and `max()`.
- An object takes `extend(shape)`, `pick(["a"])`, and `omit(["a"])`, which return a new object schema. Unknown keys are left out of `data`; `strict()` refuses them and `loose()` keeps them.

## JSON Schema

`toJsonSchema` describes a schema as a [JSON Schema](https://json-schema.org/) object, for example to document an API or define tool parameters. A schema's `describe(text)` is its `description` there.

```ts
user.toJsonSchema();
```

```json
{
	"$schema": "https://json-schema.org/draft/2020-12/schema",
	"type": "object",
	"properties": {
		"name": { "type": "string", "minLength": 2 },
		"age": { "type": "integer", "minimum": 13 }
	},
	"required": ["name", "age"],
	"additionalProperties": false
}
```

- `target` selects `"draft-2020-12"` (default) or `"draft-07"`.
- `io` describes the parsed `"output"` (default) or the accepted `"input"`. They differ for `default`, `preprocess`, `pipe`, `json`, `transform`, and unknown keys removed from objects.
- Custom `refine` checks are omitted. BigInts, `instance` schemas such as `Field.file()`, and transform outputs throw a `TypeError`; set `unrepresentable: "any"` to describe them as `{}`.

Schemas also implement [Standard JSON Schema](https://standardschema.dev/json-schema) through `~standard.jsonSchema`, so libraries that accept it can convert them directly.

## POST forms

Use `Field` to describe the expected inputs for a POST route. `Context.data()` parses the [`multipart` request](/multipart) with the matching types, as it does for `PUT`, `PATCH`, and `DELETE` routes. Try it in the [form demo](/demo/form).

```tsx
import { Field, Route } from "ovr";

export const signup = Route.post("/signup")
	.fields({ name: Field.text().min(2) })
	.use(async (c) => {
		const result = await c.data();

		if (result.issues) return c.reject();

		// create account...

		return <p>Welcome, {result.data.name}.</p>;
	});

export const page = Route.get("/signup").use(() => <signup.Form />);
```

`c.reject()` answers a submission's issues: browsers redirect (`303`) back to the form with the errors shown, and [agent tool calls](/agents#errors) get a `422` listing them. Like `c.redirect()`, return it when nothing else should run.

The route's `Form` renders the `<form>`, its fields, and a submit button (pass `submit="Sign up"` to change the label), and replays any [refused submission](#a-refused-submission):

```html
<form action="/signup" method="POST" enctype="multipart/form-data">
	<div>
		<label for="post_signup-name">name</label>
		<input
			id="post_signup-name"
			required
			minlength="2"
			type="text"
			name="name"
		/>
	</div>
	<button>Submit</button>
</form>
```

Each field's `id` is prefixed with the route's method and path so multiple forms on a page never collide; select fields by `name`. When a form is rendered on a different path than its route, its `action` appends a same-origin `_return` query parameter so refused submissions return to that page.

### Field types

| Field                                                                                  | Control                  | Value            |
| -------------------------------------------------------------------------------------- | ------------------------ | ---------------- |
| `text()`, `password()`, `search()`, `tel()`, `email()`, `url()`, `color()`, `hidden()` | An input of that type    | `string`         |
| `date()`, `datetime()`, `month()`, `week()`, `time()`                                  | A picker                 | `string`         |
| `number()`, `range()`                                                                  | A number input or slider | `number`         |
| `checkbox()`                                                                           | A checkbox               | `boolean`        |
| `file()`                                                                               | A file input             | `File`           |
| `textarea()`                                                                           | A textarea               | `string`         |
| [`select(options)`, `radio(options)`](#choices)                                        | A select or radios       | One of them      |
| [`checkboxes(options)`](#choices)                                                      | Checkboxes               | An array of them |
| [`list(field)`](#lists)                                                                | A row for each item      | An array         |

Fields inherit their value schema's methods (such as `min()` and `optional()`), and those [constraints](#constraints) become HTML attributes. To share fields between routes, spread the shape object: `.fields({ ...shape, note: Field.textarea() })`.

### Labels, descriptions, and attributes

- **`label(text)`** — sets the `<label>` or `<legend>` text (defaults to the field `name`) and the [JSON Schema](#json-schema) `title`.
- **`describe(text)`** — describes the value for [agents](/agents#tools) (JSON Schema `description`) and renders `<p data-description>` linked via `aria-describedby` (place it yourself with `Description` from [`form.component`](#lay-out-the-fields)). Any schema takes `describe()`, including route [`params`](/route#parameters).
- **`hint(text)`** — replaces `describe()` in the rendered `<p data-description>` for people while agents still read the full description (pass `""` to show nothing).
- **`control(attrs)`** — sets default HTML attributes on the control wherever it renders, such as `Field.text().control({ placeholder: "Harry Potter" })`. Override for one form with `<form.Field name="name" autofocus />`.
- **`required`** — added automatically when an empty value fails validation (omitted for `.optional()`, `.default()`, `Field.checkbox()`, and `Field.checkboxes()`). Pass `required={false}` or add `novalidate` on the form to leave checks to the server.

### Lay out the fields

Give the `Form` a function to lay the fields out yourself. It is given the form's parts:

```tsx
<signup.Form>
	{(form) => (
		<>
			<form.Field name="name" autofocus />
			<button>Sign up</button>
		</>
	)}
</signup.Form>
```

- `form.Fields` renders all the fields
- `form.Field` renders one field by `name` (each key in the shape)
- `form.component({ name })` exposes the low-level field components for more customization, for example if you need to change the position of the label or input
- `form.component({ name }).props` is what a field gives its control: its `id`, `name`, `required`, and the attributes that tie it to its description and issue. Spread it on a control of your own, such as a `<select>` of stars for a number, `<select {...rating.props}>`, and the field's `Label` and `Issue` still name it. A radio or checkbox group and a list have a control for each option or row, so they have none
- `form.issues` and `form.values` are what a refused submission found and sent, `undefined` without one

Routes that share fields can share the component that lays them out. Give it the parts, typed by the fields they have, such as `form: Field.Bound<typeof fields>`, and render `<props.form.Field name="title" />`.

### Edit a record

Give the `Form` the record as `values`, to fill the fields with its current values. What a refused submission sent takes precedence, and values a field can't render, such as dates and `null`, are skipped.

```tsx
const update = Route.post("/posts/:id").fields(fields).use(handler);

const edit = Route.get("/posts/:id/edit").use(async (c) => {
	const post = await find(c.params.id);

	return <update.Form params={{ id: post.id }} values={post} />;
});
```

### Update a record

`result.data` is the whole record, for a create. To change one, use `result.updates`: what the request sets. It has each field that was sent, `null` for one sent empty, and nothing for one that was left out, so that field keeps its value. [`database.sql.set`](/database) writes exactly that:

```tsx
const update = Route.post("/posts/:id")
	.describe(
		"Change a post. Send the fields to change; the others stay as they are.",
	)
	// a field an agent may leave out is optional here, though the table's is not
	.fields({ title: title.optional(), body: body.optional() })
	.use(async (c) => {
		const result = await c.data();
		if (result.issues) return c.reject();

		// an emptied title is `null`, which its column refuses
		const { title, ...rest } = result.updates;
		if (title === null) return c.reject({ title: "A post needs a title" });
		const updates = title === undefined ? rest : { ...rest, title };

		// nothing was sent: `sql.set` needs a column
		if (Object.keys(updates).length)
			await database.sql`
				UPDATE ${database.posts} SET ${database.sql.set(database.posts, updates)}
				WHERE id = ${c.params.id}
			`;

		return c.redirect(view.url({ params: c.params }), 303);
	});
```

A form sends every field it has, so for a person nothing is left out: an emptied field is cleared. A browser sends nothing for a box that is not ticked, so a checkbox, a radio or checkbox group, and a select with `multiple()` always count as sent. An [agent](/agents#tools) sends only the arguments it gives, so one that sends `{ id, title }` changes the title and nothing else, and clears a field by sending it empty or `null`. A required field must be in every request, from a person or an agent, so make a field `.optional()` in the update route when an agent may leave it out. Sent empty, it is then `null` in the updates, which `sql.set` takes only for a `.nullable()` column, such as `body` here. For a column that is not, such as `title`, check for `null` and leave it out, as above.

### Errors after parsing

Some issues are only found after the data is valid, for example when a database constraint rejects a duplicate email. Give `c.reject` a message for each field, and it answers as for a failed parse, keeping what was sent.

```tsx
const signup = Route.post("/signup")
	.fields({ email: Field.email() })
	.use(async (c) => {
		const result = await c.data();
		if (result.issues) return c.reject();

		const [user] = await database.sql`
			INSERT INTO ${database.users} ${database.sql.values(database.users, result.data)}
			ON CONFLICT (email) DO NOTHING
			RETURNING *
		`.parse(database.users);
		if (!user) return c.reject({ email: "Already registered" });

		// ...
	});
```

### Choices

`Field.checkboxes()`, `Field.radio()`, and `Field.select()` take their options, and the value must be one of them:

```tsx
const recipe = Route.post("/recipes/:id")
	.fields({
		season: Field.radio(["fall", "winter"]),
		tags: Field.checkboxes(["easy", "crockpot"]),
	})
	.use(handler);
```

People see each option as its value. To call one something else, give the options as an object of each value and its label. The value is still what is sent, the route gets, and an agent sends, and the tool's description lists each value with its label:

```tsx
Field.select({ dinner: "Dinner", crockpot: "Slow cooker" });
```

When options are only known at render time, pass a schema to validate each value and supply `options` when rendering (as an array or `{ value: label }` object, where labels may be JSX elements such as `<img alt="..." />`; add `alt=""` if text sits beside the image so agents don't read both). Always verify ownership in the handler.

```tsx
const publish = Route.post("/recipes/:id/publish")
	.fields({ photos: Field.checkboxes(Schema.string().uuid()) })
	.use(handler);

<publish.Form params={{ id }}>
	{(form) => (
		<>
			<form.Field name="photos" options={photos.map((photo) => photo.id)} />
			<button>Publish</button>
		</>
	)}
</publish.Form>;
```

- **Agents** see dynamic choices as values matching the schema without a fixed enum list.
- **Fieldsets** — radio and checkbox groups render a `<fieldset>` with the description under its legend; render-time attributes apply to the fieldset while `control()` applies to each input.
- **Empty `<select>` choice** — `.optional()` selects start with an empty option; set its text with `control({ placeholder: "Any meal" })` (which also adds a prompt choice to required selects).
- **Numeric keys** — JavaScript objects order whole-number keys ascending first, so options keyed by numeric IDs render in numeric order.

#### Many choices

Every option is rendered for people and listed for agents, which suits tens of choices. For hundreds, such as picking from all of a person's recipes, use pages instead of a field:

- **The record is saved**, such as adding a recipe to a week: link to a page with a [GET form](#get-forms) that searches, and a table of results with a button in each row that posts its ID and redirects back. An agent searches with one tool and adds with another.
- **The record is not saved yet**: create it with its other fields first, then add to it as above. When the choice has to be made as the record is created, put the search field in the form with a `<button formmethod="get">`, and pass the matches as the field's options along with what is already chosen.

### Lists

`Field.textarea().lines()` is a list of text, such as a recipe's steps or tags. People write one on each line of a textarea, [agents](/agents#tools) send an array, and the route gets a `string[]` either way. Each line is trimmed, empty lines are left out, and each line is checked as the textarea checks its text, so `Field.textarea().max(80).lines()` limits each line to 80 characters. What comes after counts the lines: `Field.textarea().lines().max(10)` takes at most ten.

`Field.list()` is a list of items in order, where an item may repeat. Each item is one field, or several by name:

```tsx
const update = Route.post("/recipes/:id")
	.fields({
		steps: Field.textarea().lines(),
		ingredients: Field.list({
			amount: Field.number().optional(),
			name: Field.text(),
		}),
		// choices known as the page renders, in the order they are chosen
		sides: Field.list(Field.select(Schema.string().uuid())).optional(),
	})
	.use(async (c) => {
		const result = await c.data();
		if (result.issues) return c.reject();

		result.data.steps; // ["Chop", "Fry"]
		result.data.ingredients; // [{ amount: 2, name: "onion" }, { name: "salt" }]
		result.data.sides; // ["0b8f…", "1c9e…"] | undefined
	});
```

#### Rendering and rows

- **Markup** — a list renders a `<fieldset>` with one row per item plus an empty row to add another. Multi-field lists render a `<table>` inside a scrollable `<div>` (with field labels as headings, issues per cell, and descriptions once under the table). Attributes passed to `<form.Field>` apply to the `<fieldset>`, while `control()` applies to each input.
- **Validation** — empty rows are ignored (so people remove an item by clearing its row, and browser `required` is omitted on row cells). A list requires at least one item unless `.optional()`; `min()` and `max()` bound the item count.
- **Row count** — set visible rows with `control({ rows: 7 })` or per form with `<form.Field name="ingredients" rows={ingredients.length + 5} />`. Existing items are always shown, and rows never exceed `max()`.
- **Names and issues** — controls are named by position (`sides.0`, `ingredients.0.amount`) so issues appear on the exact cell. If too many rows are submitted to [replay](#a-refused-submission), issues render under the list with their row and label (e.g. `Row 2, Ingredient: Required field`).
- **Dynamic options** — pass `options` on `<form.Field>` to populate schema-backed choices in every row:

```tsx
<form.Field
	name="sides"
	options={Object.fromEntries(recipes.map((r) => [r.id, r.title]))}
/>
```

A list accepts any field except another list or a [streamed](#streaming) file (use `multiple()` for a single control that accepts multiple options or files).

#### Custom layout and adding rows

`form.component({ name: "ingredients" })` returns `Root`, `Legend`, `Description`, `Issue`, and `rows` (each row exposes its field component(s), linking controls to `Issue` via `aria-describedby`):

```tsx
const Items = form.component({ name: "ingredients" });

<Items.Root>
	<Items.Legend />
	{Items.rows.map((row) => (
		<p>
			<row.amount.Control aria-label="Amount" />
			<row.name.Control aria-label="Name" />
			<row.name.Issue />
		</p>
	))}
	<Items.Issue />
</Items.Root>;
```

Lists ship no JavaScript—without a script, saving reveals a new empty row. To add rows in place, clone the last row and increment its index (gaps between indices are fine):

```html
<button type="button" id="add" hidden>Add a row</button>

<script type="module">
	const name = "ingredients"; // the list's name, and here its id
	const list = document.getElementById(name);
	const add = document.getElementById("add");

	add.hidden = false;
	add.addEventListener("click", () => {
		const rows = list.querySelectorAll("tbody > tr");
		const last = rows[rows.length - 1];
		const row = last.cloneNode(true);

		// ingredients.3.name is ingredients.4.name in the next row
		row.innerHTML = row.innerHTML.replaceAll(
			`${name}.${rows.length - 1}`,
			`${name}.${rows.length}`,
		);

		for (const control of row.querySelectorAll("input, select, textarea")) {
			if (control.type === "checkbox" || control.type === "radio")
				control.checked = false;
			else control.value = "";
			control.removeAttribute("aria-invalid");
		}
		for (const issue of row.querySelectorAll("[data-issue]")) issue.remove();

		last.after(row);
		row.querySelector("input, select, textarea")?.focus();
	});
</script>
```

Single-field lists use `:scope > div` instead of `tbody > tr` and number each row's `<label>` (`row.querySelector("label").textContent = rows.length + 1`). In JSX, embed the script with `<script type="module">{Render.raw({ markup: text })}</script>`.

## Constraints

A constraint is written once on the field. The browser checks it before the form is sent, the server checks it again, and an agent reads it in the tool's JSON Schema.

```ts
Field.text().min(2).max(80);
Field.number().min(0.5).max(5).step(0.5);
Field.number().int().min(1);
Field.date().min("2026-01-01").max("2026-12-31");
Field.text()
	.hint("3 to 30 lowercase letters, numbers, or _")
	.pattern("[a-z0-9_]{3,30}");
Field.file().accept(["image/jpeg", "image/png", "image/webp"]);
```

| Constraint                   | Fields                                      | The control gets                               |
| ---------------------------- | ------------------------------------------- | ---------------------------------------------- |
| `min(length)`, `max(length)` | Text inputs and a textarea                  | `minlength`, `maxlength`                       |
| `min(number)`, `max(number)` | `number`, `range`                           | `min`, `max`                                   |
| `int()`                      | `number`, `range`                           | Nothing: a number input takes whole numbers    |
| Not `int()`                  | `number`, `range`                           | `step="any"`, so it takes decimals             |
| `step(n)`                    | `number`, `range`                           | `step`                                         |
| `min(value)`, `max(value)`   | `date`, `datetime`, `month`, `week`, `time` | `min`, `max`                                   |
| `pattern(source)`            | Text inputs                                 | `pattern`, and the field's hint as its `title` |
| `accept(types)`              | `file`                                      | `accept`                                       |

- A picker's earliest and latest values are written as the picker writes one: `"2026-01-01"` for a date, `"09:00"` for a time, `"2026-W10"` for a week. Another format is a type error.
- `Schema.date()`, whose value is a `Date`, such as a table's `created`, takes the same: `Schema.date().min("2026-01-01")`, or a date and time such as `"2026-12-31T23:59:59Z"`.
- `pattern` takes the expression as the HTML attribute does: without slashes or flags, and matched by the whole value. A browser shows the control's `title` when the value does not match, which is the field's hint, or its description: say there what the value must be. It is compiled as a browser compiles the attribute, with the `v` flag, so a `-` inside a class is escaped: `[a-z\\-]`. `Schema.string().pattern()` checks the same way without a control.
- `accept` takes media types, and `image/*` for any image. A file that does not say its type is refused. The type is the one the sender gives, so serve a file back with the type that was checked. `image/*` includes SVG, a document that can run scripts, so name the types when people open each other's files.
- `accept`, `pattern`, and a number's `step` are not attributes for `control()`, where only the browser would check them.
- `step(n)` takes multiples of `n`, counted from zero: `step(0.5)` is halves. A browser counts from the control's `min` instead, so when a range starts between steps, such as `min(1).step(2)`, the control takes any number and the server checks the step.
- An attribute passed as a form renders replaces the field's own, such as a later `min` on one form's date: `<plan.Field name="start" min={today} />`. The server still checks what the field says.
- A check made after `transform()` is of the changed value, not the control's, so only the server makes it. Each line's length in `lines()` is the server's too.
- A browser counts a character outside the basic plane, such as an emoji, as two toward `maxlength`, where the server counts it as one. A field of emoji fills at half its `max()` in the browser.

## Input normalization

ovr also normalizes a few common HTML form quirks before validation:

- Single-value text-like inputs read blank values as missing during form parsing, so optional fields are omitted from the parsed output and `.default(...)` still applies like you would expect.
- `Field.number()` and `Field.range()` coerce submitted strings into numbers, while blank submissions still count as missing instead of becoming `0`. Text that is not a number, which only something other than a browser sends, is answered with "Enter a number". Integers beyond `Number.MAX_SAFE_INTEGER` fail validation instead of being rounded.
- `Field.checkbox()` reads presence as a boolean, so omitted checkboxes become `false`.
- `Field.date()`, `Field.datetime()`, `Field.month()`, `Field.week()`, `Field.time()`, and `Field.color()` check that the value is in the format a browser's picker sends, and that a date is a day of the calendar. A browser sends nothing else, but an agent or a script may, and gets an issue such as "Enter a date as YYYY-MM-DD".
- `Field.file()` and `Field.file().multiple()` treat the browser's [empty placeholder file](https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#constructing-form-data-set) as missing, while real zero-byte named files are still preserved.

## A refused submission

When a route answers a submission's issues with `c.reject()`, it keeps them and what was sent, and sends the browser back to the page the form is on. There, the form shows it again:

- each field has what the person typed
- the matching issue message is under its field
- `aria-invalid` and `aria-describedby` are set
- the first invalid field has the focus

Only the submitted form replays its state—other forms on the page keep their own values. Forms sharing an action URL are distinguished by their `Field.hidden()` `values` (e.g. `<add.Form values={{ recipe: recipe.id }} />`). Hidden fields display issues without marking a control.

On a valid submission from a form shared across pages, `result.back` holds the page it was submitted from (`undefined` for agent calls):

```ts
if (result.issues) return c.reject();
// ...
return c.redirect(result.back ?? list.url(), 303);
```

### Storage and page state

- **Cookie storage** — refused state is stored compressed in a host-only, HTTP-only cookie for one hour and referenced by a short query ID (`?_form=3f9a2c1e`), so typed values never appear in URLs or logs and files/passwords are never stored.
- **Size limit** — cookies hold ~4 KB compressed; if a form exceeds that, field values are trimmed from the last field back while keeping all issues. List rows keep their hidden IDs only when the page supplies them too.
- **`route.issues(c)`** — lets surrounding page markup react to a refusal, such as keeping a `<details>` open (pass route params as `update.issues(c, { id })`):

```tsx
const refused = await create.issues(c);

<details open={Boolean(refused)}>
	<summary>Add a recipe</summary>
	<create.Form />
</details>;
```

## GET forms

`Route.get` takes fields too, for a form that sends its values as search params. Its submission is the page's URL, so its form fills the fields from it, and shows what is wrong with them once the URL has any. Only a GET route's form reads its fields from search params, since that is where it submits them. Other forms show just what a [refused submission](#a-refused-submission) kept, so a link cannot fill in an edit form.

```tsx
import { Field, Route } from "ovr";

export const search = Route.get("/search")
	.fields({
		q: Field.search().label("Search").optional(),
		minPrice: Field.number().min(0).optional(),
		inStock: Field.checkbox(),
	})
	.use(async (c) => {
		const result = await c.data();

		if (result.issues) {
			c.res.status = 422;
			return <search.Form />;
		}

		result.data; // { q: "travel backpack", minPrice: 50, inStock: true }

		// fetch results...

		return (
			<>
				<search.Form />
				<h2>Results for {result.data.q || "all products"}</h2>
			</>
		);
	});
```

The page with issues answers 422, with the form, which shows them. A browser shows it like any page, and an [agent's tool call](/agents#errors) gets an error with the page, instead of results it could take as an answer. A GET route has no `c.reject()`, which answers a form sent with POST: calling it is a type error.

## Streaming

To stream uploads, mark a file field with `.stream()`. `Context.data()` will validate the non-streamed fields first, then expose the current and remaining multipart parts on `result.stream`. Each file is checked by its name and type, such as with `accept()`, before its body is read, and the stream holds only the parts of streamed fields that pass. A field takes one file, or with `multiple()` as many as its `max()`, and a request with more throws a `Multipart.Limit` from the stream. Its `min()` is not checked, since the files are counted only as they arrive.

```tsx
import { upload } from "./upload";
import { Field, Route } from "ovr";

const submit = Route.post("/submit")
	.fields({
		date: Field.date(),
		// place streamed fields last in the document so previous can be parsed
		// or adjust the order with client side js before submission
		license: Field.file().stream(),
	})
	.use(async (c) => {
		const result = await c.data();

		if (result.issues) return c.reject();

		const { date } = result.data; // non-streamed date field

		if (result.stream) {
			for await (const part of result.stream) {
				if (part.name === "license") {
					// stream the upload
					await upload(part.body, date);
				}
			}
		}

		c.redirect("/files", 303);
	});
```

## Protections

- `Context.data()` automatically sets the multipart `parts` limit from the schema, within the app's own `multipart.parts`. Single inputs count as `1`, checkbox groups and a select with `multiple()` count by their number of options, a list counts its fields for each row it takes, and a file with `multiple()`, a group made from a schema, or `Field.textarea().lines()` takes up to 1000, as does a list without a `max()`.
- You can still override the parser per request with `Context.data({ parts, memory, payload })`.
- A body over a limit, such as more parts than the form has fields, throws a `Multipart.Limit`, one that is not multipart form data a `Multipart.Unsupported`, and malformed form data a `Multipart.Malformed`. Browsers submitting your form never send any of these. Left uncaught by the route, ovr answers them itself: 413 for a body over a limit, 415 for another content type, and 400 for malformed form data. Catch them in the route's own [middleware](/middleware) to answer differently; global middleware that [catches errors](/middleware#not-found-and-errors) sees the answer, not the error.
- App-wide multipart defaults can be set with `new App({ multipart: { memory, payload, parts } })`.
- Unexpected names in `FormData` or multipart requests become validation issues instead of being silently accepted. A list takes only the names of its own cells, such as `ingredients.0.amount`.
- A list takes as many rows in one request as its `max()`, and 1,000 without one. A request with more is refused as over the `parts` limit, before its rows are read.
