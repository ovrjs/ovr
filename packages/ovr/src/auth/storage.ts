import { Database, Postgres } from "../database/index.js";
import { Schema } from "../schema/index.js";
import { Table } from "../table/index.js";
import { Codec, Time } from "../util/index.js";
import type { Auth } from "./index.js";
import { Issue } from "./issue.js";

/**
 * A value, or a promise of it, from storage.
 *
 * @template T Value
 */
type Result<T> = T | Promise<T>;

export namespace Storage {
	/** Server-side state for one WebAuthn ceremony. */
	export interface Challenge {
		readonly challenge: string;
		readonly browser: string;
		readonly method: "register" | "login";
		readonly action: string;
		readonly origin: string;
		readonly expiration: number;
		readonly user?: string;
		/** SHA-256 base64url digest binding validated registration fields to the provider label. */
		readonly fields?: string;
	}

	/** Single-use challenges shared by all instances. */
	export interface Challenges {
		/** Store until expiration. Return false when capacity is exhausted. */
		set(id: string, challenge: Challenge): Result<void | boolean>;
		/** Atomically return and delete an entry; concurrent calls have one winner. */
		take(id: string): Result<Challenge | null | undefined>;
	}

	/** A stored session, with the time it started for its lifetime. */
	export interface Session extends Auth.Session {
		/** Sign-in time in milliseconds. */
		readonly started: number;
		/** `false` when its user allows an agent without a passkey, see `auth.login` */
		readonly passkey: boolean;
	}

	/** Revocable sessions shared by all instances. */
	export interface Sessions {
		/** Store a session, only while the passkey that starts it, if one does, is still there. */
		set(id: string, session: Session, credential?: string): Result<void>;
		/** Return a session, or nothing if it has expired or been revoked. */
		get(id: string): Result<Session | null | undefined>;
		/** Move a session's expiration later, never earlier. */
		renew(id: string, expiration: number): Result<void>;
		delete(id: string): Result<void>;
	}

	/** OAuth client registered by an agent. */
	/** OAuth authorization code or token, stored by its hash. */
	export interface Token {
		readonly kind: "code" | "access" | "refresh";
		readonly user: string;
		readonly client: string;
		/** Name the agent gave itself when the user approved it */
		readonly name: string;
		readonly resource: string;
		readonly scope: string;
		readonly expiration: number;
		readonly redirect?: string;
		readonly challenge?: string;
		/** Hash of the code the token descends from, defaults to its own */
		readonly family?: string;
	}

	/** A stored passkey */
	export type Credential = Schema.Infer<typeof Storage.credentials>;

	/** Credential lookup and compare-and-swap updates. */
	export interface Credentials {
		get(id: string): Result<Credential | null | undefined>;
		/** IDs of the user's credentials */
		list(user: string): Result<readonly string[]>;
		/** Save `credential` only if the record still matches `previous`. */
		update(credential: Credential, previous: Credential): Result<boolean>;
	}
}

/** An exchange refused after it started writing, rolled back. */
class Refused extends Error {}

/** Authentication persistence in the application's Postgres database. */
export class Storage {
	/** Registered passkeys. */
	static readonly credentials = new Table("auth_credentials", {
		id: Schema.string(),
		user: Schema.string(),
		publicKey: Schema.string(),
		counter: Schema.number().int(),
		eligible: Schema.boolean(),
		backedUp: Schema.boolean(),
		// what tells an account's passkeys apart
		created: Schema.number().int(),
		origin: Schema.string(),
		name: Schema.string().nullable(),
	});

	/** One-time sign-in links, by the hash of their token. */
	static readonly links = new Table("auth_links", {
		id: Schema.string(),
		user: Schema.string(),
		origin: Schema.string(),
		expiration: Schema.number().int(),
	});

	/** Revocable sessions. */
	static readonly sessions = new Table("auth_sessions", {
		id: Schema.string(),
		user: Schema.string(),
		expiration: Schema.number().int(),
		started: Schema.number().int(),
		passkey: Schema.boolean(),
	});

	/** Outstanding WebAuthn ceremonies. */
	static readonly challenges = new Table("auth_challenges", {
		id: Schema.string(),
		challenge: Schema.string(),
		browser: Schema.string(),
		method: Schema.enum(["register", "login"]),
		action: Schema.string(),
		origin: Schema.string(),
		expiration: Schema.number().int(),
		user: Schema.string().nullable(),
		fields: Schema.string().nullable(),
	});

