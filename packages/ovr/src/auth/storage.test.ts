import { Database, Postgres } from "../database/index.js";
import { Schema } from "../schema/index.js";
import { Table } from "../table/index.js";
import { Storage } from "./storage.js";
import pg from "pg";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

// Independent Postgres backends are required; PGlite serializes these writes.
describe.skipIf(!process.env.OVR_TEST_DATABASE_URL)(
	"concurrent auth storage",
	() => {
		const schema = `ovr_storage_${crypto.randomUUID().replaceAll("-", "")}`;
		let pool: pg.Pool;
		let db: Database;
		let storage: Storage;

		/** The test's users table, registered for the database as new Auth() does */
		const accounts = new Table("deletion_users", { id: Schema.string() });
		const register = () =>
			Postgres.references.set(
				db,
				new Map(
					[Storage.credentials, Storage.sessions, Storage.tokens].map(
						(table) => [table, accounts],
					),
				),
			);

		beforeAll(async () => {
			pool = new pg.Pool({
				connectionString: process.env.OVR_TEST_DATABASE_URL,
				options: `-c search_path=${schema}`,
				application_name: schema,
				max: 12,
			});
			await pool.query(`CREATE SCHEMA ${schema}`);
			await pool.query(Postgres.owned.get(Storage.tokens)![0]!.sql);
			await pool.query(`
			CREATE FUNCTION overlap() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN
				IF NEW.id LIKE 'race-%' THEN PERFORM pg_sleep(0.05); END IF;
				RETURN NEW;
			END $$;
			CREATE TRIGGER overlap BEFORE INSERT ON auth_challenges
				FOR EACH ROW EXECUTE FUNCTION overlap();
		`);
			// Establish all connections before racing, so connection startup does not serialize requests.
			const clients = await Promise.all(
				Array.from({ length: 12 }, () => pool.connect()),
			);
			for (const client of clients) client.release();
			db = new Database(pool, []);
			storage = new Storage(db);
		});

		afterAll(async () => {
			try {
				await pool?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
			} finally {
				await pool?.end();
			}
		});

		beforeEach(() => pool.query("TRUNCATE auth_challenges, auth_sessions"));

		test("removing a passkey ends what it is signing in at the same time", async () => {
			const credential = (id: string, user: string) => ({
				id,
				user,
				publicKey: "key",
				counter: 0,
				eligible: false,
				backedUp: false,
				created: 1,
				origin: "https://example.com",
				name: null,
			});
			const outcomes = new Set<string>();

			for (let i = 0; i < 40; i++) {
				const user = `remove-${i}`;
				for (const id of [`lost-${i}`, `kept-${i}`])
					await db.sql`INSERT INTO ${Storage.credentials} ${db.sql.values(Storage.credentials, credential(id, user))}`;
				const expiration = Date.now() + 60_000;
				const wait = (ms: number) =>
					new Promise((resolve) => setTimeout(resolve, ms));

				const [session, code, removed] = await Promise.allSettled([
					wait(i % 4).then(() =>
						storage.sessions.set(
							`thief-${i}`,
							{ id: `thief-${i}`, user, expiration, started: 1, passkey: true },
							`lost-${i}`,
						),
					),
					wait(i % 3).then(() =>
						storage.tokens.set(
							`code-${i}`,
							{
								kind: "code",
								user,
								client: "https://agent.example/client.json",
								name: "Agent",
								resource: "https://example.com/mcp",
								scope: "",
								expiration,
							},
							`lost-${i}`,
						),
					),
					wait(i % 2).then(() =>
						storage.passkeys.remove(user, `lost-${i}`, "own"),
					),
				]);
				outcomes.add(session.status).add(code.status);
				expect(removed).toEqual({ status: "fulfilled", value: true });

				// stored first and then removed, or refused, and never left behind
				for (const table of [Storage.sessions, Storage.tokens])
					expect(
						await db.sql`SELECT id FROM ${table} WHERE ${table.columns.user} = ${user}`,
					).toEqual([]);
			}
			// both orders happened
			expect(outcomes).toEqual(new Set(["fulfilled", "rejected"]));
		});

		test("replay revokes tokens being issued concurrently in the same family", async () => {
			const row: Storage.Token = {
				kind: "refresh",
				user: "user-1",
				client: "agent",
				name: "Agent",
				scope: "",
				resource: "https://example.com/mcp",
				expiration: Date.now() + 60_000,
			};
			await storage.tokens.set("first", row);
			await storage.tokens.exchange("first", "refresh", async () => ({
				second: row,
			}));
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const rotation = storage.tokens.exchange(
				"second",
				"refresh",
				async () => {
					entered.resolve();
					await release.promise;
					return { survivor: { ...row, kind: "access" } };
				},
			);
			await entered.promise;
			let done = false;
			const replay = storage.tokens
				.exchange("first", "refresh", async () => undefined)
				.finally(() => {
					done = true;
				});
			try {
				// Wait until revocation has started, even if it must wait for the rotation.
				await vi.waitFor(
					async () => {
						const waiting = await pool.query(
							"SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'",
							[schema],
						);
						expect(done || waiting.rows.length > 0).toBe(true);
					},
					{ timeout: 3000 },
				);
			} finally {
				release.resolve();
				await Promise.all([rotation, replay]);
			}
			expect(
				await storage.tokens.get(await Storage.hash("survivor")),
			).toBeUndefined();
		});

		test("documented agent disconnection revokes tokens issued by an in-flight refresh", async () => {
			const row: Storage.Token = {
				kind: "refresh",
				user: "disconnect-user",
				client: "disconnect-agent",
				name: "Agent",
				scope: "",
				resource: "https://example.com/mcp",
				expiration: Date.now() + 60_000,
			};
			await storage.tokens.set("disconnect-first", row);
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const rotation = storage.tokens.exchange(
				"disconnect-first",
				"refresh",
				async () => {
					entered.resolve();
					await release.promise;
					return {
						"disconnect-access": { ...row, kind: "access" },
						"disconnect-refresh": row,
					};
				},
			);
			await entered.promise;
			// the operation behind auth.disconnect, which waits for the exchange
			const disconnect = storage.tokens.revoke(row.user, row.client);
			try {
				await vi.waitFor(
					async () => {
						const waiting = await pool.query(
							"SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'",
							[schema],
						);
						expect(waiting.rows.length).toBeGreaterThan(0);
					},
					{ timeout: 3000 },
				);
			} finally {
				release.resolve();
				await Promise.all([rotation, disconnect]);
			}
			expect
				.soft(await storage.tokens.get(await Storage.hash("disconnect-access")))
				.toBeUndefined();
			expect
				.soft(
					await storage.tokens.exchange(
						"disconnect-refresh",
						"refresh",
						async () => ({
							"disconnect-successor": { ...row, kind: "access" },
						}),
					),
				)
				.toBe(false);
		});

		test("account deletion completes while a refresh is issuing tokens", async () => {
			await pool.query("TRUNCATE auth_tokens");
			await pool.query("CREATE TABLE deletion_users (id text PRIMARY KEY)");
			register();
			await pool.query(`ALTER TABLE auth_tokens ADD CONSTRAINT deletion_tokens
				FOREIGN KEY ("user") REFERENCES deletion_users ON DELETE CASCADE`);
			try {
				const row: Storage.Token = {
					kind: "refresh",
					user: "deletion-user",
					client: "deletion-agent",
					name: "Agent",
					scope: "",
					resource: "https://example.com/mcp",
					expiration: Date.now() + 60_000,
				};
				await pool.query("INSERT INTO deletion_users (id) VALUES ($1)", [
					row.user,
				]);
				await storage.tokens.set("deletion-first", row);
				const entered = Promise.withResolvers<void>();
				const release = Promise.withResolvers<void>();
				const rotation = storage.tokens.exchange(
					"deletion-first",
					"refresh",
					async () => {
						entered.resolve();
						await release.promise;
						return { "deletion-access": { ...row, kind: "access" } };
					},
				);
				await entered.promise;
				// the refresh holds the account, so the deletion waits for it
				const deletion = pool.query(
					"DELETE FROM deletion_users WHERE id = $1",
					[row.user],
				);
				const completed = Promise.allSettled([rotation, deletion]);
				try {
					await vi.waitFor(
						async () => {
							const waiting = await pool.query(
								"SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'",
								[schema],
							);
							expect(waiting.rows.length).toBeGreaterThan(0);
						},
						{ timeout: 3000 },
					);
				} finally {
					release.resolve();
				}
				// both complete, then the account's deletion removes what the refresh issued
				const [issued, deleted] = await completed;
				expect(issued).toMatchObject({ status: "fulfilled", value: true });
				expect(deleted.status).toBe("fulfilled");
				expect(
					(await pool.query("SELECT id FROM deletion_users")).rows,
				).toEqual([]);
				expect(
					await storage.tokens.get(await Storage.hash("deletion-access")),
				).toBeUndefined();
			} finally {
				await pool.query(
					"ALTER TABLE auth_tokens DROP CONSTRAINT deletion_tokens",
				);
				await pool.query("DROP TABLE deletion_users");
				Postgres.references.delete(db);
			}
		});

		test.each(["NOT DEFERRABLE", "DEFERRABLE INITIALLY DEFERRED"])(
			"account deletion and refresh complete with a %s foreign key",
			async (timing) => {
				await pool.query("TRUNCATE auth_tokens");
				await pool.query("CREATE TABLE deletion_users (id text PRIMARY KEY)");
				register();
				await pool.query(`ALTER TABLE auth_tokens ADD CONSTRAINT deletion_tokens
				FOREIGN KEY ("user") REFERENCES deletion_users ON DELETE CASCADE ${timing}`);
				// Pause after spending the original token. An immediate foreign key has
				// already locked the account; a deferred key checks it only at commit.
				await pool.query(`
				CREATE FUNCTION pause() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN
					IF NEW.client = 'holding-agent' AND NEW.kind = 'spent' THEN PERFORM pg_sleep(0.5); END IF;
					RETURN NULL;
				END $$;
				CREATE CONSTRAINT TRIGGER zz_pause AFTER UPDATE ON auth_tokens
					FOR EACH ROW EXECUTE FUNCTION pause();
			`);
				try {
					const row: Storage.Token = {
						kind: "refresh",
						user: "holding-user",
						client: "holding-agent",
						name: "Agent",
						scope: "",
						resource: "https://example.com/mcp",
						expiration: Date.now() + 60_000,
					};
					await pool.query("INSERT INTO deletion_users (id) VALUES ($1)", [
						row.user,
					]);
					await storage.tokens.set("holding-first", row);
					const rotation = storage.tokens.exchange(
						"holding-first",
						"refresh",
						async () => ({ "holding-access": { ...row, kind: "access" } }),
					);
					const deletion = (async () => {
						// Once the refresh has locked the token row, start deleting its user.
						await vi.waitFor(
							async () => {
								const sleeping = await pool.query(
									"SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND query LIKE '%UPDATE%auth_tokens%' AND wait_event = 'PgSleep'",
									[schema],
								);
								expect(sleeping.rows.length).toBeGreaterThan(0);
							},
							{ timeout: 3000, interval: 10 },
						);
						await pool.query("DELETE FROM deletion_users WHERE id = $1", [
							row.user,
						]);
					})();

					// both complete, neither is aborted as a deadlock
					const results = await Promise.allSettled([rotation, deletion]);
					for (const result of results)
						expect
							.soft(result.status === "rejected" ? result.reason : undefined)
							.toBeUndefined();
					expect
						.soft(results[0])
						.toMatchObject({ status: "fulfilled", value: true });
					expect
						.soft((await pool.query("SELECT id FROM deletion_users")).rows)
						.toEqual([]);
					// the deletion waited, then removed the tokens the refresh issued
					expect
						.soft(
							await storage.tokens.get(await Storage.hash("holding-access")),
						)
						.toBeUndefined();
				} finally {
					await pool.query("DROP TRIGGER zz_pause ON auth_tokens");
					await pool.query("DROP FUNCTION pause()");
					await pool.query(
						"ALTER TABLE auth_tokens DROP CONSTRAINT deletion_tokens",
					);
					await pool.query("DROP TABLE deletion_users");
					Postgres.references.delete(db);
				}
			},
		);

		test("prunes in one query, without waiting for a row in use", async () => {
			const row = (id: string, expiration: number) => ({
				id,
				user: "u",
				expiration,
				started: 0,
				passkey: true,
			});
			for (const id of ["held", "old"])
				await db.sql`INSERT INTO ${Storage.sessions} ${db.sql.values(Storage.sessions, row(id, 1))}`;
			const ids = async () =>
				(
					await pool.query<{ id: string }>(
						"SELECT id FROM auth_sessions ORDER BY id",
					)
				).rows.map(({ id }) => id);

			const holder = await pool.connect();
			const query = vi.spyOn(pool, "query");
			try {
				await holder.query("BEGIN");
				await holder.query(
					"SELECT 1 FROM auth_sessions WHERE id = 'held' FOR UPDATE",
				);
				// a new one prunes on its first write
				await new Storage(db).sessions.set("new", row("new", Date.now() + 1e6));
				expect(
					query.mock.calls.filter(([text]) => text.includes("DELETE")),
				).toHaveLength(1);
				expect(await ids()).toEqual(["held", "new"]);
			} finally {
				query.mockRestore();
				await holder.query("ROLLBACK");
				holder.release();
			}
		});

		test.each(["browser", "total"])(
			"enforces the browser capacity across concurrent requests, with no total cap (%s)",
			async (scope) => {
				// a cap shared by every browser would be one attacker's to fill
				const seeded = scope === "browser" ? 9 : 10000;
				const challenge: Storage.Challenge = {
					challenge: "challenge",
					browser: "browser",
					method: "login",
					action: "/auth/login",
					origin: "https://example.com",
					expiration: Date.now() + 120000,
				};
				// Complete pruning before the race.
				await storage.challenges.set("warmup", challenge);
				await storage.challenges.take("warmup");
				await db.sql`
			INSERT INTO auth_challenges (id, challenge, browser, method, action, origin, expiration)
			SELECT 'seed-' || i, 'challenge',
				CASE WHEN ${scope} = 'browser' THEN 'browser' ELSE 'browser-' || i END,
				'login', '/auth/login', 'https://example.com', ${challenge.expiration}
			FROM generate_series(1, ${seeded}::int) AS i
		`;

				const results = await Promise.all(
					Array.from({ length: 12 }, (_, i) =>
						storage.challenges.set(`race-${i}`, challenge),
					),
				);

				// one browser's last slot goes to one request, whatever others hold
				const won = scope === "browser" ? 1 : 10;
				expect(results.filter(Boolean)).toHaveLength(won);
				expect(
					(
						await pool.query(
							"SELECT count(*)::int AS count FROM auth_challenges",
						)
					).rows,
				).toEqual([{ count: seeded + won }]);
			},
		);
	},
);
