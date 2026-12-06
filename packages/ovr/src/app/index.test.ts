import { Field } from "../form/index.js";
import type { Middleware } from "../middleware/index.js";
import { Multipart } from "../multipart/index.js";
import { Route } from "../route/index.js";
import { Method } from "../util/index.js";
import { App } from "./index.js";
import { describe, expect, test } from "vitest";

const app = new App({ trailingSlash: "always" });

test.each(["Text/HTML", "text/html ; charset=utf-8", "APPLICATION/XHTML+XML"])(
	"markup content stays escaped with Content-Type %s",
	async (type) => {
		const application = new App().use(
			Route.get("/").use((c) => {
				c.res.headers.set("content-type", type);
				return c.url.searchParams.get("message");
			}),
		);
		const response = await application.fetch(
			"https://example.com/?message=" +
				encodeURIComponent(
					'<img xmlns="http://www.w3.org/1999/xhtml" src="x" onerror="alert(1)"/>',
				),
		);
		expect(await response.text()).toBe(
			'&lt;img xmlns="http://www.w3.org/1999/xhtml" src="x" onerror="alert(1)"/>',
		);
	},
);

test("a mounted route's configuration is final", () => {
	const route = Route.get("/items/:id").describe("Item");
	new App().use(route);
	expect(() => route.describe("Other")).toThrow(
		'Call .describe() before app.use() on route "/items/:id".',
	);
	expect(() => route.params({})).toThrow("before app.use()");
	expect(() => route.fields({})).toThrow("before app.use()");
	expect(() => route.use(() => {})).toThrow("before app.use()");
	// so its tool name stays taken
	expect(() =>
		new App().use(route, Route.get("/items/id").describe("Other")),
	).toThrow('Tool name "get_items_id"');
});

const notFound: Middleware = async (c, next) => {
	await next();

	if (c.res.body === undefined) {
		c.res.status = 404;
		c.res.body = "Not found";
	}
};

const appFetch = (pathname: string, method: Route.Method = Method.get) =>
	app.fetch("http://localhost:5173" + pathname, { method });

test("context", () => {
	app.use(
		notFound,
		Route.get("/").use(
			async (c, next) => {
				c.res.headers.set("hello", "world");
				await next();
			},
			(c) => {
				expect(c.url).toBeInstanceOf(URL);
				expect(c.req).toBeInstanceOf(Request);
				expect(c.res.headers.get("hello")).toBe("world");

				c.text("hello world");
			},
		),
		Route.get("/api/:id/").use((c) => {
			expect(c.params.id).toBeDefined();
			c.json(c.params);
		}),
		Route.get("/wild/*").use((c) => {
			expect(c.params["*"]).toBeDefined();
			c.json(c.params);
		}),
		Route.post("/post/").use(async (c) => {
			const formData = await c.req.formData();
			c.json(formData.get("key"));
		}),
		Route.get("/page/").use(() => "page"),
	);
});

test("GET /", async () => {
	const res = await appFetch("/");
	const text = await res.text();

	expect(text).toBe("hello world");
});

test("a cookie-authenticated write needs browser origin evidence", async () => {
	let wrote = false;
	const app = new App().use(
		Route.post("/change").use(() => {
			wrote = true;
		}),
	);
	const response = await app.fetch("https://example.com/change", {
		method: "POST",
		headers: { cookie: "session=valid" },
	});
	expect(response.status).toBe(403);
	expect(wrote).toBe(false);
});

test("passes Request directly unless options are provided", async () => {
	const req = new Request("http://localhost:5173/request");
	const reuse = new App({ csrf: false }).use(
		Route.get("/request").use((c) => {
			expect(c.req).toBe(req);
			c.text("request");
		}),
		Route.post("/request").use((c) => {
			expect(c.req).not.toBe(req);
			c.text(c.req.method);
		}),
	);

	expect(await (await reuse.fetch(req)).text()).toBe("request");
	expect(await (await reuse.fetch(req, { ip: "192.0.2.1" })).text()).toBe(
		"request",
	);
	expect(await (await reuse.fetch(req, {})).text()).toBe("request");
	expect(await (await reuse.fetch(req, { method: Method.post })).text()).toBe(
		Method.post,
	);
});

