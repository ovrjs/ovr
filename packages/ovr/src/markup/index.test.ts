import { JSX } from "../jsx/index.js";
import { Render } from "../render/index.js";
import { describe, expect, expectTypeOf, test, vi } from "vitest";

const deferred = () => {
	let resolve!: (value: string) => void;

	return { promise: new Promise<string>((r) => (resolve = r)), resolve };
};

test("a render is made for markup or for Markdown, with one or the other", async () => {
	const element = () => jsx("p", { children: "a < b" });

	expect(await new Render({ markup: element() }).string()).toBe(
		"<p>a &lt; b</p>",
	);
	expect(await new Render({ markdown: element() }).string()).toBe("a \\< b\n");
	// text that is not markup, as it is
	expect(await new Render({ markup: "a < b" }, { raw: true }).string()).toBe(
		"a < b",
	);
	// a render as a child renders its element in place
	expect(
		await new Render({
			markup: jsx("div", { children: new Render({ markdown: element() }) }),
		}).string(),
	).toBe("<div><p>a &lt; b</p></div>");

	// @ts-expect-error neither
	void (() => new Render({}));
	// @ts-expect-error an option of the other
	void (() => new Render({ markup: "" }, { base: "https://example.com" }));
});

test("raw is for the page, for agents, or for both", async () => {
	const both = (chunk: Render.Chunk) =>
		Promise.all([
			new Render({
				markup: jsx("p", { children: ["a", chunk, "b"] }),
			}).string(),
			new Render({
				markdown: jsx("p", { children: ["a", chunk, "b"] }),
			}).string(),
		]);

	// markup alone is what agents get too, since Markdown can hold it
	expect(await both(Render.raw({ markup: "<b>x</b>" }))).toEqual([
		"<p>a<b>x</b>b</p>",
		"a<b>x</b>b\n",
	]);
	expect(
		await both(Render.raw({ markup: "<b>x</b>", markdown: "**x**" })),
	).toEqual(["<p>a<b>x</b>b</p>", "a**x**b\n"]);
	expect(await both(Render.raw({ markdown: " · " }))).toEqual([
		"<p>ab</p>",
		"a · b\n",
	]);
	expect(await both(Render.raw({ markup: "<i>!</i>", markdown: "" }))).toEqual([
		"<p>a<i>!</i>b</p>",
		"ab\n",
	]);
	// one or the other, at least
	// @ts-expect-error neither
	void (() => Render.raw({}));
});

test("escape content", () => {
	const escaped = Render.escape({
		markup: `&<script>console.log("hello")</script>`,
	});

	expect(escaped.includes("&amp")).toBe(true);
	expect(escaped.includes("<")).toBe(false);
});

test("escaped Markdown reads as the text it was", async () => {
	const escape = (markdown: string) => Render.escape({ markdown });

	expect(escape("plain text")).toBe("plain text");
	expect(escape("2 * 3 and [a](b) `c` <b>")).toBe(
		"2 \\* 3 and \\[a\\](b) \\`c\\` \\<b>",
	);
	// what would start a block, on each line
	expect(
		escape("# not a heading\n> not a quote\n1. not a list\n- nor this"),
	).toBe("\\# not a heading\n\\> not a quote\n1\\. not a list\n\\- nor this");
	expect(escape("snake_case and ~/home")).toBe("snake_case and ~/home");

	// a title that writes Markdown is only text, in a render and when read back
	const title = "Soup *with* [a link](https://example.com)";
	const page = jsx("p", {
		children: Render.raw({
			markup: `<b>${Render.escape({ markup: title })}</b>`,
			markdown: `**${escape(title)}**`,
		}),
	});
	expect(await new Render({ markdown: page }).string()).toBe(
		"**Soup \\*with\\* \\[a link\\](https://example.com)**\n",
	);

	// one of them, as one call gives one string
	// @ts-expect-error two
	void (() => Render.escape({ markup: "a", markdown: "a" }));
	// @ts-expect-error none
	void (() => Render.escape({}));
});

