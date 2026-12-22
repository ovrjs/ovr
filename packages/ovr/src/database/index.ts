import { Schema, Validation } from "../schema/index.js";
import { Column, Table } from "../table/index.js";

export namespace Database {
	/** Query capability of a pg-compatible client. */
	export interface Client {
		query(text: string, values?: unknown[]): Promise<Result>;
	}

	/** Query result of a pg-compatible client. */
	export interface Result {
		readonly rows: unknown[];

		/** Returned columns, used to decode `int8`, `numeric`, and JSON values. */
		readonly fields?: readonly Field[];
	}

	/** Returned column with its Postgres type ID. */
	export interface Field {
		readonly name: string;
		readonly dataTypeID: number;
	}

	/** pg-compatible pool; `connect` checks out one client for a transaction, `sql(fn)`. */
	export interface Pool extends Client {
		connect(): Promise<Client & { release(error?: Error | boolean): void }>;
	}

	/** SQL migration applied by `migrate`. */
	export interface Migration {
		/** Unique ID, migrations are applied in ID order. */
		readonly id: string;

		/** Trusted SQL, may contain several statements but not `BEGIN`, `COMMIT`, or `ROLLBACK`, since it runs in a transaction. */
		readonly sql: string;
	}

	/**
	 * Tables accessible by name on the database, none when names are unknown so any database is a `Database`.
	 *
	 * @template T Tables of the database
	 */
	export type Tables<T extends readonly Table.Any[]> =
		string extends T[number]["name"]
			? {}
			: { readonly [K in T[number] as K["name"]]: K };

	/** Names used by database members, tables cannot use them. */
	export type Reserved = "sql" | "migrate" | "check";

	/**
	 * Tables with reserved names, or a name another table has, are rejected.
	 *
	 * @template T Tables to check
	 */
	export type Valid<T extends readonly Table.Any[]> = {
		readonly [I in keyof T]: T[I] extends { name: Reserved }
			? never
			: string extends T[I]["name"]
				? T[I]
				: T[I]["name"] extends {
							[J in keyof T]: J extends I ? never : T[J]["name"];
					  }[number]
					? never
					: T[I];
	};

	/**
	 * A query, from `database.sql`: a lazy promise of its rows. It runs once,
	 * the first time it is awaited, and never when it is nested in another
	 * query. The type of a function that returns one:
	 *
	 * ```ts
	 * const userOf = (id: string): Database.Query<User> => database.sql`...`;
	 * ```
	 *
	 * @template Row Row type
	 */
	export interface Query<Row = unknown> extends Promise<Row[]> {
		/**
		 * Parse each returned row with a schema, throwing the issues if any
		 * fail. The query still runs once, however many queries `parse` returns.
		 *
		 * @template O Row type
		 * @param schema Row schema, for example a table
		 * @returns Query returning parsed rows
		 */
		parse<O>(schema: Schema<O>): Query<O>;

		/** @returns Query text and parameter values */
		toQuery(): { text: string; values: unknown[] };
	}

	/** SQL template tag and helpers bound to a pool or transaction. */
	export interface Tag {
		/**
		 * Build a query, run when awaited.
		 *
		 * Tables and columns become quoted identifiers, nested fragments are
		 * inlined, and every other value becomes a bound parameter.
		 */
		(strings: TemplateStringsArray, ...values: unknown[]): Query;

		/**
		 * Validate rows and build the `(columns) VALUES (...)` of an insert.
		 * Omitted columns use their SQL default.
		 *
		 * @template T Table to insert into
		 * @param table Table to insert into
		 * @param rows One row or several, an empty list throws
		 * @returns Columns and values
		 */
		values<T extends Table.Any>(
			table: T,
			rows: Insert<T> | readonly Insert<T>[],
		): Query;

		/**
		 * Validate values and build the assignments of an update.
		 *
		 * @template T Table to update
		 * @param table Table to update
		 * @param values Columns to change
		 * @returns Assignments
		 */
		set<T extends Table.Any>(table: T, values: Update<T>): Query;
	}

	/**
	 * Insert values of a table.
	 *
	 * @template T Table
	 */
	export type Insert<T extends Table.Any> =
		T extends Table<string, infer S, infer O> ? Table.Insert<S, O> : never;

	/**
	 * Update values of a table.
	 *
	 * @template T Table
	 */
	export type Update<T extends Table.Any> =
		T extends Table<string, infer S, any> ? Table.Update<S> : never;

	/** Scope passed to `database.sql(fn)`. */
	export interface Transaction {
		/** SQL tag that runs in the transaction. */
		readonly sql: Tag;
	}
}

