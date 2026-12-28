import { Codec, Header } from "./index.js";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * @param chunks Chunks the body is read in
 * @returns The body, and whether it was cancelled
 */
const body = (...chunks: Uint8Array[]) => {
	const state = { cancelled: false, body: null as ReadableStream | null };
	state.body = new ReadableStream<Uint8Array>({
		pull(c) {
			const chunk = chunks.shift();
			if (chunk) c.enqueue(chunk);
			else c.close();
		},
		cancel() {
			state.cancelled = true;
		},
	});
	return state as { cancelled: boolean; body: ReadableStream<Uint8Array> };
};

const bytes = (text: string) => Codec.encode(text);

describe("Codec.read", () => {
	test("no body is empty", async () => {
		expect(await Codec.read(null, 10)).toEqual(new Uint8Array());
		expect(await Codec.read(body().body, 10)).toEqual(new Uint8Array());
	});

	test("a body of one chunk is that chunk", async () => {
		const chunk = bytes("hello");
		expect(await Codec.read(body(chunk).body, 10)).toBe(chunk);
	});

	test("chunks are joined in order, up to the limit", async () => {
		const read = await Codec.read(
			body(bytes("ab"), bytes("cde"), bytes(""), bytes("fghij")).body,
			10,
		);
		expect(Codec.decode(read)).toBe("abcdefghij");
		expect(read!.length).toBe(10);
	});

	test("many chunks grow the bytes they are copied into", async () => {
		const chunks = Array.from({ length: 100 }, (_, i) => bytes(`${i % 10}`));
		const read = await Codec.read(body(...chunks).body, 1000);
		expect(Codec.decode(read)).toBe("0123456789".repeat(10));
	});

	test("small, many, and large chunks are read the same", async () => {
		for (const sizes of [
			[1, 0, 40_000, 2],
			[40_000, 40_000, 5],
			[...new Array(200).fill(3), 70_000, 0, 9],
			[0, 0],
		]) {
			const chunks = sizes.map((size, i) => new Uint8Array(size).fill(i));
			const whole = Buffer.concat(chunks);
			const read = await Codec.read(body(...chunks).body, whole.length);
			expect(Buffer.compare(read!, whole)).toBe(0);
			expect(
				await Codec.read(body(...chunks).body, whole.length - 1),
			).toBeUndefined();
		}
	});

	test("a body over the limit is cancelled", async () => {
		for (const chunks of [
			[bytes("hello world")],
			[bytes("hello"), bytes(" world")],
		]) {
			const state = body(...chunks);
			expect(await Codec.read(state.body, 10)).toBeUndefined();
			expect(state.cancelled).toBe(true);
		}
	});
});

describe("Header.quality", () => {
	test("a type asked for by name, in any case, and not by a wildcard", () => {
		const browser =
			"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
		expect(Header.quality(browser, "text/markdown", true)).toBe(0);
		expect(Header.quality(browser, "text/markdown")).toBe(0.8);
		expect(Header.quality("Text/Markdown;q=0.5", "text/markdown", true)).toBe(
			0.5,
		);
	});
});

// V8 reads the private names of a class with more than 73 wrongly from a
// compile cache in Node 22 and 24, which crashes the import, or a call later
test("no class has more private names than V8 can cache", () => {
	const src = join(import.meta.dirname, "..");
	const counts: Record<string, number> = {};

	for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
		if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;

		const [, ...classes] = readFileSync(join(src, file), "utf8").split(
			/^(?=(?:export )?(?:abstract )?class )/m,
		);
		for (const text of classes)
			counts[`${file} ${/class (\w+)/.exec(text)![1]}`] = new Set(
				Array.from(
					text.matchAll(/^\t(?:[a-z]+ )*\*?(#\w+)/gm),
					([, name]) => name,
				),
			).size;
	}

	// they are counted
	expect(Object.keys(counts).length).toBeGreaterThan(30);
	expect(Math.max(...Object.values(counts))).toBeGreaterThan(40);
	expect(Object.entries(counts).filter(([, count]) => count > 70)).toEqual([]);
});

test("text of any length is encoded whole, each time into its own bytes", () => {
	const encoder = new TextEncoder();
	const first = Codec.encode("first");

	for (const text of ["", "a", "é", "€", "😀", "\ud83d"])
		for (const length of [1, 21845, 21846, 70000]) {
			const long = text.repeat(length);
			// far faster than comparing the arrays
			expect(Buffer.compare(Codec.encode(long), encoder.encode(long))).toBe(0);
		}

	expect(first).toEqual(encoder.encode("first"));
	expect(first.buffer.byteLength).toBe(5);
});