test("a script takes a media type for a block of data", async () => {
	const props: JSX.IntrinsicElements["script"] = {
		type: "application/ld+json",
		children: Render.raw({ markup: '{"@type":"Recipe"}' }),
	};

	expect(await new Render({ markup: JSX.jsx("script", props) }).string()).toBe(
		'<script type="application/ld+json">{"@type":"Recipe"}</script>',
	);
});

test("escape attribute", () => {
	const escaped = Render.escape({
		attr: `&<script>console.log("hello")</script>`,
	});

	expect(escaped.includes("&amp")).toBe(true);
	expect(escaped.includes("<")).toBe(false);
	expect(escaped.includes('"')).toBe(false);
});

test("a name that would break its tag is left out, as is a script link", async () => {
	const props = {
		"onmouseover=alert(1) x": true,
		'a"><img src=x onerror=alert(1)>': "1",
		"@click": "open = true",
		href: " \tJava\nScript:alert(1)",
		formAction: "javascript:alert(1)",
		action: "/save",
	};
	expect(await new Render({ markup: jsx("a", props) }).string()).toBe(
		'<a @click="open = true" action="/save"></a>',
	);
	await expect(
		new Render({ markup: jsx("img src=x onerror=alert(1)", {}) }).string(),
	).rejects.toThrow("Invalid tag name");
});

test("fragment", () => {
	const children = ["Hello", ", world!"];
	expect(JSX.Fragment({ children })).toBe(children);
});

test("generators preserve trusted HTML and escape ordinary children", async () => {
	function* sync() {
		yield Render.raw({ markup: "<b>trusted</b>" });
		yield "<&";
	}
	async function* async() {
		yield Render.raw({ markup: "<b>trusted</b>" });
		yield "<&";
	}
	for (const element of [sync(), async()]) {
		expect(
			(await Array.fromAsync(new Render({ markup: element }))).join(""),
		).toBe("<b>trusted</b>&lt;&amp;");
	}
});

test("a render of markup yields strings", async () => {
	const chunks = await Array.fromAsync(
		new Render({ markup: jsx("p", { children: "<b>" }) }),
	);

	expectTypeOf(chunks).toEqualTypeOf<string[]>();
	// an element of text alone is one chunk with its tags
	expect(chunks).toStrictEqual(["<p>&lt;b></p>"]);
});

test("a render of markup as a child renders its element in place", async () => {
	const child = new Render({ markup: jsx("b", { children: "x & y" }) });

	expect(
		await new Render({ markup: jsx("div", { children: child }) }).string(),
	).toBe("<div><b>x &amp; y</b></div>");
});

test("parallel children render in source order", async () => {
	const first = deferred();
	const second = deferred();
	const started: number[] = [];
	const render = new Render({
		markup: [
			() => {
				started.push(1);
				return first.promise;
			},
			() => {
				started.push(2);
				return second.promise;
			},
		],
	})[Symbol.asyncIterator]();
	const pending = render.next();

	await vi.waitFor(() => expect(started).toStrictEqual([1, 2]));

	second.resolve("second");
	first.resolve("first");

	expect(String((await pending).value)).toBe("first");
	expect(String((await render.next()).value)).toBe("second");
	expect((await render.next()).done).toBe(true);
});

test("parallel child errors close sibling generators", async () => {
	let closed = false;

	async function* sibling() {
		try {
			yield "sibling";
		} finally {
			closed = true;
		}
	}

	await expect(
		Array.fromAsync(
			new Render({
				markup: [
					async () => {
						throw new Error("failed");
					},
					sibling(),
				],
			}),
		),
	).rejects.toThrow("failed");
	expect(closed).toBe(true);
});

test("a long list is sent in pieces, whole and in order around one that waits", async () => {
	const text = "é & ".repeat(100);
	const list = () =>
		jsx("ul", {
			children: Array.from({ length: 600 }, (_, i) =>
				i === 300
					? async () => "waited"
					: jsx("li", { children: `${i} ${text}` }),
			),
		});
	const expected = `<ul>${Array.from({ length: 600 }, (_, i) =>
		i === 300 ? "waited" : `<li>${i} ${text.replaceAll("&", "&amp;")}</li>`,
	).join("")}</ul>`;

	expect(await new Render({ markup: list() }).string()).toBe(expected);

	const chunks: Uint8Array[] = [];
	for await (const chunk of new Render({ markup: list() }).stream())
		chunks.push(chunk);
	expect(Buffer.concat(chunks).toString()).toBe(expected);
	// never the whole list at once
	expect(Math.max(...chunks.map((chunk) => chunk.length))).toBeLessThan(
		Buffer.byteLength(expected) / 2,
	);
});