/** Identifier quoting shared by `Sql` and `Database`, not exported. */
class Identifier {
	/**
	 * @param name Identifier
	 * @returns Quoted identifier
	 */
	static quote(name: string) {
		// an empty name or a NUL in one is a type error, see `Table.Identifier`
		return `"${name.replaceAll('"', '""')}"`;
	}

	/**
	 * @param table Table
	 * @returns Quoted, schema-qualified table name
	 */
	static table(table: Table.Any) {
		return (
			(table.options.schema
				? `${Identifier.quote(table.options.schema)}.`
				: "") + Identifier.quote(table.name)
		);
	}
}

/** Converts one driver value. */
type Convert = (value: unknown) => unknown;

/**
 * SQL fragment, a lazy promise that runs once on its client when awaited.
 *
 * @template Row Row type
 */
export class Sql<Row = unknown> implements Database.Query<Row> {
	/** Text segments surrounding the values. */
	readonly #strings: readonly string[];

	/** Interpolated values. */
	readonly #values: readonly unknown[];

	/** Client used when awaited. */
	readonly #client: Database.Client;

	/** Schema validating each returned row. */
	readonly #schema: Schema<Row> | undefined;

	/** Query result, shared with the fragments `parse` returns so the query runs once. */
	readonly #execution: { result?: Promise<Database.Result> };

	/** Validated rows, started by the first `then`, `catch`, or `finally`. */
	#result?: Promise<Row[]>;

	/** Named in `Object.prototype.toString`, as a promise is */
	readonly [Symbol.toStringTag] = "Sql";

	/**
	 * @param strings Text segments, one more than values
	 * @param values Interpolated values
	 * @param client Client used when awaited
	 * @param schema Schema validating each returned row
	 * @param execution Query result shared with the source fragment
	 */
	constructor(
		strings: readonly string[],
		values: readonly unknown[],
		client: Database.Client,
		schema?: Schema<Row>,
		execution: { result?: Promise<Database.Result> } = {},
	) {
		this.#strings = strings;
		this.#values = values;
		this.#client = client;
		this.#schema = schema;
		this.#execution = execution;
	}

	/**
	 * Parse each returned row with a schema, throwing the issues if any fail.
	 * The query still runs once, however many fragments `parse` returns.
	 *
	 * @template O Row type
	 * @param schema Row schema, for example a table
	 * @returns Fragment returning parsed rows
	 */
	parse<O>(schema: Schema<O>): Database.Query<O> {
		return new Sql<O>(
			this.#strings,
			this.#values,
			this.#client,
			schema,
			this.#execution,
		);
	}

	/**
	 * Compile to parameterized text.
	 *
	 * @returns Query text and parameter values
	 */
	toQuery() {
		const values: unknown[] = [];

		return { text: this.#build(values), values };
	}

	/**
	 * Run the query once, the first time the result is requested.
	 *
	 * @template A Result of `resolve`
	 * @template B Result of `reject`
	 * @param resolve Receives the rows
	 * @param reject Receives the query or validation error
	 * @returns Promise of the callback result
	 */
	then<A = Row[], B = never>(
		resolve?: ((rows: Row[]) => A | PromiseLike<A>) | null,
		reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
	) {
		return (this.#result ??= this.#run()).then(resolve, reject);
	}

	/**
	 * @template B Result of `reject`
	 * @param reject Receives the query or validation error
	 * @returns Promise of the rows or the callback result
	 */
	catch<B = never>(reject?: ((reason: unknown) => B | PromiseLike<B>) | null) {
		return this.then(undefined, reject);
	}

	/**
	 * @param fn Called when the query settles
	 * @returns Promise of the rows
	 */
	finally(fn?: (() => void) | null) {
		return this.then().finally(fn);
	}

	/** @returns The parsed rows, the query run once however many fragments ask */
	async #run() {
		if (!this.#execution.result) {
			const { text, values } = this.toQuery();

			this.#execution.result = this.#client.query(text, values);
		}

		const { rows, fields } = await this.#execution.result;

		if (!this.#schema) return rows as Row[];

		const base = Sql.#base(this.#schema.def);
		const decode =
			base.type === "object" && fields
				? Sql.#decoder(base.shape, fields)
				: undefined;
		const data: Row[] = [];
		const issues: Schema.Issue[] = [];

		for (let i = 0; i < rows.length; i++) {
			const result = this.#schema.parse(decode ? decode(rows[i]) : rows[i]);

			if (result.issues) {
				for (const issue of result.issues)
					issues.push(
						new Schema.Issue(issue.expected, [i, ...issue.path], issue.message),
					);
			} else data.push(result.data);
		}

		if (issues.length) throw new Schema.AggregateIssue(issues);

		return data;
	}

	/**
	 * @param values Parameter values, appended to
	 * @returns Query text using `$n` placeholders
	 */
	#build(values: unknown[]): string {
		let text = this.#strings[0]!;

		for (let i = 0; i < this.#values.length; i++) {
			const value = this.#values[i];

			text +=
				(value instanceof Sql
					? value.#build(values)
					: value instanceof Table
						? Identifier.table(value)
						: value instanceof Column
							? `${Identifier.table(value.table)}.${Identifier.quote(value.name)}`
							: `$${values.push(typeof value === "bigint" ? String(value) : value)}`) +
				this.#strings[i + 1];
		}

		return text;
	}

	/**
	 * @param def Schema definition
	 * @returns Definition that validates the input, without modifiers
	 */
	static #base(def: Schema.Def) {
		// what a preprocessor or JSON is given is not what the schema inside is
		while ("inner" in def && def.type !== "preprocess" && def.type !== "json")
			def = def.inner.def;

		return def;
	}