test("server connection metadata preserves the original Request and is not inferred from headers", async () => {
	const req = new Request("https://example.com/", {
		headers: { "x-forwarded-for": "192.0.2.99" },
	});
	const app = new App().use(
		Route.get("/").use((c) => {
			expect(c.req).toBe(req);
			c.json({ ip: c.ip ?? null });
		}),
	);
	expect(await (await app.fetch(req, { ip: "192.0.2.1" })).json()).toEqual({
		ip: "192.0.2.1",
	});
	expect(await (await app.fetch(req)).json()).toEqual({ ip: null });
});

test("HEAD /", async () => {
	const res = await appFetch("/", Method.head);

	expect(res.status).toBe(200);
	expect(res.headers.get("hello")).toBe("world");
	expect(res.body).toBe(null);
});

test("a mounted HEAD route takes precedence over the GET fallback", async () => {
	const app = new App().use(
		Route.get("/report").use((c) => c.text("GET response")),
		new Route(Method.head, "/report").use((c) => {
			c.res.headers.set("x-report-count", "3");
			c.text("HEAD response");
		}),
	);
	const response = await app.fetch("https://example.com/report", {
		method: Method.head,
	});

	expect(response.headers.get("x-report-count")).toBe("3");
	expect(response.body).toBeNull();
});

test("HEAD can return a page's headers without rendering its body", async () => {
	let rendered = false;
	const app = new App().use(
		Route.get("/events").use((c) => {
			c.res.headers.set("content-type", "text/event-stream");
			return async function* () {
				rendered = true;
				yield "data: ready\n\n";
			};
		}),
	);
	const response = await app.fetch("https://example.com/events", {
		method: Method.head,
	});

	expect(response.headers.get("content-type")).toBe("text/event-stream");
	expect(response.body).toBeNull();
	// Reading a real event source here could hold the HEAD request open.
	expect(rendered).toBe(false);
});

test("GET /api/:id/", async () => {
	const res = await appFetch("/api/123/");
	const json = await res.json();

	expect(json.id).toBe("123");
});

test("a route with a Unicode path can be fetched using its own URL", async () => {
	const route = Route.get("/café").use((c) => c.text("menu"));
	const app = new App().use(route);

	// The URL API encodes the static segment before handing it to the router.
	const url = new URL(route.url(), "https://example.com");
	expect(await (await app.fetch(url)).text()).toBe("menu");
});

test("a percent escape matches in either case", async () => {
	const app = new App().use(
		Route.get("/café").use((c) => c.text("menu")),
		Route.get("/na%c3%afve/:id").use((c) => c.text(c.params.id)),
	);

	expect(await (await app.fetch("https://example.com/caf%c3%a9")).text()).toBe(
		"menu",
	);
	expect(
		await (await app.fetch("https://example.com/na%C3%AFve/%c3%a9")).text(),
	).toBe("é");
});

test("GET /wild/*", async () => {
	const res = await appFetch("/wild/hello/");
	const json = await res.json();

	expect(json["*"]).toBe("hello/");
});

test("a wildcard stays relative, extra slashes cannot make it a root path", async () => {
	const res = await appFetch("/wild//etc/passwd");

	expect((await res.json())["*"]).toBe("etc/passwd");
});

test("POST /post/", async () => {
	const body = new FormData();
	body.append("key", "value");

	const res = await app.fetch(
		new Request("http://localhost:5173/post/", {
			method: "post",
			body,
			headers: { origin: "http://localhost:5173" },
		}),
	);

	const json = await res.json();

	expect(json).toBe("value");
});