test("a character split between children is streamed whole", async () => {
	const text = "a".repeat(65535);
	// its two halves
	const [first, second] = ["🍋".charAt(0), "🍋".charAt(1)];

	for (const [children, expected] of [
		[[first, second], "🍋"],
		// where a long list is split
		[[text, first, second, "b"], `${text}🍋b`],
		[[[text, first], second], `${text}🍋`],
		// the rest renders later
		[[first, async () => second], "🍋"],
		[["a", first, async () => second], "a🍋"],
		// the rest never comes
		[["a", first, async () => "b"], "a\ufffdb"],
		[["a", first], "a\ufffd"],
	] as const)
		expect(
			await new Response(new Render({ markup: children }).stream()).text(),
		).toBe(expected);
});

test("a chunk rendered more than once is never changed", async () => {
	const star = Render.raw({ markup: "★" });
	const later = new Promise((resolve) => setTimeout(() => resolve("a"), 5));

	// the second child renders while the first waits, so its chunks are queued
	expect(await new Render({ markup: [later, [star, "b"]] }).string()).toBe(
		"a★b",
	);
	expect(await new Render({ markup: [star, star] }).string()).toBe("★★");
});

const { jsx } = JSX;

/**
 * @param stream Stream of markup
 * @returns Each chunk of the stream as text
 */
const chunks = async (stream: ReadableStream<Uint8Array>) => {
	const decoder = new TextDecoder();
	const text: string[] = [];
	for await (const chunk of stream) text.push(decoder.decode(chunk));
	return text;
};

describe("elements", () => {
	test("an element is the generator of its chunks", async () => {
		const element = jsx("p", { class: "a", children: ["x", jsx("br", {})] });

		expect(Symbol.asyncIterator in element).toBe(true);
		expect((await element.next()).value?.toString()).toBe('<p class="a">');
		expect((await Array.fromAsync(element)).map(String)).toStrictEqual([
			"x",
			"<br>",
			"</p>",
		]);
		expect((await element.next()).done).toBe(true);
	});

	test("an element renders once, like the generator it is", async () => {
		const element = jsx("p", { children: "x" });

		function* twice() {
			yield element;
			yield element;
		}

		expect(await new Render({ markup: twice() }).string()).toBe("<p>x</p>");
		expect(await new Render({ markup: element }).string()).toBe("");

		const returned = jsx("p", { children: "x" });
		await returned.return();
		expect(await new Render({ markup: returned }).string()).toBe("");
	});

	test("a component is called when it is rendered, not when it is created", async () => {
		let calls = 0;
		const element = jsx(() => {
			calls++;
			return "x";
		}, {});

		expect(calls).toBe(0);
		expect(await new Render({ markup: element }).string()).toBe("x");
		expect(calls).toBe(1);
	});

	test("an element is markup in content that is not, and escapes its own text", async () => {
		expect(
			await new Render(
				{ markup: ["<b>", jsx("p", { children: "<i>" })] },
				{ raw: true },
			).string(),
		).toBe("<b><p>&lt;i></p>");
	});

	test("a void element with children is written with its end tag", async () => {
		expect(await new Render({ markup: jsx("link", {}) }).string()).toBe(
			"<link>",
		);
		expect(
			await new Render({ markup: jsx("link", { children: "x" }) }).string(),
		).toBe("<link>x</link>");
	});

	test("only the element itself is called or awaited, not what it resolves to", async () => {
		const inner = () => "x";

		expect(await new Render({ markup: () => inner }).string()).toBe(
			String(inner),
		);
		expect(await new Render({ markup: Promise.resolve(inner) }).string()).toBe(
			String(inner),
		);
		expect(
			await new Render({ markup: () => Promise.resolve("x") }).string(),
		).toBe("x");
	});

	test("renders elements nested far deeper than the call stack", async () => {
		let element: JSX.Element = "x";
		for (let i = 0; i < 20_000; i++) element = jsx("b", { children: element });

		const markup = await new Render({ markup: element }).string();

		expect(markup.length).toBe(20_000 * 7 + 1);
		expect(markup.startsWith("<b><b>")).toBe(true);
		expect(markup.endsWith("</b></b>")).toBe(true);
	});
});