	/** Authorization codes, access tokens, and refresh tokens, by hash. */
	static readonly tokens = new Table("auth_tokens", {
		id: Schema.string(),
		// a used code or refresh token is kept as "spent" to detect replays
		kind: Schema.enum(["code", "access", "refresh", "spent"]),
		user: Schema.string(),
		client: Schema.string(),
		name: Schema.string(),
		resource: Schema.string(),
		scope: Schema.string(),
		redirect: Schema.string().nullable(),
		challenge: Schema.string().nullable(),
		family: Schema.string(),
		expiration: Schema.number().int(),
	});

	/**
	 * Migrations creating Auth's tables, by version. A version never changes,
	 * so its checksum stays valid; later changes ship as new versions.
	 * `database.migrate` applies them for a database with `Auth.tables`. User IDs
	 * are text, so they hold any ID `auth.login` accepts.
	 */
	static readonly #migrations = [
		{
			id: "auth:1",
			sql: `CREATE TABLE auth_credentials (
	id text PRIMARY KEY,
	"user" text NOT NULL,
	"publicKey" text NOT NULL,
	counter bigint NOT NULL,
	eligible boolean NOT NULL,
	"backedUp" boolean NOT NULL,
	created bigint NOT NULL,
	origin text NOT NULL,
	name text
);
CREATE INDEX auth_credentials_user ON auth_credentials ("user");

CREATE TABLE auth_sessions (
	id text PRIMARY KEY,
	"user" text NOT NULL,
	started bigint NOT NULL,
	expiration bigint NOT NULL,
	passkey boolean NOT NULL
);
CREATE INDEX auth_sessions_user ON auth_sessions ("user");
CREATE INDEX auth_sessions_expiration ON auth_sessions (expiration);

CREATE TABLE auth_challenges (
	id text PRIMARY KEY,
	challenge text NOT NULL,
	browser text NOT NULL,
	method text NOT NULL,
	action text NOT NULL,
	origin text NOT NULL,
	expiration bigint NOT NULL,
	"user" text,
	fields text
);
CREATE INDEX auth_challenges_expiration ON auth_challenges (expiration);
CREATE INDEX auth_challenges_browser ON auth_challenges (browser, expiration);

CREATE TABLE auth_tokens (
	id text PRIMARY KEY,
	kind text NOT NULL,
	"user" text NOT NULL,
	client text NOT NULL,
	name text NOT NULL,
	resource text NOT NULL,
	scope text NOT NULL,
	redirect text,
	challenge text,
	family text NOT NULL,
	expiration bigint NOT NULL
);
CREATE INDEX auth_tokens_family ON auth_tokens (family);
CREATE INDEX auth_tokens_user ON auth_tokens ("user");
CREATE INDEX auth_tokens_expiration ON auth_tokens (expiration);

CREATE TABLE auth_links (
	id text PRIMARY KEY,
	"user" text NOT NULL,
	origin text NOT NULL,
	expiration bigint NOT NULL
);
CREATE INDEX auth_links_user ON auth_links ("user");
CREATE INDEX auth_links_expiration ON auth_links (expiration);`,
		},
	] as const;

	/** Tables whose rows belong to a user, and must reference the users table. */
	static readonly owners = [
		Storage.credentials,
		Storage.sessions,
		Storage.tokens,
		Storage.links,
	] as const;

	static {
		for (const table of [...Storage.owners, Storage.challenges])
			Postgres.owned.set(table, Storage.#migrations);

		// deleting an account deletes what signs in as it, `database.check` verifies it
		for (const table of Storage.owners)
			Postgres.referenced.set(table, { column: "user", by: "Auth" });
	}

	/**
	 * Outstanding ceremonies for one browser. There is no cap across browsers:
	 * cookies are free to mint, so any cap shared by all of them is one
	 * attacker's to fill, and the per-IP limit already bounds each network.
	 */
	static readonly #capacity = 10;

	/** One store per database, so instances share pruning. */
	static readonly #stores = new WeakMap<Database, Storage>();

	/** Database containing the authentication tables */
	readonly #db: Database;

	/** When expired rows were last deleted, in milliseconds */
	#pruned = 0;

	/**
	 * @param db Database containing the authentication tables
	 */
	constructor(db: Database) {
		this.#db = db;
	}

	/**
	 * @param db Database containing the authentication tables
	 * @returns The database's store
	 */
	static of(db: Database) {
		return Storage.#stores.getOrInsertComputed(db, () => new Storage(db));
	}

	/** Remove expired sessions and challenges, at most once a minute. */
	async #prune() {
		const now = Date.now();

		// either direction, so a clock moving back cannot stop pruning
		if (Math.abs(now - this.#pruned) < Time.minute) return;

		this.#pruned = now;
		const { sql } = this.#db;
		// a row a request holds is left for the next time, so this never waits
		// for one while it holds others, such as for an account being deleted
		const expired = (table: Table<string, any>) =>
			sql`DELETE FROM ${table} WHERE id IN (
				SELECT id FROM ${table} WHERE expiration <= ${now} FOR UPDATE SKIP LOCKED
			)`;

		// one statement, so a request waits for one, and not for each table's
		await sql`
			WITH challenges AS (${expired(Storage.challenges)}),
				${this.#oauth ? sql`tokens AS (${expired(Storage.tokens)}),` : sql``}
				links AS (${expired(Storage.links)})
			${expired(Storage.sessions)}
		`;
	}

	/** OAuth tables are in use, so their rows are pruned too */
	#oauth = false;

	/**
	 * @param token Code or token
	 * @returns SHA-256 hash to store it by
	 */
	static async hash(token: string) {
		return Codec.Base64Url.encode(
			new Uint8Array(
				await crypto.subtle.digest("SHA-256", Codec.encode(token)),
			),
		);
	}

	/** Agents' codes and tokens, stored by their hashes */
	readonly tokens = {
		/**
		 * @param token Code or token, stored by its hash
		 * @param row Token data
		 * @param credential ID of the passkey that allowed it, if one did
		 */
		set: async (token: string, row: Storage.Token, credential?: string) => {
			this.#oauth = true;
			await this.#prune();
			await this.#confirmed(row.user, credential, (sql) =>
				this.#insert(sql, token, row),
			);
		},
		/**
		 * Uses a code or refresh token once, in one transaction with the tokens
		 * it is exchanged for. Replaying a used one revokes its whole family.
		 *
		 * @param token Code or refresh token
		 * @param kind Kind of token
		 * @param exchange Checks the unexpired token, returns the tokens to issue in its family, or `undefined` to refuse
		 * @returns `true` if the tokens were issued
		 */
		exchange: async (
			token: string,
			kind: "code" | "refresh",
			exchange: (
				row: Storage.Token,
			) => Promise<Record<string, Storage.Token> | undefined>,
		) => {
			this.#oauth = true;
			await this.#prune();
			const id = await Storage.hash(token);

			return this.#db
				.sql(async (t) => {
					const select = () =>
						t.sql`SELECT * FROM ${Storage.tokens} WHERE id = ${id}`.parse(
							Storage.tokens,
						);
					const [found] = await select();
					if (!found) return false;

					// one exchange per user at a time, so a replay or a disconnection
					// waits for tokens being issued, and its snapshot, taken after the
					// lock, includes them
					await Storage.#lock(t.sql, Storage.tokens, found.user);
					if (!(await this.#account(t.sql, found.user))) return false;

					// read again under the lock, an exchange before it may have used it
					const [row] = await select();
					if (!row) return false;

					if (row.kind !== kind) {
						// stolen and used by someone else, so neither party keeps access
						if (row.kind === "spent")
							await t.sql`DELETE FROM ${Storage.tokens} WHERE family = ${row.family}`;
						return false;
					}

					const used = Storage.#token([row]);
					const issued = used && (await exchange(used));
					if (!issued) return false;

					for (const [value, issue] of Object.entries(issued))
						await this.#insert(t.sql, value, { ...issue, family: row.family });

					// kept as long as what it was exchanged for, so replaying it later
					// still finds the family and revokes it
					const until = Math.max(
						row.expiration,
						...Object.values(issued).map((issue) => issue.expiration),
					);
					const spent = await t.sql`
						UPDATE ${Storage.tokens} SET kind = 'spent', expiration = ${until}
						WHERE id = ${id} AND kind = ${kind}
						RETURNING id
					`;
					// deleted meanwhile, outside Auth, so nothing is issued
					if (!spent.length) throw new Refused();

					return true;
				})
				.catch((error: unknown) => {
					if (
						error instanceof Refused ||
						// the account was deleted meanwhile, its tokens cascade with it
						Database.code(error) === "23503"
					)
						return false;
					throw error;
				});
		},
		/**
		 * @param user User ID
		 * @returns The agents the user has connected, each by its latest
		 * connection: a refresh token lasts as long as its connection does
		 */
		agents: async (user: string) => {
			const { columns } = Storage.tokens;
			return this.#db.sql`
				SELECT DISTINCT ON (${columns.client}) ${columns.client}, ${columns.name}, ${columns.expiration}
				FROM ${Storage.tokens}
				WHERE ${columns.user} = ${user} AND ${columns.kind} = 'refresh' AND ${columns.expiration} > ${Date.now()}
				ORDER BY ${columns.client}, ${columns.expiration} DESC
			`.parse(
				Schema.object({
					client: Schema.string(),
					name: Schema.string(),
					expiration: Schema.number().int(),
				}),
			);
		},
		/**
		 * Disconnect one of a user's agents: its codes, access tokens, and
		 * refresh tokens, including ones an exchange is issuing at the same time.
		 *
		 * @param user User ID
		 * @param client Agent's client ID
		 */
		revoke: async (user: string, client: string) => {
			await this.#db.sql(async (t) => {
				// waits for an exchange issuing this user's tokens, so the delete sees them
				await Storage.#lock(t.sql, Storage.tokens, user);
				await this.#account(t.sql, user);
				const { columns } = Storage.tokens;
				await t.sql`DELETE FROM ${Storage.tokens} WHERE ${columns.user} = ${user} AND ${columns.client} = ${client}`;
			});
		},
		/**
		 * @param id Hash of the access token
		 * @returns The unexpired token
		 */
		get: async (id: string) =>
			Storage.#token(
				await this.#db
					.sql`SELECT * FROM ${Storage.tokens} WHERE id = ${id} AND kind = 'access'`.parse(
					Storage.tokens,
				),
			),
	};

	/**
	 * Lock the account's row before any of its tokens, the order deleting the
	 * account takes them in, so the two wait for each other instead of
	 * deadlocking, whenever the foreign key is checked. The users table is the
	 * one `new Auth()` registered for this database.
	 *
	 * @param sql Transaction's SQL tag
	 * @param user User ID
	 * @returns `false` when the account no longer exists
	 */
	async #account(sql: Database.Tag, user: string) {
		const users = Postgres.references.get(this.#db)?.get(Storage.tokens);
		if (!users) return true;

		const rows =
			await sql`SELECT 1 FROM ${users} WHERE ${users.columns.id} = ${user} FOR KEY SHARE`;

		return rows.length > 0;
	}

	/**
	 * Serialize writing a table's rows for one key, until the transaction ends.
	 *
	 * @param sql Transaction's SQL tag
	 * @param table Table written to
	 * @param key What the rows are for, such as a user ID
	 */
	static async #lock(
		sql: Database.Tag,
		table: Table<string, any>,
		key: string,
	) {
		await sql`SELECT pg_advisory_xact_lock(hashtext(${table.name}), hashtext(${key}))`;
	}

	/**
	 * Write what a passkey allows only while it is still there. Removing one
	 * ends the user's sessions and agents, so one it verified just before is
	 * either among them, or refused.
	 *
	 * @param user User ID
	 * @param credential Passkey's ID, `undefined` for what needs none
	 * @param write Writes the rows
	 * @throws {Issue} When the passkey was removed
	 */
	async #confirmed(
		user: string,
		credential: string | undefined,
		write: (sql: Database.Tag) => Promise<unknown>,
	) {
		if (credential === undefined) return write(this.#db.sql);

		await this.#db.sql(async (t) => {
			// waits for a removal, which holds the same lock
			await Storage.#lock(t.sql, Storage.credentials, user);
			const rows =
				await t.sql`SELECT 1 FROM ${Storage.credentials} WHERE id = ${credential}`;
			if (!rows.length) throw new Issue("credential");
			await write(t.sql);
		});
	}

	/**
	 * @param sql SQL tag to insert with
	 * @param token Code or token, stored by its hash
	 * @param row Token data
	 */
	async #insert(sql: Database.Tag, token: string, row: Storage.Token) {
		const id = await Storage.hash(token);
		await sql`INSERT INTO ${Storage.tokens} ${sql.values(Storage.tokens, {
			redirect: null,
			challenge: null,
			...row,
			family: row.family ?? id,
			id,
		})}`;
	}

	/**
	 * @param rows Token rows
	 * @returns The first row unless it has expired
	 */
	static #token([row]: Table.Row<(typeof Storage.tokens)["shape"]>[]) {
		if (!row || row.expiration <= Date.now()) return;
		// a spent token is never returned, its kind is checked first
		return Storage.#present(row) as Storage.Token;
	}

	/**
	 * @param row Stored row
	 * @returns The row without its null columns, which records leave out
	 */
	static #present(row: object) {
		return Object.fromEntries(
			Object.entries(row).filter(([, value]) => value !== null),
		);
	}

	/** Passkey ceremonies in progress, each used once */
	readonly challenges: Storage.Challenges = {
		set: async (id, challenge) => {
			await this.#prune();

			const table = Storage.challenges;
			const now = Date.now();

			return this.#db.sql(async (t) => {
				// one writer at a time for each browser, so its concurrent requests
				// cannot share the last slot; the insert's snapshot is taken after the lock
				await Storage.#lock(t.sql, table, challenge.browser);

				const rows = await t.sql`
					INSERT INTO ${table} (id, challenge, browser, method, action, origin, expiration, "user", fields)
					SELECT ${id}, ${challenge.challenge}, ${challenge.browser}, ${challenge.method},
						${challenge.action}, ${challenge.origin}, ${challenge.expiration}::bigint,
						${challenge.user ?? null}, ${challenge.fields ?? null}
					WHERE (
						SELECT count(*) FROM ${table} WHERE browser = ${challenge.browser} AND expiration > ${now}
					) < ${Storage.#capacity}
					RETURNING id
				`;

				return rows.length === 1;
			});
		},
		take: async (id) => {
			const [row] = await this.#db
				.sql`DELETE FROM ${Storage.challenges} WHERE id = ${id} RETURNING *`.parse(
				Storage.challenges,
			);

			if (!row) return;

			const { id: _, ...challenge } = row;

			return Storage.#present(challenge) as Storage.Challenge;
		},
	};

	/** Browser sessions */
	readonly sessions: Storage.Sessions = {
		set: async (_, session, credential) => {
			await this.#prune();
			await this.#confirmed(
				session.user,
				credential,
				(sql) =>
					sql`INSERT INTO ${Storage.sessions} ${sql.values(Storage.sessions, session)}`,
			);
		},
		get: async (id) =>
			(
				await this.#db
					.sql`SELECT * FROM ${Storage.sessions} WHERE id = ${id} AND expiration > ${Date.now()}`.parse(
					Storage.sessions,
				)
			)[0],
		renew: async (id, expiration) => {
			const { columns } = Storage.sessions;
			await this.#db.sql`
				UPDATE ${Storage.sessions} SET ${this.#db.sql.set(Storage.sessions, { expiration })}
				WHERE ${columns.id} = ${id} AND ${columns.expiration} < ${expiration}
			`;
		},
		delete: async (id) => {
			await this.#db.sql`DELETE FROM ${Storage.sessions} WHERE id = ${id}`;
		},
	};

	/** Passkeys, as ceremonies read and update them */
	readonly credentials: Storage.Credentials = {
		get: async (id) =>
			(
				await this.#db
					.sql`SELECT * FROM ${Storage.credentials} WHERE id = ${id}`.parse(
					Storage.credentials,
				)
			)[0],
		list: async (user) => {
			const { columns } = Storage.credentials;
			const rows = await this.#db
				.sql`SELECT ${columns.id} FROM ${Storage.credentials} WHERE ${columns.user} = ${user}`.parse(
				Schema.object({ id: Schema.string() }),
			);
			return rows.map((row) => row.id);
		},
		update: async (credential, previous) => {
			const { columns } = Storage.credentials;
			const rows = await this.#db.sql`
				UPDATE ${Storage.credentials}
				SET ${this.#db.sql.set(Storage.credentials, {
					counter: credential.counter,
					backedUp: credential.backedUp,
				})}
				WHERE ${columns.id} = ${previous.id} AND ${columns.user} = ${previous.user}
					AND ${columns.publicKey} = ${previous.publicKey} AND ${columns.counter} = ${previous.counter}
					AND ${columns.eligible} = ${previous.eligible} AND ${columns.backedUp} = ${previous.backedUp}
				RETURNING id
			`;

			return rows.length === 1;
		},
	};

	/** A user's passkeys, to list and remove */
	readonly passkeys = {
		/**
		 * @param user User ID
		 * @returns The user's passkeys, oldest first
		 */
		list: (user: string) => {
			const { columns } = Storage.credentials;
			return this.#db.sql`
				SELECT * FROM ${Storage.credentials} WHERE ${columns.user} = ${user}
				ORDER BY ${columns.created}, ${columns.id}
			`.parse(Storage.credentials);
		},
		/**
		 * Removes one of a user's passkeys, never their last: nothing else
		 * signs in as them. Their other sessions and their agents end with
		 * it, since one may be on the device it was for.
		 *
		 * @param user User ID
		 * @param id Passkey's ID
		 * @param session ID of the session that removes it, which stays
		 * @returns `true` when it was removed
		 */
		remove: (user: string, id: string, session: string) =>
			this.#db.sql(async (t) => {
				const { columns } = Storage.credentials;
				// one removal for a user at a time, so two at once cannot each
				// count the other's passkey as the one that is left
				await Storage.#lock(t.sql, Storage.credentials, user);
				const rows = await t.sql`
					DELETE FROM ${Storage.credentials}
					WHERE ${columns.id} = ${id} AND ${columns.user} = ${user}
						AND (SELECT count(*) FROM ${Storage.credentials} WHERE ${columns.user} = ${user}) > 1
					RETURNING ${columns.id}
				`;
				if (!rows.length) return false;

				const { columns: sessions } = Storage.sessions;
				await t.sql`
					DELETE FROM ${Storage.sessions}
					WHERE ${sessions.user} = ${user} AND ${sessions.id} <> ${session}
				`;
				// waits for an exchange issuing this user's tokens, so the delete
				// sees them
				await Storage.#lock(t.sql, Storage.tokens, user);
				const { columns: tokens } = Storage.tokens;
				await t.sql`DELETE FROM ${Storage.tokens} WHERE ${tokens.user} = ${user}`;
				return true;
			}),
	};

	/** Sign-in links, each used once */
	readonly links = {
		/**
		 * @param token Link's token, stored by its hash
		 * @param link Who it signs in, where, and until when
		 */
		set: async (
			token: string,
			link: { user: string; origin: string; expiration: number },
		) => {
			await this.#prune();
			await this.#db
				.sql`INSERT INTO ${Storage.links} ${this.#db.sql.values(Storage.links, { ...link, id: await Storage.hash(token) })}`;
		},
		/**
		 * Uses a link once: concurrent calls have one winner.
		 *
		 * @param token Link's token
		 * @param origin Origin it is opened at
		 * @returns The user it signs in, nothing when it is used, expired, or
		 * for another origin
		 */
		take: async (token: string, origin: string) => {
			const { columns } = Storage.links;
			const [row] = await this.#db.sql`
				DELETE FROM ${Storage.links}
				WHERE ${columns.id} = ${await Storage.hash(token)}
					AND ${columns.origin} = ${origin} AND ${columns.expiration} > ${Date.now()}
				RETURNING *
			`.parse(Storage.links);

			return row?.user;
		},
	};

	/**
	 * Create the account and its first credential in one transaction.
	 *
	 * @param create Application callback creating the account
	 * @param credential Verified credential
	 */
	register(
		create: (t: Database.Transaction, user: string) => Result<void>,
		credential: Storage.Credential,
	) {
		return this.#db.sql(async (t) => {
			await create(t, credential.user);
			await t.sql`INSERT INTO ${Storage.credentials} ${t.sql.values(Storage.credentials, credential)}`;
		});
	}
}