	/**
	 * Build the row decoder for one result, converting driver values into the
	 * types the row schema expects by each column's Postgres type.
	 *
	 * @param shape Row schema shape
	 * @param fields Returned columns
	 * @returns Decoder, or `undefined` when no column needs converting
	 */
	static #decoder(
		shape: Schema.Object.Shape,
		fields: readonly Database.Field[],
	) {
		const columns: [name: string, convert: Convert][] = [];

		for (const { name, dataTypeID } of fields) {
			if (!Object.hasOwn(shape, name)) continue;

			const def = shape[name]!.def;
			let convert: Convert | undefined;

			switch (dataTypeID) {
				case 20: // int8
				case 1700: // numeric
					convert = Sql.#number(def);
					break;
				case 1016: // int8[]
				case 1231: // numeric[]
					convert = Sql.#numbers(def);
					break;
				case 114: // json
				case 3802: // jsonb
				case 199: // json[]
				case 3807: // jsonb[]
					convert = Sql.#dates(def);
			}

			if (convert) columns.push([name, convert]);
		}

		return Sql.#keys(columns);
	}

	/**
	 * @param keys Converter for each key that needs one
	 * @returns Converter for an object, `undefined` when no key needs one
	 */
	static #keys(keys: [key: string, convert: Convert][]): Convert | undefined {
		if (!keys.length) return;

		return (value) => {
			if (value == null || typeof value !== "object" || Array.isArray(value))
				return value;

			// copied, a driver's row may be shared with other views
			const decoded: Record<string, unknown> = { ...value };

			for (let i = 0; i < keys.length; i++) {
				const entry = keys[i]!;
				const key = entry[0];
				if (Object.hasOwn(decoded, key)) decoded[key] = entry[1](decoded[key]);
			}

			return decoded;
		};
	}

	/**
	 * @param def Schema definition
	 * @returns Converter for a Postgres array, possibly multidimensional
	 */
	static #numbers(def: Schema.Def): Convert | undefined {
		const base = Sql.#base(def);

		if (base.type !== "array") return Sql.#number(def);

		return Sql.#each(Sql.#numbers(base.item.def));
	}

	/**
	 * @param item Converter for each item
	 * @returns Converter for an array, `undefined` when items need none
	 */
	static #each(item: Convert | undefined): Convert | undefined {
		return (
			item && ((value) => (Array.isArray(value) ? value.map(item) : value))
		);
	}

	/**
	 * Drivers return `int8` and `numeric` as strings or bigints, and pg
	 * returns `numeric[]` items as numbers.
	 *
	 * @param def Schema definition
	 * @returns Converter to a bigint or number, integers are never rounded
	 */
	static #number(def: Schema.Def): Convert | undefined {
		const base = Sql.#base(def);

		/** The digits of integer text, a `numeric` with a scale writes `5.00` */
		const digits = (value: unknown) =>
			/^(-?\d+)(?:\.0+)?$/.exec(String(value))?.[1];

		// numbers beyond 2^53 were already rounded by the driver
		if (base.type === "bigint")
			return (value) => {
				if (typeof value === "string") {
					const text = digits(value);
					return text === undefined ? value : BigInt(text);
				}

				return Number.isSafeInteger(value) ? BigInt(value as number) : value;
			};

		const numeric = (value: unknown) =>
			typeof value === "string" ||
			typeof value === "bigint" ||
			typeof value === "number";

		// integers beyond 2^53 may already be rounded
		if (base.type === "number")
			return (value) => (numeric(value) ? Validation.exact(value) : value);

		// values to choose from, such as a version or a priority
		if (base.type !== "literal" && base.type !== "enum") return;
		const allowed: readonly unknown[] =
			base.type === "literal" ? [base.value] : base.values;
		if (!allowed.some((v) => typeof v === "number" || typeof v === "bigint"))
			return;

		return (value) => {
			if (!numeric(value) || allowed.includes(value)) return value;

			const number = Validation.exact(value);
			if (allowed.includes(number)) return number;

			// a number beyond 2^53 was already rounded by the driver, so it may
			// read as a value it is not
			const text =
				typeof value === "number" && !Number.isSafeInteger(value)
					? undefined
					: digits(value);
			if (text !== undefined && allowed.includes(BigInt(text)))
				return BigInt(text);

			return value;
		};
	}

	/**
	 * JSON has no dates, so they are returned as ISO strings.
	 *
	 * @param def Schema definition
	 * @returns Converter for the branches containing dates, `undefined` without any
	 */
	static #dates(def: Schema.Def): Convert | undefined {
		const base = Sql.#base(def);

		switch (base.type) {
			case "date":
				return (value) => (typeof value === "string" ? new Date(value) : value);
			case "array":
				return Sql.#each(Sql.#dates(base.item.def));
			case "object": {
				const keys: [key: string, convert: Convert][] = [];

				for (const [key, schema] of Object.entries(base.shape)) {
					const convert = Sql.#dates(schema.def);

					if (convert) keys.push([key, convert]);
				}

				return Sql.#keys(keys);
			}
			case "union": {
				const options = base.options.map(
					(option) => [option, Sql.#dates(option.def)] as const,
				);

				if (!options.some(([, convert]) => convert)) return;

				// the first branch the converted value matches, so a string
				// in a branch without a date stays a string
				return (value) => {
					for (const [option, convert] of options) {
						const converted = convert ? convert(value) : value;
						if (!option.parse(converted).issues) return converted;
					}

					return value;
				};
			}
		}
	}
}