describe("order and laziness", () => {
	test("a generator is read no faster than its chunks are", async () => {
		let read = 0;

		function* rows() {
			for (;;) yield jsx("li", { children: read++ });
		}

		const render = new Render({ markup: jsx("ul", { children: rows() }) })[
			Symbol.asyncIterator
		]();

		// <ul>, then each of two rows, one chunk each
		for (let i = 0; i < 3; i++) await render.next();

		expect(read).toBe(2);
		await render.return();
	});

	test("a generator after the current child is read as the current one is, not ahead of it", async () => {
		let read = 0;

		function* rows() {
			for (;;) yield String(read++);
		}

		const render = new Render({
			markup: [
				jsx("header", { children: ["a", "b", "c", "d", "e", "f"] }),
				rows(),
			],
		})[Symbol.asyncIterator]();

		for (let i = 0; i < 4; i++) await render.next();

		expect(read).toBeGreaterThan(0);
		expect(read).toBeLessThan(10);
		await render.return();
	});

	test("what a later child waits for starts while an earlier one is waited for", async () => {
		const first = deferred();
		let started = false;

		const pending = new Render({
			markup: [
				first.promise,
				jsx("section", {
					children: jsx("div", {
						children: async () => {
							started = true;
							return "second";
						},
					}),
				}),
			],
		}).string();

		await vi.waitFor(() => expect(started).toBe(true));
		first.resolve("first");

		expect(await pending).toBe("first<section><div>second</div></section>");
	});

	test("a step goes on through each wait to its chunk without being read", async () => {
		const first = deferred();
		const reached: number[] = [];

		const Third = () => {
			reached.push(3);
			return "second";
		};
		const Second = async () => {
			reached.push(2);
			await new Promise((resolve) => setTimeout(resolve, 1));
			return jsx(Third, {});
		};
		const First = async () => {
			reached.push(1);
			await Promise.resolve();
			return jsx(Second, {});
		};

		const render = new Render({ markup: [first.promise, jsx(First, {})] })[
			Symbol.asyncIterator
		]();
		const pending = render.next();

		await vi.waitFor(() => expect(reached).toStrictEqual([1, 2, 3]));
		first.resolve("first");

		expect(String((await pending).value)).toBe("first");
		expect(String((await render.next()).value)).toBe("second");
	});

	test("children nested in arrays render in source order", async () => {
		const slow = (text: string, ms: number) =>
			new Promise<string>((resolve) => setTimeout(() => resolve(text), ms));

		expect(
			await new Render({
				markup: [
					[
						slow("a", 6),
						"b",
						[slow("c", 1), jsx("i", { children: slow("d", 3) })],
					],
					jsx("p", { children: ["e", slow("f", 2), ["g", slow("h", 4)]] }),
					"i",
				],
			}).string(),
		).toBe("abc<i>d</i><p>efgh</p>i");
	});

	test("many children that each wait take about as long as one of them", async () => {
		const count = 20_000;
		const wait = () =>
			new Promise<string>((resolve) => setTimeout(() => resolve("x"), 5));
		const started = performance.now();
		const markup = await new Render({
			markup: Array.from({ length: count }, () =>
				jsx("li", { children: wait }),
			),
		}).string();

		// looking at every child as each one resolves takes seconds
		expect(performance.now() - started).toBeLessThan(1000);
		expect(markup.length).toBe(count * "<li>x</li>".length);
	});
});

