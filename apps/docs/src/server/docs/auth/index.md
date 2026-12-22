---
title: Auth
description: Passkey authentication with customizable forms, stored in your Postgres database.
---

`Auth` handles passkey registration, login, logout, and sessions, [adding a passkey](#add-a-passkey) to an account, and one-time [sign-in links](#sign-in-link). It stores its data in your Postgres [database](/database), and creates accounts in your users table. ovr supplies the verification, storage, rate limits, browser script, routes, and form components.

## Create

Create one `Auth` instance with your users table, and add it to the app with `app.use(auth)`. This mounts the authentication endpoints, and lets handlers read the session with `c.session()`. The examples on this page continue this one, using its `app` and `auth`.

```ts
import { App, Auth, Database, Field, Schema, Table } from "ovr";
import { Pool } from "pg";

const users = new Table("users", {
	id: Schema.string(),
	email: Field.email().label("Email"),
});

const database = new Database(
	new Pool({ connectionString: process.env.DATABASE_URL }),
	[users, ...Auth.tables],
);

const auth = new Auth({
	secret,
	origin: "https://example.com",
	database,
	users,
});

const app = new App().use(auth);
```

Generate a random 32-byte `secret` once and store it in an environment variable such as `AUTH_SECRET`:

```bash
node -e 'console.log(crypto.getRandomValues(new Uint8Array(32)).toHex())'
```

- **`secret`** — keep it stable across deployments and identical across instances (changing it signs everyone out). To rotate, pass `[current, previous]`: new tokens use the first secret and existing tokens accept either. Keep the old secret for at least one hour (so open forms finish) and remove it after the session `lifetime`.
- **`origin`** — your exact HTTPS origin without a path or trailing slash. Use HTTPS in development too (such as `https://localhost:3000` with [mkcert](https://github.com/FiloSottile/mkcert)), since passkeys require an exact origin match.
- **`database`** — your [Database](/database) with `Auth.tables` included so `database.migrate()` [creates them](#storage).
- **`users`** — your users table (also in `database`). Its form fields—excluding `id` and columns with defaults—become the registration form, so server-owned columns like `role` cannot be chosen at signup. Other columns must be nullable or have defaults (otherwise passing the table is a type error). Registration inserts the user and first passkey in one transaction; the session is created after, and any extra post-signup work belongs on the `redirect` page.
- **Client IP** — Auth rate-limits sign-in per IP, so your server must pass the trusted [client IP](/app#client-ip) to `app.fetch`.

## Forms

Create your `/login` page with both forms. `Auth` supplies the POST endpoints; you supply this page. Use `page` to choose a different URL.

Call `auth.forms(c)` in the route handler, before returning JSX. This lets ovr set the browser-binding cookie before streaming begins.

```tsx
app.use(
	Route.get("/login").use((c) => {
		const { register, login } = auth.forms(c);

		return (
			<>
				<h2>Log in</h2>
				<login.Form />
				<h2>Create account</h2>
				<register.Form />
			</>
		);
	}),
);
```

`register.Form` includes your registration fields, a submit button, and an accessible error message. `login.Form` opens the passkey picker without asking for an email or password. Both establish a session and redirect after success. `auth.forms(c)` also has `add`, `link`, and `logout`, each described below. Each is a form as a [route's](/schema#post-forms) is: its `Form`, and the parts to lay it out yourself.

The forms automatically load a same-origin JavaScript module. It handles the passkey prompt, validation, errors, retries, and normal form submission, including forms arriving in a streamed response.

### Register

With the email field configured above, `<register.Form />` generates this HTML. Generated script IDs and signed bootstrap values are abbreviated in these examples.

```html
<form action="/auth/register" method="POST" enctype="multipart/form-data">
	<div>
		<label for="email">Email</label>
		<input id="email" required type="email" name="email" />
	</div>
	<input type="hidden" name="credential" />
	<input type="hidden" name="ceremony" />
	<button>Create account</button>
	<p
		role="status"
		aria-live="polite"
		data-passkey-fallback
		data-passkey-error
	></p>
	<script
		id="passkey-register-id"
		type="module"
		src="https://example.com/_passkey/client.js"
		data-passkey="register"
		data-endpoint="/_passkey/options/register"
		data-bootstrap="..."
	></script>
	<noscript>JavaScript is required for authentication.</noscript>
</form>
```

The hidden `credential` and `ceremony` inputs are filled by the browser script.

### Login

`<login.Form />` generates a form without account fields:

```html
<form action="/auth/login" method="POST" enctype="multipart/form-data">
	<input type="hidden" name="credential" />
	<input type="hidden" name="ceremony" />
	<button>Log in</button>
	<p
		role="status"
		aria-live="polite"
		data-passkey-fallback
		data-passkey-error
	></p>
	<script
		id="passkey-login-id"
		type="module"
		src="https://example.com/_passkey/client.js"
		data-passkey="login"
		data-endpoint="/_passkey/options/login"
		data-bootstrap="..."
	></script>
	<noscript>JavaScript is required for authentication.</noscript>
</form>
```

### Add a passkey

An account has the passkey it registered with. `<add.Form />` adds another to the account signed in, such as for a second device, or one that replaces a device that was lost. Render it on a page of the account, which it returns to:

```tsx
app.use(
	Route.get("/account/passkeys").use(
		auth.guard(async (c) => {
			const { add } = auth.forms(c);
			const passkeys = await auth.passkeys(c);

			return (
				<>
					<ul>
						{passkeys.map((passkey) => (
							<li>
								{passkey.name ?? "Passkey"}
								{passkeys.length > 1 && (
									<remove.Form>
										<input type="hidden" name="id" value={passkey.id} />
										<button>Remove</button>
									</remove.Form>
								)}
							</li>
						))}
					</ul>
					<add.Form />
				</>
			);
		}),
	),
);
```

The form has one optional field, the passkey's name, such as "Laptop", and its button is "Add passkey". Its `add.Issue` is customized as the others are. Children of your own replace the field and the button, so write both, or leave the field out:

```tsx
<add.Form>
	<input name="name" maxlength="64" placeholder="Laptop" />
	<button>Add passkey</button>
</add.Form>
```

The passkey is for the same account, so either signs in as it, and an authenticator that already holds one of the account's is not asked to make another. A passkey outlasts the session that adds it, so adding one asks for a recent sign-in: within ten minutes, in that browser. After that, the form first asks for a passkey the person already has, which starts their session again, and they press the button once more to add the new one. They do not sign out. Without a session the prompt is refused with a 401.

`auth.passkeys(c)` lists the signed-in user's passkeys, oldest first. Each has what tells it apart in a list:

| Property    | What it holds                                                              |
| ----------- | -------------------------------------------------------------------------- |
| `id`        | Its ID, which `remove` takes                                               |
| `name`      | What the person called it when adding it, or `null`                        |
| `created`   | When it was made, in milliseconds                                          |
| `origin`    | The origin it was made at. It signs in at its hostname, on any port        |
| `synced`    | `true` when a password manager keeps a copy, so losing the device keeps it |
| `algorithm` | What it signs with: `"ML-DSA-65"`, `"ML-DSA-44"` or `"ES256"`              |

`auth.remove(c, id)` removes one, such as for a device the person no longer has, signs them out everywhere else and disconnects their agents. An agent cannot call it. It keeps the account's last passkey, since nothing else signs in as it, and returns `false` then, or for an ID that is not one of theirs:

```ts
const remove = Route.post("/account/passkeys/remove")
	.fields({ id: Field.hidden() })
	.use(
		auth.guard(async (c) => {
			const result = await c.data();
			if (!result.issues) await auth.remove(c, result.data.id);

			return c.redirect("/account/passkeys", 303);
		}),
	);
```

Both throw when nobody is signed in.

### Sign-in link

A passkey belongs to the site it was made on. An account made at one origin, such as `localhost`, has none at another that shares its database, such as the production domain, and someone who lost their only device has none at all. `auth.link` makes a link that signs a user in once, so they can add a passkey:

```tsx
// signed in at the first origin, or in an admin script
const link = await auth.link(session.user, {
	origin: "https://example.com", // where it is opened, this origin by default
});
```

`origin` must be an HTTPS origin with no path, or `auth.link` throws. The link opens your authentication `page` at that origin, and its address holds the token, so keep other sites' scripts off that page. Render `<link.Form />` there, from `auth.forms(c)`: it is a "Sign in" button, so opening the link signs nobody in, and a preview or a prefetch cannot use it up. On a page opened without a link it renders nothing.

```tsx
const { login, link } = auth.forms(c);

<>
	<link.Form />
	<login.Form />
</>;
```

A link works once, for five minutes, only at the origin it was made for, and only its hash is stored, in `auth_links`. A link that is used, expired, or for another origin returns to the page, where `link.Issue` says so. Anyone who has the link is the user until then: make one only for a user your code has already identified, and send it the way you would a password.

A link signs in without a passkey, so it is the weakest way into an account. Keep it for yourself: make links from a script or an admin page, such as to move your own account from `localhost` to production, or to let someone back in after you have checked who they are. A form that lets any signed-in user make one is probably not worth having in production, since whoever takes over a session there can make a way in that outlasts it.

### Customization

Supply children to control the markup and styling:

```tsx
<register.Form class="stack">
	{({ Field }) => (
		<>
			<Field name="email" />
			<register.Issue class="error" />
			<button>Create account</button>
		</>
	)}
</register.Form>
```

As with a [route's form](/schema#lay-out-the-fields), a function child is given `Field`, which renders one typed field, and `Fields`, which renders them all. `login.Issue` customizes the login message. The forms accept normal HTML form attributes. Registration fields use the same [Field API](/schema#post-forms) as ordinary forms.

`<register.Issue class="error" />` generates the following element. `login.Issue` uses the same markup:

```html
<p role="status" aria-live="polite" class="error" data-passkey-error></p>
```

The browser script updates this status element and hides the default fallback when you supply your own. With custom form children, it also adds missing protocol inputs, so you only need to render your application fields and submit button.

Use field schemas for format checks: a field that fails one shows its own message, before the passkey prompt. Enforce uniqueness with database constraints, where errors stay generic, so registering with an email that has an account does not reveal it. A value anyone can see, such as a username, can say it is taken instead. Give its field the message with `taken()`, and registration checks it before the passkey prompt:

```ts
const users = new Table("users", {
	id: Schema.string(),
	email: Field.email(),
	username: Field.text().taken("Someone already has this username"),
});
```

The constraint is still the table's, in a migration. Two people registering the same username at once get the generic error, from the constraint. `Field.email()` checks syntax; it does not verify ownership of an email address. The first field, here the email, labels the passkey in the user's password manager; it is not a verified identity.

Registration stores what the person typed. A column cannot take `preprocess()`, since it would run on stored values as they are read, so have the field reject a form you don't want stored, and say why. A username that should be lowercase without its `@`:

```ts
Field.text().refine(
	(value) => /^[a-z0-9_]+$/.test(value),
	"Lowercase letters, numbers and _ only, without the @",
);
```

## Sessions

Wrap a route that needs someone signed in with `auth.guard`:

```tsx
app.use(
	Route.get("/account").use(
		auth.guard(async (c) => {
			const session = await c.session();
			const { logout } = auth.forms(c);

			return (
				<>
					<p>Signed in as {session.user}</p>
					<logout.Form />
				</>
			);
		}),
	),
);
```

Anyone who is not signed in is redirected to your authentication `page`, and comes back once they sign in: to the page they asked for, or to the page the form they sent was on. In the guard `c.session()` is never `null`, so a handler that writes for the user, such as a POST, reads them without a check.

`c.session()` returns the session, or `null` when nobody is signed in. Read it on a page that is public but changes for signed-in users, and in a [component](/render#context), which can be on any page:

```tsx
async function Greeting(_props: {}, c: Context) {
	const session = await c.session();
	if (!session) return <a href="/login">Sign in</a>;

	return <p>Signed in as {session.user}</p>;
}
```

A redirect [stays in the route](/pages#what-stays-in-the-route) before the page starts.

- **Return URLs** — link to your login page with `_return` (e.g. `/login?_return=/recipes/1`) and `auth.forms(c)` sends the user there after login or registration instead of `redirect`. Only same-origin paths are followed.
- **Session shape** — `Context.Session` is `{ id, user, expiration, started }`, where `expiration` is a timestamp in milliseconds and `started` is when the user [signed in](#recent-sign-in). On an [agent](/agents#sign-in) request, it also includes `agent: { id, name }` (`id` is what [`auth.disconnect`](#connected-agents) takes).
- **Lifetime and renewal** — sessions expire after 7 days idle (rolling forward by a week at most once a day while active) and 30 days absolute, configurable via `idle` and `lifetime`. Every request checks the database, so revocation and renewal apply across workers; the browser only receives a signed, secure, HTTP-only cookie.
- **Caching** — responses to requests carrying a session cookie get `Cache-Control: no-store` before the route runs so signed-in pages are never cached. Routes that don't read a session can set their own `Cache-Control`.

### Recent sign-in

A session lasts for weeks, so whoever takes one over, such as on a shared computer, is the user until it ends. Before a change that would let them keep the account, such as its email when the email can recover it, ask for a recent sign-in. `started` is when the person signed in, in this browser:

```tsx
Route.post("/account/email").use(
	auth.guard(async (c) => {
		const { started } = await c.session();

		// signed in more than 10 minutes ago
		if (!started || Date.now() - started > 10 * 60 * 1000)
			return c.redirect("/login?_return=/account", 303);

		// ...
	}),
);
```

Signing in again with a passkey starts a new session, which replaces the old one in this browser, so show the login form to someone already signed in when the page has a `_return`. A sign-in with a [link](#sign-in-link) is recent too. An agent's tool call has no `started`, so it is never recent.

### Logout

`<logout.Form />` generates a normal form that revokes the current session. It needs no client script:

```html
<form action="/auth/logout" method="POST" enctype="multipart/form-data">
	<button>Log out</button>
</form>
```

You can also sign out the current session in a handler with `await auth.logout(c)`.

To sign out other sessions, such as from a list of the user's devices, or all of a user's sessions, delete their rows from `database.auth_sessions`. A deleted session ends on its next request:

```ts
await database.sql`
	DELETE FROM ${database.auth_sessions}
	WHERE ${database.auth_sessions.columns.user} = ${session.user}
`;
```

`auth.login(c, user)` is available for other flows where your application has already authenticated the user; passkey handlers call it automatically. With `passkey: false`, the session allows an agent without a passkey, for an [app directory's reviewer](#app-directory-review).

## Storage

`Auth.tables` are the tables Auth stores its data in. List them in your `Database`, and Auth's migrations come with them: [`database.migrate()`](/database#migrate) applies them, as `auth:1` and `rate_limits:1`, before your own, so your migrations can add foreign keys to them. [`database.check()`](/database#check) checks them with your tables. `new Auth()` is a type error when they or the users table are missing from its database.

Auth doesn't add its tables to the database itself, because a migration script may never create Auth, and its tables still need to be migrated.

```ts
const database = new Database(pool, [users, posts, ...Auth.tables]);

await database.migrate(files); // Auth's migrations, then your migrations/*.sql
```

A version's SQL never changes, so its checksum stays valid. Changes ship as a new version, such as `auth:2`, which the next `database.migrate()` applies.

| Table              | Contents                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `auth_credentials` | Passkeys, with their owner, public key, counter, backup flags, and when, where, and by what name each was made |
| `auth_sessions`    | Revocable sessions                                                                                             |
| `auth_challenges`  | Outstanding ceremonies, each used once                                                                         |
| `rate_limits`      | [Rate limit](/middleware#rate-limiting) buckets                                                                |
| `auth_tokens`      | Agents' authorization codes and tokens, stored as hashes                                                       |
| `auth_links`       | One-time [sign-in links](#sign-in-link), stored as hashes                                                      |

Auth's user IDs are text: passkey registration creates random UUIDs, and `auth.login` accepts any ID. Give your `users` table a `text` ID and reference it from each of Auth's tables that belong to a user, in your own migration:

```sql
-- migrations/0003_auth_users.sql
ALTER TABLE auth_credentials ADD FOREIGN KEY ("user") REFERENCES users ON DELETE CASCADE;
ALTER TABLE auth_sessions ADD FOREIGN KEY ("user") REFERENCES users ON DELETE CASCADE;
ALTER TABLE auth_tokens ADD FOREIGN KEY ("user") REFERENCES users ON DELETE CASCADE;
ALTER TABLE auth_links ADD FOREIGN KEY ("user") REFERENCES users ON DELETE CASCADE;
```

Then deleting the account deletes everything that signs in as it, whichever code deletes it: its passkeys, browser sessions, sign-in links, and agents' codes, access tokens, and refresh tokens. An agent refreshing its token at that moment cannot keep it.

[`database.check()`](/database#check) verifies these keys: each from the table's `user` column to your users table's `id`, cascading deletes, validated and enforced. It needs to know which table is your users table, so create `Auth` with the database before checking, for example by importing your auth module in the migration script; until then, `check` reports that it needs `Auth`.

```ts
await database.sql`
	DELETE FROM ${database.users} WHERE ${database.users.columns.id} = ${session.user}
`;
```

The tables are available on your database by name, for what Auth has no method for, such as how many passkeys every account has:

```ts
const { auth_credentials } = database;

const counts = await database.sql`
	SELECT ${auth_credentials.columns.user}, count(*)::int AS passkeys
	FROM ${auth_credentials} GROUP BY ${auth_credentials.columns.user}
`;
```

Challenges are taken with one `DELETE ... RETURNING`, so each is used once even across instances, and credential updates match the previous record before saving. Expired challenges, sessions, sign-in links, and rate-limit buckets are deleted periodically as new ones are written.

## Rate limiting

Auth limits sign-in for you, per client, in the `rate_limits` table. The limits are fixed, since they protect Auth's own storage: the accounts it creates and the sign-in challenges it keeps.

| Request             | Limit per client |
| ------------------- | ---------------- |
| Registration        | 5 per 10 minutes |
| Login               | 20 per minute    |
| Adding a passkey    | 5 per 10 minutes |
| Sign-in link        | Counts as login  |
| Agent authorization | 30 per minute    |
| Agent tokens        | 60 per minute    |

A client is its trusted IP, with IPv6 grouped by `/64`, from [`app.fetch(request, { ip })`](/app#client-ip). A ceremony makes two requests: options and verification have separate budgets. Registration options validate application fields, within a bounded 128 KB body, before the limit, so field errors do not spend signup attempts. Other admission checks run before parsing; all run before challenge writes. Logout is never limited. Every worker shares the database, so a fresh instance does not receive a fresh budget. Missing identity or unavailable storage throws to your app; it never skips the limit.

Each browser can have 10 sign-in ceremonies outstanding; when they are used up, its new ceremonies are refused until some expire, two minutes after they start. There is no cap across browsers, which anyone with enough addresses could fill to lock everyone out; the per-IP limits bound each network instead. Floods from many addresses belong at your hosting edge. Use [`Limiter`](/middleware#rate-limiting) to limit your own routes.

## Options

`Auth.Options` describes the complete configuration. `secret`, `origin`, `database`, and `users` are shown [above](#create); these remaining options customize normal application behavior:

| Option     | Default    | Purpose                                           |
| ---------- | ---------- | ------------------------------------------------- |
| `page`     | `/login`   | Your authentication page; failures redirect here. |
| `redirect` | `/`        | Destination after registration or login.          |
| `idle`     | Seven days | Time a session lasts unused, in milliseconds.     |
| `lifetime` | 30 days    | Time from sign-in a session lasts, at most.       |
| `consent`  | `/connect` | Page where users approve [agents](#agents).       |
| `fetch`    | Node, Bun  | Downloads [agents'](#agents) documents.           |

`page`, `redirect`, and `consent` must be local paths of the app's own, such as `/login`, without a query or a trailing slash, and `page` cannot be one of Auth's endpoints: a path written in the options that is not one is a type error. `app.use(auth)` mounts the endpoints at fixed paths: `/auth/register`, `/auth/login`, `/auth/logout`, `/auth/passkey`, `/auth/confirm`, and `/auth/link`, with the passkey options endpoints and browser module under `/_passkey/`. The relying-party name shown by the browser comes from your origin's hostname.

Validation failures mark the affected fields. Expired or browser-mismatched form bootstraps return 410 and ask the user to reload. Failures the client caused, such as an expired challenge, an invalid passkey, or an account that already exists, return to the form with a generic message, with guidance to log in if registration already completed. Anything else, such as an unavailable database, is thrown to your app like an error from your own handler. Auth doesn't log. Rate-limit denials include a retry hint, and the client waits before retrying.

## Agents

Agents connect to the app's [MCP endpoint](/agents) and act as a user. The user signs in and approves the agent with their passkey in the browser; the agent receives OAuth tokens—never the passkey or a session cookie—and `c.session()` returns that user's session in tool calls.

### Consent page

Pass `auth` to the [MCP endpoint](/agents#sign-in) and create the consent page (`/connect` by default, configurable via `consent`):

```tsx
const connect = Route.get("/connect").use(
	auth.guard(async (c) => {
		const request = await auth.consent(c);
		if (!request) return c.text("This request expired. Connect again.", 400);

		return (
			<>
				<h1>Connect {request.client.name}?</h1>
				<p>
					Published by {new URL(request.client.id).origin}. It will be able to
					do anything you can do in this app. You will return to{" "}
					{request.returns}.
				</p>
				<request.Form />
			</>
		);
	}),
);

app.use(new Mcp({ auth }), connect);
```

- `request.Form` renders Allow and Deny buttons. Allow requires the signed-in user's passkey (except for an [app directory reviewer](#app-directory-review)), so scripts driving a browser cannot self-approve; Deny needs no passkey. Pass custom `children` where the submit button allows and a deny button uses `formaction="/oauth/deny"`.
- `request.client.name` is self-reported and unverified—show `new URL(request.client.id).origin`, `request.returns`, and what access the agent gets. `auth.consent(c)` sets headers preventing framing.

Mounting `new Mcp({ auth })` exposes an OAuth 2.1 authorization server (apps without an `Mcp` using `auth` have none of these):

| Endpoint                                    | Purpose                                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `/.well-known/oauth-authorization-server`   | Metadata agents discover the endpoints with                                              |
| `/oauth/authorize`                          | Signs the user in if needed, then shows your `consent` page                              |
| `/oauth/approve`                            | Allows the agent, confirmed with the user's passkey                                      |
| `/_passkey/options/approve`                 | Starts the passkey prompt that confirms allowing the agent                               |
| `/oauth/deny`                               | Denies the agent                                                                         |
| `/oauth/token`                              | Exchanges codes for tokens, and refreshes them                                           |
| `/.well-known/oauth-protected-resource/mcp` | Metadata naming the MCP endpoint's authorization server, served by `Mcp` at its own path |

### Client metadata documents

An agent's client ID is the HTTPS URL of its [client ID metadata document](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#client-id-metadata-documents), downloaded on connect with no redirects, a 5 KB cap, and SSRF checks that block private and special-use addresses at connection time. Node.js and Bun perform this check directly; in other runtimes (such as Cloudflare Workers), pass `fetch` to `Auth` where the platform blocks private addresses—otherwise mounting `new Mcp({ auth })` throws.

A client ID and document are accepted when:

- `client_id` is a canonical `https` URL with a path (no credentials or fragment) matching the fetched URL; `client_name` is trimmed to 100 characters (or falls back to the host);
- `redirect_uris` has at least one URI (`https`, loopback `http` on any port, or a custom app scheme—never `javascript:`, `data:`, `file:`, `blob:`, `vbscript:`, or `about:`);
- the client is public: `token_endpoint_auth_method` allows `none`, `grant_types` allows `authorization_code`, and `response_types` allows `code` (token requests that authenticate a client are refused).

If an agent publishes no document and asks for a client ID, host one yourself (for example at `https://example.com/clients/agent.json`) using the callback URI from the agent's documentation:

```json
{
	"client_id": "https://example.com/clients/agent.json",
	"client_name": "Agent",
	"redirect_uris": ["https://agent.example/oauth/callback"],
	"token_endpoint_auth_method": "none"
}
```

When `new URL(request.client.id).origin` is your own origin, show `request.returns` as the publisher on the consent page instead of your app's origin.

- **Download limits & caching** — per-IP authorization is [rate limited](#rate-limiting); document fetches are capped at 10/min per IP per host, 300/min per host total, and 16 concurrent per instance (2 per IP). In-flight fetches are deduplicated, valid documents cache for 5 minutes (invalid for 1 minute), and transient failures (timeout, 5xx, 429) fall back to a document fetched within the last hour while 404/invalid responses evict immediately. Authorization errors render a 400 page rather than redirecting.
- **Tokens & PKCE** — requests require S256 PKCE, no `scope`, and a `resource` matching a mounted MCP endpoint on this `auth`. An agent may leave `resource` out when only one endpoint is mounted, and when it exchanges a code or refresh token, which keep the endpoint the user approved. Codes last 1 minute (single-use), access tokens 1 hour, and rotating refresh tokens up to 30 days from approval. Reusing a code or refresh token revokes the entire token family. Tokens are resource-bound and stored as SHA-256 hashes.

### Connected agents

`auth.agents(c)` lists the signed-in user's connected agents and `auth.disconnect(c, id)` revokes one (both throw if signed out):

```tsx
const agents = await auth.agents(c);

<ul>
	{agents.map((agent) => (
		<li>
			{agent.name}, connected {new Date(agent.connected).toLocaleDateString()}
			<disconnect.Form>
				<input type="hidden" name="client" value={agent.id} />
				<button>Disconnect</button>
			</disconnect.Form>
		</li>
	))}
</ul>;

// in the route the form posts to
await auth.disconnect(c, result.data.client);
```

| Property    | What it is                                                                         |
| ----------- | ---------------------------------------------------------------------------------- |
| `id`        | The agent's client ID, which `disconnect` takes                                    |
| `name`      | The name it gave itself when the user approved it, not verified                    |
| `connected` | When the user approved it, in milliseconds                                         |
| `expires`   | When the connection ends and the user connects it again, 30 days after `connected` |

Agents appear once they exchange their code for tokens (listed once by latest approval). Always revoke via `auth.disconnect(c, id)` rather than deleting from `auth_tokens` directly, so concurrent refreshes cannot slip through. Logging out does not disconnect agents; agent authorization and token requests are [rate limited](#rate-limiting).

### App directory review

An app directory, such as ChatGPT's, reviews an app by connecting to it with a sample account, which its reviewers sign in to without a passkey. Sign them in yourself, then call `auth.login` with `passkey: false`, and Allow on the consent page approves without one:

```ts
await auth.login(c, reviewer, { passkey: false });
```

Only that session allows without a passkey, and only while the account has none: once it has a passkey, Allow asks for it. A script or agent driving that session's browser can approve an agent for the account, so keep it a sample account, with no real data and no way to reach real users, and [limit](/middleware#rate-limiting) the sign-in you make for it.

## Deployment

Use HTTPS and browsers with native WebAuthn JSON support. JavaScript is required. Passkey forms load an external same-origin module; nonce-based content security policies can pass `auth.forms(c, { nonce })`.

Every instance must use the same database and signing secrets. Set up network overload protection at your edge.

Auth operations enforce the configured origin: on another host, `c.session()` returns `null`, signing in or out and preparing forms throw, and Auth's endpoints answer 421. Generated POST routes also require a same-origin `Sec-Fetch-Site` or matching `Origin`, even with `App` CSRF protection disabled. Cookies are host-wide, so use one authentication system per hostname. There is no self-service recovery, such as by email.

A passkey signs with the post-quantum ML-DSA (65, then 44) when the authenticator makes one and the runtime's Web Crypto verifies it, otherwise with ES256. Most authenticators make ES256 today. An account's existing passkeys keep their algorithm, which a listed passkey's [`algorithm`](#add-a-passkey) names; to move one, add a new passkey and remove the old.