test("GET /not-found/", async () => {
	const res = await appFetch("/not-found/");
	const text = await res.text();

	expect(text).toBe("Not found");
	expect(res.status).toBe(404);
});

test("a request nothing answers is a 404, without a not found middleware", async () => {
	const app = new App().use(
		Route.get("/files/*").use((c) => c.text("file")),
		Route.post("/empty").use((c) => {
			c.res.status = 204;
		}),
		Route.get("/blank").use(() => ""),
	);
	const send = (path: string, method: string = Method.get) =>
		app.fetch(new Request(`https://example.com${path}`, { method }));

	for (const method of [Method.get, Method.post, Method.head]) {
		const res = await send("/files-x", method);
		expect(res.status).toBe(404);
		expect(await res.text()).toBe("");
	}

	// a status without a body, or an empty page, is an answer
	expect((await send("/empty", Method.post)).status).toBe(204);
	expect((await send("/blank")).status).toBe(200);
	expect((await send("/files/a")).status).toBe(200);
});

test("a returned Response keeps each cookie, and ones already set", async () => {
	const app = new App().use(
		Route.get("/cookies").use((c) => {
			c.cookie.set("earlier", "0");
			const headers = new Headers({ "x-kept": "yes" });
			headers.append("set-cookie", "a=1");
			headers.append("set-cookie", "b=2");
			return new Response("ok", { headers });
		}),
	);
	const res = await app.fetch("http://localhost:5173/cookies");
	expect(res.headers.get("x-kept")).toBe("yes");
	expect(res.headers.getSetCookie().map((c) => c.split(";")[0])).toEqual([
		"earlier=0",
		"a=1",
		"b=2",
	]);
});

describe("trailing slash", () => {
	test("always", async () => {
		const res = await appFetch("/api/123");

		expect(res.status).toBe(308);
		expect(res.headers.get("location")).toBe("http://localhost:5173/api/123/");
	});

	test("never", async () => {
		const nev = new App().use(Route.get("/test").use((c) => c.text("test")));

		const res = await nev.fetch(new Request("http://localhost:5173/test/"));

		expect(res.status).toBe(308);
		expect(res.headers.get("location")).toBe("http://localhost:5173/test");
	});

	test("a matched route's response is kept, its handler runs once", async () => {
		let ran = 0;
		const always = new App({ trailingSlash: "always" }).use(
			Route.get("/style.css").use((c) => {
				ran++;
				c.text("body{}");
			}),
		);
		const css = await always.fetch("http://localhost:5173/style.css");
		expect(css.status).toBe(200);
		expect(await css.text()).toBe("body{}");

		const never = new App().use(
			Route.post("/jobs/*").use((c) => {
				ran++;
				c.text("done");
			}),
		);
		const job = await never.fetch("http://localhost:5173/jobs/a/", {
			method: "POST",
			headers: { origin: "http://localhost:5173" },
		});
		expect(job.status).toBe(200);
		expect(ran).toBe(2);
	});

	test("only redirects to a path a route matches", async () => {
		const never = new App().use(Route.get("/test").use((c) => c.text("test")));
		const missing = await never.fetch("http://localhost:5173/missing/");
		expect(missing.status).not.toBe(308);
		expect(missing.headers.get("location")).toBeNull();
	});

	test("ignore", async () => {
		const ignore = new App({ trailingSlash: "ignore" }).use(
			notFound,
			Route.get("/nope").use((c) => c.text("nope")),
			Route.get("/yup/").use((c) => c.text("yup")),
		);

		expect(
			(await ignore.fetch(new Request("http://localhost:5173/nope"))).status,
		).toBe(200);
		expect(
			(await ignore.fetch(new Request("http://localhost:5173/nope/"))).status,
		).toBe(404);

		expect(
			(await ignore.fetch(new Request("http://localhost:5173/yup"))).status,
		).toBe(404);
		expect(
			(await ignore.fetch(new Request("http://localhost:5173/yup/"))).status,
		).toBe(200);
	});
});