describe("failing and stopping", () => {
	test("an error is thrown after the chunks before it", async () => {
		const render = new Render({
			markup: jsx("p", {
				children: [
					"before",
					() => {
						throw new Error("failed");
					},
				],
			}),
		})[Symbol.asyncIterator]();

		expect(String((await render.next()).value)).toBe("<p>");
		await expect(Array.fromAsync(render)).rejects.toThrow("failed");
	});

	test("a failure closes generators at any depth, whether read or waiting", async () => {
		const closed: string[] = [];

		function* sync() {
			try {
				yield "a";
				yield "b";
			} finally {
				closed.push("sync");
			}
		}
		async function* waiting() {
			try {
				yield "c";
				await new Promise((resolve) => setTimeout(resolve, 5));
				yield "d";
			} finally {
				closed.push("waiting");
			}
		}

		await expect(
			new Render({
				markup: [
					jsx("div", { children: [sync(), jsx("p", { children: waiting() })] }),
					new Promise((_, reject) =>
						setTimeout(() => reject(new Error("failed")), 1),
					),
				],
			}).string(),
		).rejects.toThrow("failed");
		expect(closed.sort()).toStrictEqual(["sync", "waiting"]);
	});

	test("a render that is not read to its end closes its generators", async () => {
		let closed = 0;

		function* rows() {
			try {
				for (;;) yield "row";
			} finally {
				closed++;
			}
		}

		const render = new Render({
			markup: jsx("ul", { children: [rows(), rows()] }),
		})[Symbol.asyncIterator]();

		for (let i = 0; i < 3; i++) await render.next();
		await render.return();

		expect(closed).toBe(2);
	});

	test("a cancelled stream closes a generator it is waiting for", async () => {
		let closed = false;

		async function* events() {
			try {
				for (;;) {
					yield "event";
					await new Promise((resolve) => setTimeout(resolve, 1));
				}
			} finally {
				closed = true;
			}
		}

		const reader = new Render({ markup: events() }).stream().getReader();
		await reader.read();
		await reader.cancel();

		expect(closed).toBe(true);
	});

	test("a promise reached by a step that was waiting is not left to reject unhandled", async () => {
		let yielded = false;

		async function* later() {
			await new Promise((resolve) => setTimeout(resolve, 2));
			yielded = true;
			// as a route that starts a query for each element it yields
			yield Promise.reject(new Error("unhandled"));
		}

		await expect(
			new Render({
				markup: [
					new Promise((_, reject) =>
						setTimeout(() => reject(new Error("failed")), 1),
					),
					later(),
				],
			}).string(),
		).rejects.toThrow("failed");
		expect(yielded).toBe(true);

		// vitest fails the run for a rejection nothing handles
		await new Promise((resolve) => setTimeout(resolve, 5));
	});
});