/** Postgres errors and table relationships shared by database consumers. */
export class Postgres {
	/**
	 * Migrations a library's tables bring, by table. Tables of one library share
	 * one list, applied by `database.migrate` in the order it lists them, before the application's.
	 */
	static readonly owned = new WeakMap<
		Table.Any,
		readonly Database.Migration[]
	>();

	/**
	 * Columns of a library's tables that must reference the `id` of a table the
	 * application chooses, with `ON DELETE CASCADE`, and the library that chooses
	 * it, for `database.check`.
	 */
	static readonly referenced = new WeakMap<
		Table.Any,
		{ readonly column: string; readonly by: string }
	>();

	/**
	 * The table each such column references, per database, set by the library
	 * when it is configured with that database.
	 */
	static readonly references = new WeakMap<object, Map<Table.Any, Table.Any>>();
}

/**
 * Database members, tables are added by name.
 *
 * @template T Tables of the database
 */
class Base<T extends readonly Table.Any[]> {
	/** Names database members use. */
	/** Postgres types able to store each kind of column value, preferred first. */
	static readonly #types: Record<Table.Type, readonly string[]> = {
		string: [
			"text",
			"character varying",
			"character",
			"citext",
			"uuid",
			"enum",
		],
		number: [
			"double precision",
			"integer",
			"bigint",
			"numeric",
			"real",
			"smallint",
		],
		bigint: ["bigint", "numeric"],
		boolean: ["boolean"],
		date: ["timestamp with time zone", "timestamp without time zone", "date"],
		json: ["jsonb", "json"],
	};

	/** Insert and update schemas by table. */
	static readonly #writes = new WeakMap<
		Table.Any,
		{
			insert: Schema<Record<string, unknown>>;
			update: Schema<Record<string, unknown>>;
		}
	>();

	/** Pool queries run on */
	readonly #pool: Database.Pool;

	/** Tables, by name */
	readonly #tables: T;

	/** SQL tag, queries run on the pool when awaited. */
	readonly sql: Database.Tag & {
		/**
		 * Run a callback's queries as one transaction, on one connection.
		 * Commits when the callback resolves and rolls back when it throws.
		 *
		 * @template R Callback result
		 * @param fn Callback, query with `t.sql`
		 * @returns Callback result
		 */
		<R>(fn: (t: Database.Transaction) => Promise<R>): Promise<R>;
	};

	/**
	 * @param pool pg-compatible pool, owned by the application
	 * @param tables Tables, accessible by name
	 */
	constructor(pool: Database.Pool, tables: T) {
		this.#pool = pool;
		this.#tables = tables;
		this.sql = Base.#tag(pool, (fn) => this.#transaction(fn)) as Base<T>["sql"];

		// reserved and repeated names are type errors
		for (const table of tables) {
			Object.defineProperty(this, table.name, {
				value: table,
				enumerable: true,
			});
		}
	}

	/**
	 * Run a callback in a transaction on one connection.
	 *
	 * @template R Callback result
	 * @param fn Callback receiving the transaction's client
	 * @returns Callback result
	 */
	async #transaction<R>(fn: (client: Database.Client) => Promise<R>) {
		const connection = await this.#pool.connect();
		let open = true;
		let failure: unknown;
		let broken: Error | undefined;
		/** Queries started and not yet finished */
		const running = new Set<Promise<unknown>>();

		// only valid until the transaction ends, the connection returns to the pool
		const client: Database.Client = {
			query: async (text, values) => {
				if (!open) throw new Error("Transaction has ended");

				const query = connection.query(text, values);
				const settled = query.catch(() => {});
				running.add(settled);
				try {
					return await query;
				} catch (error) {
					// queries after an aborted statement fail too, keep the cause
					if (Base.code(error) !== "25P02") failure = error;

					throw error;
				} finally {
					running.delete(settled);
				}
			},
		};

		try {
			await connection.query("BEGIN");
			const result = await fn(client).finally(async () => {
				open = false;
				// one the callback did not wait for may still fail and abort it
				await Promise.all(running);
			});

			// COMMIT of an aborted transaction rolls back without an error
			if (failure !== undefined)
				await connection.query("SELECT 1").catch(() => {
					throw failure;
				});

			await connection.query("COMMIT");

			return result;
		} catch (error) {
			open = false;
			await connection.query("ROLLBACK").catch((reason: unknown) => {
				broken = reason instanceof Error ? reason : new Error(String(reason));
			});

			throw error;
		} finally {
			// a connection that cannot roll back is destroyed instead of reused
			connection.release(broken);
		}
	}

	/**
	 * Apply pending migrations in ID order. Libraries' tables, such as
	 * `Auth.tables`, bring their own migrations, applied first in their own
	 * order, so a migration of yours can reference their tables.
	 *
	 * Each migration and its history record commit together while holding a
	 * transaction-level advisory lock, so concurrent runs apply each once.
	 *
	 * @param migrations Every migration of yours, including applied ones
	 * @returns IDs applied by this call
	 */
	readonly migrate = async (migrations: readonly Database.Migration[]) => {
		// each library's migrations, in the order their tables are listed, then yours
		const groups = [
			...new Set(this.#tables.map((table) => Postgres.owned.get(table))),
		].filter((group) => group !== undefined);
		groups.push(migrations);

		const checksums = new Map<string, string>();

		for (const { id, sql } of groups.flat()) {
			if (!id || checksums.has(id))
				throw new TypeError(`Invalid or duplicate migration ID: ${id}`);

			checksums.set(
				id,
				new Uint8Array(
					await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sql)),
				).toHex(),
			);
		}

		// a library's in the order it lists them, so `auth:10` follows
		// `auth:9`, and yours in ID order, as files are named
		const ordered = groups.map((group, i) =>
			i === groups.length - 1
				? [...group].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
				: group,
		);
		const applied: string[] = [];
		const done = new Set<string>();
		let last = 0;

		// one migration per transaction, history added since the last read is verified every time
		while (
			await this.#transaction(async (client) => {
				const sql = Base.#tag(client);

				await sql`SELECT pg_advisory_xact_lock(hashtext('migrations'))`;
				// applied in order under the lock, so `n` follows the history
				await sql`CREATE TABLE IF NOT EXISTS migrations (n bigint GENERATED ALWAYS AS IDENTITY, id text PRIMARY KEY, checksum text NOT NULL, applied timestamptz NOT NULL DEFAULT now())`;

				for (const row of await sql`
					SELECT n, id, checksum FROM migrations WHERE n > ${last} ORDER BY n
				`.parse(
					Schema.object({
						n: Schema.number().int(),
						id: Schema.string(),
						checksum: Schema.string(),
					}),
				)) {
					if (!checksums.has(row.id))
						throw new Error(`Applied migration ${row.id} is missing`);
					if (checksums.get(row.id) !== row.checksum)
						throw new Error(`Applied migration ${row.id} has changed`);

					done.add(row.id);
					last = row.n;
				}

				for (const group of ordered) {
					const index = group.findIndex((migration) => !done.has(migration.id));
					if (index === -1) continue;

					const later = group.findLastIndex((migration) =>
						done.has(migration.id),
					);
					if (later > index)
						throw new Error(
							`Migration ${group[index]!.id} sorts before applied migration ${group[later]!.id}`,
						);
					const next = group[index]!;

					// run by PL/pgSQL, where a COMMIT or ROLLBACK in the migration is an
					// error, instead of ending this transaction and leaving changes
					// applied but unrecorded
					await sql`SELECT set_config('migrate.sql', ${next.sql}, true)`;
					await sql`DO $$ BEGIN EXECUTE current_setting('migrate.sql'); END $$`.catch(
						(error: unknown) => {
							const { message } = (error ?? {}) as { message?: unknown };
							if (
								Base.code(error) === "0A000" &&
								typeof message === "string" &&
								message.includes("transaction commands")
							)
								throw new Error(
									`Migration ${next.id} cannot contain BEGIN, COMMIT, or ROLLBACK, it already runs in a transaction`,
									{ cause: error },
								);
							throw error;
						},
					);
					const [row] = await sql`
						INSERT INTO migrations (id, checksum) VALUES (${next.id}, ${checksums.get(next.id)})
						RETURNING n
					`.parse(Schema.object({ n: Schema.number().int() }));
					applied.push(next.id);
					done.add(next.id);
					last = row!.n;

					return true;
				}

				return false;
			})
		);

		return applied;
	};

	/**
	 * Check that the live database can store and return the tables' rows.
	 *
	 * Reports missing tables and columns, incompatible types, nullability, and
	 * missing defaults, without changing anything. Keys, constraints, and indexes
	 * are left to migrations, except the foreign keys a library's tables need,
	 * such as Auth's to the users table.
	 *
	 * @returns One line per difference, empty when they match
	 */
	readonly check = async () => {
		const differences: string[] = [];

		for (const table of this.#tables) {
			const label = table.name;
			const [{ regclass } = { regclass: null }] = await this
				.sql`SELECT to_regclass(${Identifier.table(table)})::text AS regclass`.parse(
				Schema.object({ regclass: Schema.string().nullable() }),
			);

			if (!regclass) {
				differences.push(`${label}: missing table`);
				continue;
			}

			// each column's type and the domains it is built on, which may add NOT NULL and defaults
			const columns = await this.sql`
				WITH RECURSIVE chain AS (
					SELECT a.attnum, t.oid, t.typtype, t.typbasetype, t.typnotnull, t.typdefaultbin IS NOT NULL AS "default"
					FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
					WHERE a.attrelid = to_regclass(${regclass}) AND a.attnum > 0 AND NOT a.attisdropped
					UNION ALL
					SELECT c.attnum, t.oid, t.typtype, t.typbasetype, t.typnotnull, t.typdefaultbin IS NOT NULL
					FROM chain c JOIN pg_type t ON t.oid = c.typbasetype
					WHERE c.typtype = 'd'
				)
				SELECT a.attname::text AS name,
					-- domains compare as their base type, enums as "enum"
					(SELECT CASE WHEN c.typtype = 'e' THEN 'enum' ELSE format_type(c.oid, NULL) END
						FROM chain c WHERE c.attnum = a.attnum AND c.typtype <> 'd') AS type,
					NOT (a.attnotnull OR EXISTS (SELECT 1 FROM chain c WHERE c.attnum = a.attnum AND c.typnotnull)) AS nullable,
					a.atthasdef OR a.attidentity <> '' OR a.attgenerated <> ''
						OR EXISTS (SELECT 1 FROM chain c WHERE c.attnum = a.attnum AND c."default") AS "default"
				FROM pg_attribute a
				WHERE a.attrelid = to_regclass(${regclass}) AND a.attnum > 0 AND NOT a.attisdropped
			`.parse(
				Schema.object({
					name: Schema.string(),
					type: Schema.string(),
					nullable: Schema.boolean(),
					default: Schema.boolean(),
				}),
			);
			const found = new Map(columns.map((column) => [column.name, column]));
			const defaults = new Set<string>(table.options.default ?? []);

			for (const column of Object.values<Column>(table.columns)) {
				const name = `${label}.${column.name}`;
				const actual = found.get(column.name);
				const types = Base.#types[column.type];
				const nullable = (value: boolean) => (value ? "NULL" : "NOT NULL");

				if (!actual) {
					differences.push(
						`${name}: missing column (${types[0]} ${nullable(column.nullable)})`,
					);
					continue;
				}

				if (!types.includes(actual.type))
					differences.push(
						`${name}: ${actual.type} cannot store ${column.type} values, use ${types.join(", ")}`,
					);
				if (actual.nullable !== column.nullable)
					differences.push(
						`${name}: expected ${nullable(column.nullable)}, found ${nullable(actual.nullable)}`,
					);
				if (defaults.has(column.name) && !actual.default)
					differences.push(`${name}: missing default`);
			}

			// other columns are fine unless inserts cannot omit them
			for (const column of columns) {
				if (
					!Object.hasOwn(table.columns, column.name) &&
					!column.nullable &&
					!column.default
				)
					differences.push(
						`${label}.${column.name}: unexpected NOT NULL column without a default`,
					);
			}

			const reference = Postgres.referenced.get(table);
			if (reference)
				differences.push(
					...(await this.#reference(table, regclass, reference)),
				);
		}

		return differences;
	};

	/**
	 * Check the foreign key a library's table needs: from its column to the
	 * chosen table's `id`, cascading deletes, validated and enforced.
	 *
	 * @param table Library's table
	 * @param regclass Its resolved name
	 * @param reference Column that references, and the library choosing what
	 * @returns Differences
	 */
	async #reference(
		table: Table.Any,
		regclass: string,
		reference: { readonly column: string; readonly by: string },
	) {
		const label = `${table.name}.${reference.column}`;
		const target = Postgres.references.get(this)?.get(table);
		if (!target)
			return [
				`${label}: create ${reference.by} with this database before checking it, so it knows the table ${table.name} references`,
			];

		const expected = `${target.name} (id) ON DELETE CASCADE`;
		const keys = await this.sql`
			SELECT con.confrelid = to_regclass(${Identifier.table(target)}) AS target,
				(SELECT a.attname::text FROM pg_attribute a
					WHERE a.attrelid = con.confrelid AND a.attnum = con.confkey[1]) AS "column",
				con.confdeltype = 'c' AS cascade,
				con.convalidated AS validated,
				-- NOT ENFORCED is new in Postgres 18
				coalesce((to_jsonb(con) ->> 'conenforced')::boolean, true) AS enforced
			FROM pg_constraint con
			WHERE con.contype = 'f' AND con.conrelid = to_regclass(${regclass})
				AND cardinality(con.conkey) = 1
				AND con.conkey[1] = (SELECT a.attnum FROM pg_attribute a
					WHERE a.attrelid = con.conrelid AND a.attname = ${reference.column})
		`.parse(
			Schema.object({
				target: Schema.boolean().nullable(),
				column: Schema.string().nullable(),
				cascade: Schema.boolean(),
				validated: Schema.boolean(),
				enforced: Schema.boolean(),
			}),
		);

		if (
			keys.some(
				(key) =>
					key.target &&
					key.column === "id" &&
					key.cascade &&
					key.validated &&
					key.enforced,
			)
		)
			return [];

		const [key] = keys;
		if (!key) return [`${label}: missing foreign key to ${expected}`];

		const problems = [
			(!key.target || key.column !== "id") &&
				"references another table or column",
			!key.cascade && "does not cascade deletes",
			!key.validated && "is NOT VALID, validate it",
			!key.enforced && "is NOT ENFORCED",
		].filter(Boolean);

		return [
			`${label}: foreign key ${problems.join(", ")}, expected ${expected}`,
		];
	}

	/**
	 * @param table Table
	 * @returns Cached insert and update schemas
	 */
	static #write(table: Table.Any) {
		let write = Base.#writes.get(table);

		if (!write) {
			const insert: Schema.Object.Shape = {};
			const update: Schema.Object.Shape = {};
			const defaults = new Set<string>(table.options.default ?? []);

			for (const [key, schema] of Object.entries<Schema<unknown>>(
				table.shape,
			)) {
				// a schema accepting undefined, like unknown, cannot tell an omitted column
				insert[key] =
					defaults.has(key) ||
					(table.columns[key]!.nullable && schema.parse(undefined).issues)
						? schema.optional()
						: schema.refine((value) => value !== undefined, "Required");
				update[key] = schema.optional();
			}

			write = {
				insert: Schema.object(insert).strict(),
				update: Schema.object(update).strict(),
			};
			Base.#writes.set(table, write);
		}

		return write;
	}

	/**
	 * @param schema Write schema
	 * @param value Values to validate
	 * @param path Issue path
	 * @returns Validated values
	 */
	static #parse(
		schema: Schema<Record<string, unknown>>,
		value: unknown,
		path: Schema.Issue.Path = [],
	) {
		const result = schema.parse(value, path);

		if (result.issues) throw result;

		return result.data;
	}

	/**
	 * @param column Column receiving the value
	 * @param value Validated value
	 * @returns Driver parameter
	 */
	static #encode(column: Column, value: unknown) {
		// drivers send arrays as Postgres arrays, so JSON is always serialized,
		// and null is SQL NULL only when the column allows it
		return column.type === "json" && (value !== null || !column.nullable)
			? JSON.stringify(value)
			: value;
	}

	/**
	 * @param client Client queries run on
	 * @param transaction Runs a callback in a transaction, only for the pool's tag
	 * @returns SQL tag bound to the client
	 */
	static #tag(
		client: Database.Client,
		transaction?: <R>(
			fn: (client: Database.Client) => Promise<R>,
		) => Promise<R>,
	) {
		const fragment = (strings: readonly string[], values: readonly unknown[]) =>
			new Sql(strings, values, client);
		const raw = (text: string) => fragment([text], []);

		return Object.assign(
			(
				strings:
					| TemplateStringsArray
					| ((t: Database.Transaction) => Promise<unknown>),
				...values: unknown[]
			) => {
				// a transaction's own tag has none, transactions do not nest
				if (typeof strings === "function" && transaction) {
					const fn = strings;
					return transaction((inner) => fn({ sql: Base.#tag(inner) }));
				}

				if (!Array.isArray(strings) || !Object.hasOwn(strings, "raw"))
					throw new TypeError(
						"sql is a template tag, write sql`...`, or pass a callback to run a transaction",
					);

				return fragment(strings, values);
			},
			{
				values: (table: Table.Any, rows: unknown) => {
					const many = Array.isArray(rows);
					const rawRows: unknown[] = many ? rows : [rows];
					if (!rawRows.length) throw new TypeError("sql.values requires a row");

					const { insert } = Base.#write(table);
					const list: Record<string, unknown>[] = new Array(rawRows.length);
					for (let i = 0; i < rawRows.length; i++) {
						const result = insert.parse(rawRows[i]);
						if (result.issues) {
							if (!many) throw result;
							throw new Schema.AggregateIssue(
								result.issues.map(
									(issue) =>
										new Schema.Issue(
											issue.expected,
											[i, ...issue.path],
											issue.message,
										),
								),
							);
						}
						list[i] = result.data;
					}
					const keys = Object.keys(table.columns).filter((key) =>
						list.some((row) => Object.hasOwn(row, key)),
					);

					if (!keys.length) {
						if (list.length > 1)
							throw new TypeError("sql.values requires a column");

						return raw("DEFAULT VALUES");
					}

					const cols = keys.map((key) => table.columns[key]!);
					// one fragment for every row, text is added to the segment before the next value
					const strings = [
						`(${keys.map(Identifier.quote).join(", ")}) VALUES `,
					];
					const params: unknown[] = [];

					for (let r = 0; r < list.length; r++) {
						const row = list[r]!;
						let text = r ? ", (" : "(";

						for (let k = 0; k < keys.length; k++) {
							const key = keys[k]!;

							if (k) text += ", ";

							if (Object.hasOwn(row, key)) {
								strings[strings.length - 1] += text;
								strings.push("");
								params.push(Base.#encode(cols[k]!, row[key]));
								text = "";
							} else {
								text += "DEFAULT";
							}
						}

						strings[strings.length - 1] += text + ")";
					}

					return fragment(strings, params);
				},
				set: (table: Table.Any, values: unknown) => {
					const data = Base.#parse(Base.#write(table).update, values);
					const keys = Object.keys(data);

					if (!keys.length) throw new TypeError("sql.set requires a column");

					return fragment(
						[
							...keys.map(
								(key, i) => `${i ? ", " : ""}${Identifier.quote(key)} = `,
							),
							"",
						],
						keys.map((key) => Base.#encode(table.columns[key]!, data[key])),
					);
				},
			},
		) as unknown as Database.Tag;
	}

	/**
	 * Read the [code](https://www.postgresql.org/docs/current/errcodes-appendix.html)
	 * of a Postgres error, the same with every client.
	 *
	 * ```ts
	 * // lock_not_available
	 * if (Database.code(error) === "55P03") return c.text("Try again", 503);
	 * ```
	 *
	 * @param error Caught error
	 * @returns Five-character SQLSTATE, `undefined` for any other error
	 */
	static code(error: unknown) {
		if (!(error instanceof Error)) return;

		const { code, errno } = error as { code?: unknown; errno?: unknown };
		// pg puts it in `code` and Bun in `errno`, a system error like EPIPE has a number there
		const state = errno === undefined ? code : errno;

		if (typeof state === "string" && /^[\dA-Z]{5}$/.test(state)) return state;
	}

	/**
	 * Check whether an error is a unique constraint violation, for example to
	 * show it as a form error.
	 *
	 * ```ts
	 * if (Database.unique(error, "users_email_key"))
	 * 	return c.reject({ email: "Already registered" });
	 * ```
	 *
	 * @param error Caught error
	 * @param constraint Constraint name, any unique constraint when omitted
	 * @returns `true` for a matching unique violation
	 */
	static unique(error: unknown, constraint?: string) {
		// unique_violation
		return (
			Base.code(error) === "23505" &&
			(constraint === undefined ||
				(error as { constraint?: unknown }).constraint === constraint)
		);
	}
}

/**
 * Postgres database with tables, accessed through an application-owned,
 * pg-compatible pool.
 *
 * ```ts
 * const database = new Database(pool, [users, posts]);
 *
 * const rows = await database.sql`SELECT * FROM ${database.users}`.parse(database.users);
 * ```
 *
 * @template T Tables of the database, each available by name
 */
export const Database = Base as Omit<typeof Base, "prototype"> &
	(new <const T extends readonly Table.Any[]>(
		pool: Database.Pool,
		tables: T & Database.Valid<T>,
	) => Database<T>);

/**
 * Postgres database with its tables accessible by name.
 *
 * @template T Tables of the database
 */
export type Database<T extends readonly Table.Any[] = readonly Table.Any[]> =
	Base<T> & Database.Tables<T>;