test("html", async () => {
	const res = await appFetch("/page/");
	const text = await res.text();
	expect(res.status).toBe(200);
	expect(text).toBe("page");
});

test("etag", async () => {
	const r = new App().use(
		Route.get("/etag").use((c) => {
			const text = "hello world";
			const matched = c.etag("hello");

			if (matched) return;

			c.text(text);
		}),
	);

	const res = await r.fetch(new Request("http://localhost:5173/etag"));
	expect(res.status).toBe(200);
	expect(await res.text()).toBe("hello world");

	const etag = await r.fetch(
		new Request("http://localhost:5173/etag", {
			headers: { "if-none-match": res.headers.get("etag")! },
		}),
	);
	expect(etag.status).toBe(304);
	expect(await etag.text()).toBe("");
});

// If-None-Match accepts a list or a wildcard and uses weak comparison (RFC 9110 §13.1.2).
test.each([
	["a weak tag", (tag: string) => `W/${tag}`],
	["a list containing the tag", (tag: string) => `"stale", ${tag}`],
	["a wildcard", () => "*"],
])("If-None-Match returns 304 for %s", async (_name, condition) => {
	const app = new App().use(
		Route.get("/report").use((c) => {
			if (!c.etag("report")) c.text("report");
		}),
	);
	const url = "https://example.com/report";
	const tag = (await app.fetch(url)).headers.get("etag");
	if (!tag) throw new Error("Expected an ETag");

	const response = await app.fetch(url, {
		headers: { "if-none-match": condition(tag) },
	});

	expect(response.status).toBe(304);
	expect(response.body).toBeNull();
});

test("a matching If-None-Match on PUT returns 412 without writing", async () => {
	let saved = "original";
	const app = new App().use(
		Route.get("/note").use((c) => {
			if (!c.etag(saved)) c.text(saved);
		}),
		new Route("PUT", "/note").use(async (c) => {
			if (c.etag(saved)) return;
			saved = await c.req.text();
			c.text(saved);
		}),
	);
	const url = "https://example.com/note";
	const tag = (await app.fetch(url)).headers.get("etag");
	if (!tag) throw new Error("Expected an ETag");

	const response = await app.fetch(url, {
		method: "PUT",
		headers: { "if-none-match": tag },
		body: "replacement",
	});

	// RFC 9110 §13.1.2 uses 304 for GET and HEAD and 412 for other methods.
	expect(response.status).toBe(412);
	expect(saved).toBe("original");
});

test("a buffered upload retains the media type used by Field.file().accept()", async () => {
	const app = new App().use(
		Route.post("/upload")
			.fields({ photo: Field.file().accept(["image/png"]) })
			.use(async (c) => {
				const result = await c.data();
				if (result.issues) return c.json(result.issues, 422);
				c.json({
					type: result.data.photo.type,
					contents: await result.data.photo.text(),
				});
			}),
	);
	// Bun can lose the type when buffering a streamed part (oven-sh/bun#49272).
	// Hand over the same multipart bytes on every runtime.
	const response = await app.fetch("https://example.com/upload", {
		method: Method.post,
		headers: { "content-type": "multipart/form-data; boundary=upload" },
		body: [
			"--upload",
			'Content-Disposition: form-data; name="photo"; filename="photo.png"',
			"Content-Type: image/png",
			"",
			"example bytes",
			"--upload--",
			"",
		].join("\r\n"),
	});

	const result = await response.json();
	expect(result).toEqual({ type: "image/png", contents: "example bytes" });
	expect(response.status).toBe(200);
});