describe("stream", () => {
	test("sends what renders without waiting together, and what is waited for when it resolves", async () => {
		const later = deferred();
		const reader = new Render({
			markup: jsx("ul", {
				children: [
					jsx("li", { children: "a" }),
					jsx("li", { children: later.promise }),
				],
			}),
		})
			.stream()
			.getReader();
		const decoder = new TextDecoder();

		// nothing after the promise is held back for it
		expect(decoder.decode((await reader.read()).value)).toBe(
			"<ul><li>a</li><li>",
		);

		later.resolve("b");

		expect(decoder.decode((await reader.read()).value)).toBe("b</li></ul>");
		expect((await reader.read()).done).toBe(true);
	});

	test.each([
		["one list", (child: JSX.Element) => child],
		[
			"a list in a list",
			(child: JSX.Element) => jsx("div", { children: ["a", child] }),
		],
		[
			"lists three deep",
			(child: JSX.Element) =>
				jsx("div", { children: ["a", jsx("div", { children: ["b", child] })] }),
		],
	])(
		"sends the text between two waits before the second, in %s",
		async (_name, within) => {
			const first = deferred();
			const second = deferred();
			let html = "";

			const reading = (async () => {
				const decoder = new TextDecoder();

				for await (const chunk of new Render({
					markup: within(
						jsx("p", {
							children: [first.promise, " between ", second.promise],
						}),
					),
				}).stream())
					html += decoder.decode(chunk);
			})();

			// the render waits for the first before it is ready
			await new Promise((resolve) => setTimeout(resolve, 5));
			first.resolve("first");
			await new Promise((resolve) => setTimeout(resolve, 5));
			expect(html).toMatch(/<p>first between $/);

			second.resolve("second");
			await reading;
			expect(html).toContain("<p>first between second</p>");
		},
	);

	test("renders no further ahead than the stream's buffer", async () => {
		let read = 0;

		function* rows() {
			for (;;) yield jsx("li", { children: `row ${read++}` });
		}

		const reader = new Render({ markup: jsx("ul", { children: rows() }) })
			.stream()
			.getReader();
		const first = (await reader.read()).value!;

		// about the high water mark of 2kb, not all that the generator has
		expect(first.byteLength).toBeGreaterThanOrEqual(2048);
		expect(first.byteLength).toBeLessThan(2048 + 64);
		expect(read).toBeLessThan(400);
		await reader.cancel();
	});

	test("an empty chunk is not sent, a stream of bytes rejects one", async () => {
		expect(
			await chunks(
				new Render({
					markup: [
						"a",
						Render.raw({ markup: "" }),
						"b",
						Render.raw({ markup: "" }),
					],
				}).stream(),
			),
		).toStrictEqual(["ab"]);
		expect(
			await chunks(new Render({ markup: Render.raw({ markup: "" }) }).stream()),
		).toStrictEqual([]);
	});

	test("an error ends the stream after the markup before it", async () => {
		const reader = new Render({
			markup: [
				"before",
				new Promise((_, reject) =>
					setTimeout(() => reject(new Error("failed")), 1),
				),
			],
		})
			.stream()
			.getReader();

		expect(new TextDecoder().decode((await reader.read()).value)).toBe(
			"before",
		);
		await expect(reader.read()).rejects.toThrow("failed");
	});
});

describe("text and chunks", () => {
	/** @returns A page with each kind of child, some of them waited for */
	const page = () =>
		jsx("html", {
			lang: "en",
			children: [
				jsx("p", {
					class: 'a "b" & <c>',
					hidden: true,
					title: null,
					children: ["x & y", 1, 2n, null, true, ["<z>", Promise.resolve("w")]],
				}),
				jsx("img", { src: "/a.png", width: 10 }),
				(function* () {
					yield jsx("li", { children: "a" });
					yield async () => jsx("li", { children: ["b", jsx("br", {})] });
				})(),
				jsx(async () => new Set(["c", Render.raw({ markup: "<hr>" })]), {}),
				new Render({ markup: jsx("xml", { version: "1.0" }) }),
			],
		});

	test("a string, a stream, and what is iterated are the same markup", async () => {
		const markup =
			'<!doctype html><html lang="en"><p class="a &quot;b&quot; &amp; &lt;c>" hidden>x &amp; y12&lt;z>w</p>' +
			'<img src="/a.png" width="10"><li>a</li><li>b<br></li>c<hr><?xml version="1.0"?></html>';

		expect(await new Render({ markup: page() }).string()).toBe(markup);
		expect(
			(await chunks(new Render({ markup: page() }).stream())).join(""),
		).toBe(markup);
		expect(
			(await Array.fromAsync(new Render({ markup: page() }))).join(""),
		).toBe(markup);
	});

	test("what follows more text than a step writes starts before it is read", async () => {
		let started = false;
		const reader = new Render({
			markup: [
				jsx("ul", {
					children: Array.from({ length: 1000 }, (_, i) =>
						jsx("li", { children: ["row ", i] }),
					),
				}),
				jsx("section", {
					children: jsx(async () => {
						started = true;
						return "later";
					}, {}),
				}),
			],
		})
			.stream()
			.getReader();

		await reader.read();
		expect(started).toBe(true);
		await reader.cancel();
	});

	test("a wait reached after text that rejects is thrown once, and handled", async () => {
		const failing = () =>
			jsx("div", {
				children: [
					"before",
					jsx("p", {
						children: ["text", () => Promise.reject(new Error("failed"))],
					}),
				],
			});

		await expect(new Render({ markup: failing() }).string()).rejects.toThrow(
			"failed",
		);

		// cancelled with its text read and the wait not, vitest fails the run if
		// it is unhandled
		const reader = new Render({ markup: failing() }).stream().getReader();
		expect(new TextDecoder().decode((await reader.read()).value)).toBe(
			"<div>before<p>text",
		);
		await reader.cancel().catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 5));
	});
});