describe("a body the client got wrong, which the app does not catch", () => {
	const origin = "http://localhost";
	const headers = { origin, "sec-fetch-site": "same-origin" };
	const add = Route.post("/todos")
		.fields({ text: Field.text() })
		.use(async (c) => {
			await c.data();
			c.text("saved");
		});

	test("another content type is answered 415, naming the type to send", async () => {
		const res = await new App()
			.use(add)
			.fetch(`${origin}/todos`, {
				method: "POST",
				headers: { ...headers, "content-type": "application/json" },
				body: JSON.stringify({ text: "Buy milk" }),
			});

		expect(res.status).toBe(415);
		expect(await res.text()).toContain("multipart/form-data");
	});

	test("malformed form data is answered 400", async () => {
		const res = await new App()
			.use(add)
			.fetch(`${origin}/todos`, {
				method: "POST",
				headers: {
					...headers,
					"content-type": "multipart/form-data; boundary=x",
				},
				body: "not multipart",
			});

		expect(res.status).toBe(400);
	});

	test("a body over the limit is answered 413", async () => {
		const body = new FormData();
		body.set("text", "x".repeat(2048));
		const res = await new App({ multipart: { payload: 1024 } })
			.use(add)
			.fetch(`${origin}/todos`, { method: "POST", headers, body });

		expect(res.status).toBe(413);
	});

	test("the answer keeps headers set before the error, such as for CORS", async () => {
		const res = await new App()
			.use(async (c, next) => {
				c.res.headers.set("access-control-allow-origin", "*");
				c.html("<p>page</p>");
				await next();
			}, add)
			.fetch(`${origin}/todos`, {
				method: "POST",
				headers: { ...headers, "content-type": "application/json" },
				body: "{}",
			});

		expect(res.status).toBe(415);
		expect(res.headers.get("access-control-allow-origin")).toBe("*");
		expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
	});

	test("content type and part parameter names match in any case", async () => {
		const res = await new App()
			.use(add)
			.fetch(`${origin}/todos`, {
				method: "POST",
				headers: {
					...headers,
					"content-type": 'Multipart/Form-Data; Boundary="x"',
				},
				body: '--x\r\ncontent-disposition: form-data; NAME="text"\r\n\r\nBuy milk\r\n--x--\r\n',
			});

		expect(await res.text()).toBe("saved");
	});

	test("middleware that catches errors gets the app's, not a client's body mistake", async () => {
		const caught: unknown[] = [];
		const errors: Middleware = async (c, next) => {
			try {
				await next();
			} catch (error) {
				caught.push(error);
				c.text("Something went wrong", 500);
			}
		};
		const send = (app: App, path: string) =>
			app.fetch(`${origin}${path}`, {
				method: "POST",
				headers: { ...headers, "content-type": "application/json" },
				body: "{}",
			});

		// answered where the route read the body, before global middleware
		const res = await send(new App().use(errors, add), "/todos");
		expect(res.status).toBe(415);
		expect(caught).toHaveLength(0);

		// the route's own middleware can still catch it, to answer differently
		const custom = Route.post("/custom")
			.fields({ text: Field.text() })
			.use(
				async (c, next) => {
					try {
						await next();
					} catch (error) {
						caught.push(error);
						c.text("Send a form", 422);
					}
				},
				async (c) => void (await c.data()),
			);
		expect((await send(new App().use(errors, custom), "/custom")).status).toBe(
			422,
		);
		// told apart from the app's own errors by its class
		expect(caught).toEqual([expect.any(Multipart.Unsupported)]);
		expect(caught[0]).toBeInstanceOf(Multipart.Malformed);

		// and an error of the app's reaches the middleware
		const broken = Route.post("/broken").use(() => {
			throw new Error("bug");
		});
		expect((await send(new App().use(errors, broken), "/broken")).status).toBe(
			500,
		);
		expect(caught).toHaveLength(2);
	});

	test("other errors still throw", async () => {
		const broken = Route.get("/broken").use(() => {
			throw new Error("bug");
		});

		await expect(
			new App().use(broken).fetch(`${origin}/broken`),
		).rejects.toThrow("bug");
	});
});