describe("markup nested without end", () => {
	/** A reply to a reply, `depth` deep, each in a list with text on both sides */
	const Reply = ({ depth }: { depth: number }): JSX.Element =>
		jsx("li", {
			children: [
				jsx("p", { children: `r${depth}` }),
				depth > 1 &&
					jsx("ul", { children: [jsx(Reply, { depth: depth - 1 })] }),
				"end",
			],
		});

	/** The same markup, without rendering it */
	const markup = (depth: number) => {
		let text = "";
		for (let i = depth; i; i--)
			text += `<li><p>r${i}</p>${i > 1 ? "<ul>" : ""}`;
		return text + "end</li>" + "</ul>end</li>".repeat(depth - 1);
	};

	const depth = 3000;

	test("renders all of it", async () => {
		const page = () => new Render({ markup: jsx(Reply, { depth }) });

		expect(await page().string()).toBe(markup(depth));
		expect(await new Response(page().stream()).text()).toBe(markup(depth));

		let text = "";
		for await (const chunk of new Render({
			markup: jsx(Reply, { depth: 300 }),
		}))
			text += chunk;
		expect(text).toBe(markup(300));
	});

	test("one that waits at each level", async () => {
		const Wait = async ({ depth }: { depth: number }): Promise<JSX.Element> => [
			`${depth} `,
			depth > 1 && jsx(Wait, { depth: depth - 1 }),
		];

		expect(await new Render({ markup: jsx(Wait, { depth }) }).string()).toBe(
			Array.from({ length: depth }, (_, i) => `${depth - i} `).join(""),
		);
	});

	test("an error at the end of it is thrown", async () => {
		let element: JSX.Element = jsx(() => {
			throw new Error("deep");
		}, {});
		for (let i = depth; i--;) element = [element, "x"];

		await expect(new Render({ markup: element }).string()).rejects.toThrow(
			"deep",
		);
		// and the next render is as it was
		expect(
			await new Render({ markup: jsx(Reply, { depth: 2 }) }).string(),
		).toBe(markup(2));
	});

	test("a generator within it is closed when the reader leaves", async () => {
		const closed = vi.fn();
		function* endless() {
			try {
				for (;;) yield "x".repeat(4096);
			} finally {
				closed();
			}
		}
		let element: JSX.Element = [endless(), "x"];
		for (let i = depth; i--;) element = [element, "x"];

		const reader = new Render({ markup: element }).stream().getReader();
		await reader.read();
		await reader.cancel();

		expect(closed).toHaveBeenCalledOnce();
	});

	test("Markdown keeps its text and links, past where it stops nesting", async () => {
		const Thread = ({ depth }: { depth: number }): JSX.Element =>
			jsx("li", {
				children: [
					jsx("a", { href: `/r/${depth}`, children: `r${depth}` }),
					depth > 1 &&
						jsx("ul", { children: [jsx(Thread, { depth: depth - 1 })] }),
				],
			});
		const text = await new Render({
			markdown: [
				jsx("ul", { children: jsx(Thread, { depth }) }),
				jsx("p", { children: "After" }),
			],
		}).string();

		expect(text.startsWith("- [r3000](/r/3000)\n  - [r2999](/r/2999)\n")).toBe(
			true,
		);
		expect(text.match(/\[r\d+\]\(\/r\/\d+\)/g)).toHaveLength(depth);
		expect(text.endsWith("\n\nAfter\n")).toBe(true);
	});

	test("Markdown leaves out a form too deep to hold its fields", async () => {
		const form = () =>
			jsx("form", {
				method: "post",
				action: "/reply",
				children: [
					jsx("input", { name: "body" }),
					jsx("button", { children: "Reply" }),
				],
			});
		const page = (levels: number) => {
			let element: JSX.Element = form();
			for (let i = levels; i--;)
				element = jsx("blockquote", { children: element });
			return new Render({
				markdown: [element, jsx("p", { children: "After" })],
			}).string();
		};

		expect(await page(20)).toContain("`body`");
		const deep = await page(500);
		expect(deep).not.toContain("Reply");
		expect(deep).toContain("After");
	});
});

describe("lists written in place", () => {
	const wait = async (log: string[], name: string, value: JSX.Element) => {
		log.push(name);
		await undefined;
		log.push(`${name} done`);
		return value;
	};

	test("the rest of every list starts once a child within them waits", async () => {
		const log: string[] = [];
		const Item = (props: { name: string }) => wait(log, props.name, props.name);
		const page = jsx("main", {
			children: [
				"a & b",
				jsx("ul", {
					children: [
						1,
						jsx("li", { children: ["<", jsx(Item, { name: "one" })] }),
						jsx(Item, { name: "two" }),
					],
				}),
				jsx(Item, { name: "three" }),
				"end",
			],
		});

		expect(await new Render({ markup: page }).string()).toBe(
			"<main>a &amp; b<ul>1<li>&lt;one</li>two</ul>threeend</main>",
		);
		expect(log.slice(0, 3)).toEqual(["one", "two", "three"]);
	});

	test("the rest start when a child throws, so no promise is left to reject", async () => {
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);

		try {
			const log: string[] = [];
			const page = [
				jsx("p", {
					children: [
						jsx(() => {
							throw new Error("first");
						}, {}),
						Promise.reject(new Error("second")),
					],
				}),
				jsx(() => wait(log, "after", null), {}),
			];

			await expect(new Render({ markup: page }).string()).rejects.toThrow(
				"first",
			);
			await new Promise((resolve) => setTimeout(resolve, 5));
			expect(log).toEqual(["after", "after done"]);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			process.off("unhandledRejection", unhandled);
		}
	});

	test("generators and sets within lists keep their place, and end", async () => {
		let ended = 0;
		const generate = function* () {
			try {
				yield "g";
				yield jsx("b", { children: ["h", 2] });
			} finally {
				ended++;
			}
		};
		const page = [
			"x",
			[jsx("i", { children: ["y", generate()] }), "z"],
			new Set(["s", Promise.resolve("t")]),
			[null, false, "", 0, 5n],
		];

		expect(await new Render({ markup: page }).string()).toBe(
			"x<i>yg<b>h2</b></i>zst05",
		);
		expect(ended).toBe(1);
	});

	test("a list longer than a piece, and lists too deep for one call, are whole", async () => {
		const row = (i: number) =>
			jsx("li", { children: ["row ", i, " ", "x".repeat(40)] });
		const rows = Array.from({ length: 3000 }, (_, i) => row(i));
		const text = await new Response(
			new Render({ markup: jsx("ul", { children: [rows, "end"] }) }).stream(),
		).text();

		expect(text).toBe(
			`<ul>${Array.from({ length: 3000 }, (_, i) => `<li>row ${i} ${"x".repeat(40)}</li>`).join("")}end</ul>`,
		);

		const depth = 3000;
		const Nest = (props: { depth: number }): JSX.Element =>
			props.depth ? ["(", jsx(Nest, { depth: props.depth - 1 }), ")"] : "·";
		expect(await new Render({ markup: jsx(Nest, { depth }) }).string()).toBe(
			`${"(".repeat(depth)}·${")".repeat(depth)}`,
		);
	});
});

test("a stream sends the last end tags with the text before them", async () => {
	const pieces = async (body: JSX.Element) => {
		const sent: string[] = [];
		const decoder = new TextDecoder();
		const page = jsx("html", { children: jsx("body", { children: body }) });
		for await (const bytes of new Render({ markup: page }).stream())
			sent.push(decoder.decode(bytes));
		return sent;
	};
	const long = "x".repeat(3000);
	const list = () => [
		jsx("p", { children: long }),
		jsx("p", { children: "end" }),
	];
	const end = `<p>${long}</p><p>end</p></body></html>`;

	expect(await pieces(list())).toEqual([`<!doctype html><html><body>${end}`]);
	expect(await pieces(["a", Promise.resolve(list())])).toEqual([
		"<!doctype html><html><body>a",
		end,
	]);
});
