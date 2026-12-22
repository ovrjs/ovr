import { Multipart } from "./index.js";
import { describe, expect, expectTypeOf, it } from "vitest";

/**
 * Creates a ReadableStream that yields the provided chunks.
 * This simulates network packets arriving one by one.
 */
const streamChunks = (chunks: Uint8Array[]) =>
	new ReadableStream({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(chunk);
			}
			controller.close();
		},
	});

/**
 * Creates a multipart payload string.
 */
const multipartPayload = (
	boundary: string,
	parts: { name: string; filename?: string; content: string }[],
) => {
	const lines: string[] = [];
	for (const part of parts) {
		lines.push(`--${boundary}`);
		let disposition = `Content-Disposition: form-data; name="${part.name}"`;
		if (part.filename) {
			disposition += `; filename="${part.filename}"`;
		}
		lines.push(disposition);
		lines.push("");
		lines.push(part.content);
	}
	lines.push(`--${boundary}--`);
	// Multipart uses CRLF
	return lines.join("\r\n");
};

const BOUNDARY = "----WebKitFormBoundary7MA4YWxkTrZu0gW";

describe("MultipartParser", () => {
	describe("Basic", () => {
		it("should parse simple text fields", async () => {
			const formData = new FormData();
			formData.append("username", "alice");
			formData.append("role", "admin");

			const req = new Request("http://localhost:3000", {
				method: "POST",
				body: formData,
			});

			let i = 0;
			for await (const part of new Multipart(req)) {
				i++;

				if (part.name === "username") {
					const username = await part.text();
					expect(username).toBe("alice");
				} else if (part.name === "role") {
					const role = await part.text();
					expect(role).toBe("admin");
				}
			}

			expect(i).toBe(2);
		});

		it("should drain unused parts", async () => {
			const formData = new FormData();
			formData.append("username", "alice");
			formData.append("role", "admin");

			const req = new Request("http://localhost:3000", {
				method: "POST",
				body: formData,
			});

			let i = 0;
			for await (const part of new Multipart(req)) {
				i++;

				// skip the drain on the username part

				if (part.name === "role") {
					const role = await part.text();
					expect(role).toBe("admin");
				}
			}

			expect(i).toBe(2);
		});

		it("keeps entries whose FormData field name is empty", async () => {
			const body = new FormData();
			body.append("", "first");
			body.append("", "second");
			const request = new Request("https://example.com/", {
				method: "POST",
				body,
			});

			expect((await new Multipart(request).data()).getAll("")).toEqual([
				"first",
				"second",
			]);
		});

		it("should handle file uploads correctly", async () => {
			const formData = new FormData();
			const fileContent = "Hello world, this is a text file.";
			const file = new File([fileContent], "hello.txt", { type: "text/plain" });
			formData.append("document", file);

			const req = new Request("http://localhost:3000", {
				method: "POST",
				body: formData,
			});

			for await (const part of new Multipart(req)) {
				expect(part.name).toBe("document");
				expect(part.filename).toBe("hello.txt");
				expect(part.headers.get("content-type")).toBe("text/plain");
				const content = await part.text();
				expect(content).toBe(fileContent);
			}
		});

		it("should handle a complex mix of files and fields", async () => {
			const formData = new FormData();
			formData.append("title", "My Vacation");
			const imageFile = new File(["(binary data mockup)"], "photo.png", {
				type: "image/png",
			});
			formData.append("upload", imageFile);
			formData.append("description", "A lovely trip.");

			const req = new Request("http://localhost:3000", {
				method: "POST",
				body: formData,
			});

			let i = 0;
			for await (const part of new Multipart(req)) {
				i++;
				if (i === 1) {
					expect(part.name).toBe("title");
				} else if (i === 2) {
					expect(part.filename).toBe("photo.png");
				} else if (i === 3) {
					expect(part.name).toBe("description");
				}
			}
			expect(i).toBe(3);
		});

		it("parses a simple single-chunk multipart request", async () => {
			const payload = multipartPayload(BOUNDARY, [
				{ name: "field1", content: "value1" },
				{ name: "file1", filename: "test.txt", content: "file content" },
			]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			let i = 0;
			for await (const part of new Multipart(req)) {
				if (i === 0) {
					expect(part.name).toBe("field1");
					expect(part.filename).toBeNull();
					expect(await part.text()).toBe("value1");
				} else if (i === 1) {
					expect(part.name).toBe("file1");
					expect(part.filename).toBe("test.txt");
					expect(await part.text()).toBe("file content");
				}
				i++;
			}
			expect(i).toBe(2);
		});

		it("should work with data() method for simple text fields", async () => {
			const formData = new FormData();
			formData.append("username", "alice");
			formData.append("role", "admin");

			const req = new Request("http://localhost:3000", {
				method: "POST",
				body: formData,
			});

			const multipart = new Multipart(req);
			const data = await multipart.data();

			expect(data.get("username")).toBe("alice");
			expect(data.get("role")).toBe("admin");
		});

		it("should handle files in data()", async () => {
			const formData = new FormData();
			const fileContent = "file content";
			const file = new File([fileContent], "test.txt", { type: "text/plain" });
			formData.append("file", file);

			const req = new Request("http://localhost:3000", {
				method: "POST",
				body: formData,
			});

			const data = await new Multipart(req).data();
			const f = data.get("file") as File;
			expect(f.name).toBe("test.txt");
			expect(await f.text()).toBe(fileContent);
		});

		it("should handle mixed fields and files in data()", async () => {
			const formData = new FormData();
			formData.append("title", "My Vacation");
			const imageFile = new File(["(binary data mockup)"], "photo.png", {
				type: "image/png",
			});
			formData.append("upload", imageFile);
			formData.append("description", "A lovely trip.");

			const req = new Request("http://localhost:3000", {
				method: "POST",
				body: formData,
			});

			const data = await new Multipart(req).data();
			expect(data.get("title")).toBe("My Vacation");
			const f = data.get("upload") as File;
			expect(f.name).toBe("photo.png");
			expect(data.get("description")).toBe("A lovely trip.");
		});
	});

	describe("Streaming & Boundary Edge Cases", () => {
		const fieldName = "my_field";
		const fieldValue = "some_data_value";

		// Construct the raw bytes exactly as they appear on the wire
		const rawPayloadString = [
			`--${BOUNDARY}`,
			`Content-Disposition: form-data; name="${fieldName}"`,
			``,
			fieldValue,
			`--${BOUNDARY}--`,
		].join("\r\n");

		const rawBytes = new TextEncoder().encode(rawPayloadString);

		/**
		 * This test iterates through EVERY possible split position in the payload.
		 * It splits the payload into two chunks: [0...i] and [i...end].
		 * This guarantees we test splitting the boundary characters (-, \r, \n)
		 * at every possible index.
		 */
		it("handles boundary split across two chunks at every possible index", async () => {
			// We skip index 0 and length to ensure we actually have 2 chunks
			for (let i = 1; i < rawBytes.length; i++) {
				const chunk1 = rawBytes.slice(0, i);
				const chunk2 = rawBytes.slice(i);

				const req = new Request("http://localhost", {
					method: "POST",
					headers: {
						"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
					},
					body: streamChunks([chunk1, chunk2]),
					// @ts-expect-error - required for streaming
					duplex: "half",
				});

				let partCount = 0;

				for await (const part of new Multipart(req)) {
					partCount++;
					expect(part.name).toBe(fieldName);
					const content = await part.text();
					expect(content).toBe(fieldValue);
				}

				const byte = rawBytes[i];
				if (byte == null) throw new Error(`Expected byte at index ${i}`);

				expect(
					partCount,
					`Failed when split at index ${i} ('${String.fromCharCode(byte)}')`,
				).toBe(1);
			}
		});

		it('handles the "False Positive" boundary edge case', async () => {
			// This is a tricky case where the data ends with something that LOOKS like
			// the start of a boundary, but isn't. The parser needs to back off and yield
			// the data instead of hanging waiting for the rest of the boundary.

			// \r\n- is the start of a boundary sequence
			const trickyValue = "data_ending_with_\r\n-";

			const payload = multipartPayload(BOUNDARY, [
				{ name: "tricky", content: trickyValue },
			]);

			// We force a split exactly after the \r\n- to confuse the parser
			// The parser buffer will end in \r\n-. It might pause, expecting more boundary chars.
			// The next chunk will be part of the boundary, but NOT completing the *previous* incomplete sequence.
			const splitIndex = payload.indexOf(trickyValue) + trickyValue.length;

			const encoder = new TextEncoder();
			const chunk1 = encoder.encode(payload.slice(0, splitIndex)); // ends in \r\n-
			const chunk2 = encoder.encode(payload.slice(splitIndex)); // starts with \r\n--boundary...

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks([chunk1, chunk2]),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			for await (const part of new Multipart(req)) {
				const reader = part.body?.getReader();

				let i = 0;
				while (true) {
					const next = await reader?.read();

					if (next?.done) break;

					const text = new TextDecoder().decode(next?.value);

					if (i++ === 0) {
						expect(text).toBe(trickyValue.slice(0, -3));
					} else if (i === 1) {
						expect(text).toBe(trickyValue.slice(-3));
					}
				}
			}
		});

		it("handles extreme fragmentation (1 byte chunks)", async () => {
			const chunks: Uint8Array[] = [];
			for (let i = 0; i < rawBytes.length; i++) {
				chunks.push(rawBytes.slice(i, i + 1));
			}

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks(chunks),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			let found = false;

			for await (const part of new Multipart(req)) {
				const body = await part.text();
				expect(body).toBe(fieldValue);
				found = true;
			}
			expect(found).toBe(true);
		});
	});

	describe("Binary Data & Large Payload", () => {
		it("correctly reassembles binary data split across chunks", async () => {
			// Generate a 10KB binary buffer
			const binaryData = new Uint8Array(10 * 1024);
			for (let i = 0; i < binaryData.length; i++) binaryData[i] = i % 255;

			// Construct multipart manually with binary data
			const encoder = new TextEncoder();
			const header = encoder.encode(
				`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="bin.dat"\r\n\r\n`,
			);
			const footer = encoder.encode(`\r\n--${BOUNDARY}--`);

			// We create a stream that yields: Header -> Half Data -> Half Data -> Footer
			const mid = Math.floor(binaryData.length / 2);
			const chunk1 = binaryData.slice(0, mid);
			const chunk2 = binaryData.slice(mid);

			const stream = streamChunks([header, chunk1, chunk2, footer]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: stream,
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			for await (const part of new Multipart(req)) {
				expect(part.filename).toBe("bin.dat");

				// Read bytes directly
				const result = await part.bytes();

				expect(result.length).toBe(binaryData.length);
				expect(result).toEqual(binaryData);
			}
		});
	});

	describe("Headers Parsing", () => {
		it("handles headers split across chunks", async () => {
			const headerPart1 = `--${BOUNDARY}\r\nContent-Disposition: form-`;
			const headerPart2 = `data; name="splitHeader"\r\n\r\nvalue\r\n--${BOUNDARY}--`;

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks([
					new TextEncoder().encode(headerPart1),
					new TextEncoder().encode(headerPart2),
				]),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			for await (const part of new Multipart(req)) {
				expect(part.name).toBe("splitHeader");
				expect(await part.text()).toBe("value");
			}
		});

		it("ignores preamble and epilogue data", async () => {
			const preamble = "This is preamble text that should be ignored\r\n";
			const epilogue = "\r\nThis is epilogue text";

			const payload = multipartPayload(BOUNDARY, [
				{ name: "data", content: "foo" },
			]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: preamble + payload + epilogue,
			});

			let count = 0;
			for await (const part of new Multipart(req)) {
				expect(part.name).toBe("data");
				expect(await part.text()).toBe("foo");
				count++;
			}
			expect(count).toBe(1);
		});
	});

	describe("Epilogue Handling", () => {
		const BOUNDARY = "----WebKitFormBoundary7MA4YWxkTrZu0gW";
		const ONE_MB = 1024 * 1024;

		it("ignores epilogue after closing boundary", async () => {
			const epilogue =
				"\r\nThis is epilogue text that should be ignored.\r\nIt contains a fake header-like line: Foo: bar\r\n\r\nAnd even a CRLF: \r\n\r\nBut no extra parts.";
			const payload =
				multipartPayload(BOUNDARY, [{ name: "data", content: "foo" }]) +
				epilogue;

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			let count = 0;
			for await (const part of new Multipart(req)) {
				expect(part.name).toBe("data");
				expect(await part.text()).toBe("foo");
				count++;
			}
			expect(count).toBe(1);

			// Verify entire body consumed (epilogue drained)
			expect(req.bodyUsed).toBe(true);
		});

		it("handles chunked epilogue without extra parts", async () => {
			const epilogue =
				"Chunked epilogue with CRLF\r\n\r\nand boundary mimic: --notreal\r\n";
			const payload = multipartPayload(BOUNDARY, [
				{ name: "chunked", content: "bar" },
			]);

			const encoder = new TextEncoder();
			const closingIndex = payload.indexOf(`--${BOUNDARY}--`);
			const chunk1 = encoder.encode(
				payload.slice(0, closingIndex + `--${BOUNDARY}--`.length + 2),
			); // Up to \r\n after closing
			const chunk2 = encoder.encode(epilogue.slice(0, epilogue.length / 2));
			const chunk3 = encoder.encode(epilogue.slice(epilogue.length / 2));

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks([chunk1, chunk2, chunk3]),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			let count = 0;
			for await (const part of new Multipart(req)) {
				expect(part.name).toBe("chunked");
				expect(await part.text()).toBe("bar");
				count++;
			}
			expect(count).toBe(1);

			// Verify entire body consumed
			expect(req.bodyUsed).toBe(true);
		});

		it("enforces size limit on large epilogue", async () => {
			const smallContent = "small valid part";
			const payload = multipartPayload(BOUNDARY, [
				{ name: "data", content: smallContent },
			]);

			const encoder = new TextEncoder();
			const payloadBytes = encoder.encode(payload);

			// Epilogue: Two chunks—first under limit, second tips over
			const epilogueChunk1 = encoder.encode("a".repeat(500 * 1024)); // 500KB (under 1MB total)
			const epilogueChunk2 = encoder.encode("a".repeat(600 * 1024)); // 600KB (total >1MB)

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks([payloadBytes, epilogueChunk1, epilogueChunk2]),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			let partCount = 0;
			const consume = async () => {
				for await (const part of new Multipart(req, { payload: ONE_MB })) {
					expect(part.name).toBe("data");
					expect(await part.text()).toBe(smallContent);
					partCount++;
				}
			};

			// Should parse the part, then throw during epilogue drain
			await expect(consume()).rejects.toThrow(RangeError);
			expect(partCount).toBe(1);
		});
	});

	describe("Limits", () => {
		const BOUNDARY = "----WebKitFormBoundary7MA4YWxkTrZu0gW";
		const ONE_MB = 1024 * 1024;

		it("uses default payload limit (16MB) and throws on exceed", async () => {
			// Create a payload slightly over 16MB (multipart overhead ~few KB, so content >16MB safe)
			const oversizedContent = "a".repeat(16 * ONE_MB);
			const payload = multipartPayload(BOUNDARY, [
				{ name: "oversized", content: oversizedContent },
			]);

			const encoder = new TextEncoder();
			const payloadBytes = encoder.encode(payload);

			// Stream in 1MB chunks to avoid memory limit issues and simulate network
			const chunkSize = ONE_MB;
			const chunks: Uint8Array[] = [];
			for (let i = 0; i < payloadBytes.length; i += chunkSize) {
				chunks.push(payloadBytes.slice(i, i + chunkSize));
			}

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks(chunks),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			await expect(async () => {
				for await (const part of new Multipart(req)) {
					void part;
					// Intentionally empty to trigger full drain and size check
				}
			}).rejects.toThrow("Payload Too Large");
		});

		it("keeps the default limit for an unset environment variable", async () => {
			const parts = Array.from({ length: 1001 }, () => ({
				name: "a",
				content: "",
			}));
			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: multipartPayload(BOUNDARY, parts),
			});

			await expect(async () => {
				for await (const part of new Multipart(req, {
					parts: Number(process.env.OVR_UNSET_PARTS),
				}))
					void part;
			}).rejects.toThrow("Too Many Parts");
		});

		it("uses default payload limit (16MB) and succeeds on smaller size", async () => {
			const content = "a".repeat(15.99 * ONE_MB);
			const payload = multipartPayload(BOUNDARY, [
				{ name: "oversized", content },
			]);

			const encoder = new TextEncoder();
			const payloadBytes = encoder.encode(payload);

			// Stream in 1MB chunks to avoid memory limit issues and simulate network
			const chunkSize = ONE_MB;
			const chunks: Uint8Array[] = [];
			for (let i = 0; i < payloadBytes.length; i += chunkSize) {
				chunks.push(payloadBytes.slice(i, i + chunkSize));
			}

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks(chunks),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			let partCount = 0;
			for await (const part of new Multipart(req)) {
				partCount++;
				expect(part.name).toBe("oversized");
				expect(await part.text()).toBe(content);
			}
			expect(partCount).toBe(1);
		});

		it("uses default memory limit (4MB) and throws on oversized chunk", async () => {
			// Single chunk >4MB: header + huge data + footer, but data chunk itself >4MB
			const hugeData = new Uint8Array(5 * ONE_MB); // Pure binary > memory
			for (let i = 0; i < hugeData.length; i++) hugeData[i] = i % 256;

			const encoder = new TextEncoder();
			const header = encoder.encode(
				`--${BOUNDARY}\r\nContent-Disposition: form-data; name="huge"; filename="big.bin"\r\n\r\n`,
			);
			const footer = encoder.encode(`\r\n--${BOUNDARY}--`);

			// Stream: header + hugeData (single chunk >4MB) + footer
			const stream = streamChunks([header, hugeData, footer]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: stream,
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			for await (const part of new Multipart(req)) {
				expect(part).toBeDefined();
				expect(part.name).toBe("huge");
				expect(part).toBeDefined();
				await expect(part.arrayBuffer()).rejects.toThrow(RangeError); // From Uint8Array.set(source longer than dest)
			}
		});

		it("respects custom payload limit and throws when exceeded", async () => {
			const customSize = ONE_MB;
			const oversizedContent = "a".repeat(customSize + 1024); // Slightly over
			const payload = multipartPayload(BOUNDARY, [
				{ name: "custom", content: oversizedContent },
			]);

			const encoder = new TextEncoder();
			const payloadBytes = encoder.encode(payload);

			// Stream in 256KB chunks to avoid memory limit issues and simulate network
			const chunkSize = 256 * 1024;
			const chunks: Uint8Array[] = [];
			for (let i = 0; i < payloadBytes.length; i += chunkSize) {
				chunks.push(payloadBytes.slice(i, i + chunkSize));
			}

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks(chunks),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			await expect(async () => {
				for await (const part of new Multipart(req, { payload: customSize })) {
					void part;
					// Intentionally empty to trigger full drain and size check
				}
			}).rejects.toThrow("Payload Too Large");
		});

		it("respects custom memory limit and throws on oversized chunk", async () => {
			const customMemory = 512 * 1024; // 512KB
			const hugeData = new Uint8Array(customMemory + 1024); // Slightly over
			for (let i = 0; i < hugeData.length; i++) hugeData[i] = i % 256;

			const encoder = new TextEncoder();
			const header = encoder.encode(
				`--${BOUNDARY}\r\nContent-Disposition: form-data; name="custom"; filename="chunk.bin"\r\n\r\n`,
			);
			const footer = encoder.encode(`\r\n--${BOUNDARY}--`);

			const stream = streamChunks([header, hugeData, footer]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: stream,
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			for await (const part of new Multipart(req, { memory: customMemory })) {
				expect(part).toBeDefined();
				expect(part.name).toBe("custom");
				expect(part).toBeDefined();
				await expect(part.arrayBuffer()).rejects.toThrow(RangeError);
			}
		});

		it("parses successfully when under custom limits", async () => {
			const smallContent = "small data under limits";
			const payload = multipartPayload(BOUNDARY, [
				{ name: "small", content: smallContent },
			]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			// Custom small limits, but payload << limits
			const parts = new Multipart(req, {
				payload: 1 * ONE_MB,
				memory: 1 * ONE_MB,
			});

			let count = 0;
			for await (const part of parts) {
				expect(part.name).toBe("small");
				expect(await part.text()).toBe(smallContent);
				count++;
			}
			expect(count).toBe(1);
		});

		it("resizes buffer dynamically up to memory limit without error", async () => {
			// Start small, send accumulating chunks that trigger resizes up to ~3MB <4MB default
			const totalData = 3 * ONE_MB;
			const numChunks = 10;
			const chunkSize = Math.floor(totalData / numChunks);

			const dataChunks: Uint8Array[] = [];
			let pos = 0;
			for (let i = 0; i < numChunks; i++) {
				const len = i < numChunks - 1 ? chunkSize : totalData - pos;
				const chunk = new Uint8Array(len);
				for (let j = 0; j < len; j++) chunk[j] = (pos + j) % 256;
				dataChunks.push(chunk);
				pos += len;
			}

			const encoder = new TextEncoder();
			const header = encoder.encode(
				`--${BOUNDARY}\r\nContent-Disposition: form-data; name="resizable"; filename="data.bin"\r\n\r\n`,
			);
			const footer = encoder.encode(`\r\n--${BOUNDARY}--`);

			const stream = streamChunks([header, ...dataChunks, footer]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: stream,
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			for await (const part of new Multipart(req)) {
				expect(part.filename).toBe("data.bin");

				const bytes = await part.arrayBuffer();
				expect(bytes.byteLength).toBe(totalData); // Full reassembly
			}
		});

		it("enforces parts limit and throws on exceed", async () => {
			const partsData = [
				{ name: "part1", content: "value1" },
				{ name: "part2", content: "value2" },
				{ name: "part3", content: "value3" },
			];
			const payload = multipartPayload(BOUNDARY, partsData);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			const multipart = new Multipart(req, { parts: 2 });
			let count = 0;
			await expect(async () => {
				for await (const part of multipart) {
					expect(part.name).toBe(`part${count + 1}`);
					expect(await part.text()).toBe(`value${count + 1}`);
					count++;
				}
			}).rejects.toThrow(RangeError);
			expect(count).toBe(2);
		});

		it("enforces parts limit in data() and throws on exceed", async () => {
			const partsData = [
				{ name: "part1", content: "value1" },
				{ name: "part2", content: "value2" },
				{ name: "part3", content: "value3" },
			];
			const payload = multipartPayload(BOUNDARY, partsData);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			await expect(() =>
				new Multipart(req, { parts: 2 }).data(),
			).rejects.toThrow(RangeError);
		});

		it("parses exactly parts limit without error", async () => {
			const partsData = [
				{ name: "part1", content: "value1" },
				{ name: "part2", content: "value2" },
			];
			const payload = multipartPayload(BOUNDARY, partsData);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			const multipart = new Multipart(req, { parts: 2 });
			const data = await multipart.data();
			expect(data.get("part1")).toBe("value1");
			expect(data.get("part2")).toBe("value2");
		});

		it("enforces parts limit with streaming chunks", async () => {
			const partsData = [
				{ name: "part1", content: "value1" },
				{ name: "part2", content: "value2" },
				{ name: "part3", content: "value3" },
			];
			const payload = multipartPayload(BOUNDARY, partsData);

			const encoder = new TextEncoder();
			const payloadBytes = encoder.encode(payload);
			const chunkSize = Math.floor(payloadBytes.length / 3);
			const chunks: Uint8Array[] = [];
			for (let i = 0; i < payloadBytes.length; i += chunkSize) {
				chunks.push(payloadBytes.slice(i, i + chunkSize));
			}

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks(chunks),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			const multipart = new Multipart(req, { parts: 2 });
			let count = 0;
			await expect(async () => {
				for await (const part of multipart) {
					expect(part.name).toBe(`part${count + 1}`);
					expect(await part.text()).toBe(`value${count + 1}`);
					count++;
				}
			}).rejects.toThrow(RangeError);
			expect(count).toBe(2);
		});
	});

	describe("Empty and Edge-Case Parts", () => {
		it("handles parts with empty body content", async () => {
			const payload = multipartPayload(BOUNDARY, [
				{ name: "empty", content: "" },
				{ name: "hello", content: "asdf" },
			]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			for await (const part of new Multipart(req)) {
				if (part.name === "empty") {
					expect(await part.bytes()).toHaveLength(0);
				}
			}
		});
	});

	describe("Header Edge Cases", () => {
		it("parses MIME type with additional parameters (e.g., charset)", async () => {
			const payload = [
				`--${BOUNDARY}`,
				`Content-Disposition: form-data; name="text"`,
				`Content-Type: text/plain; charset=utf-8`,
				``,
				"hello",
				`--${BOUNDARY}--`,
			].join("\r\n");

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			for await (const part of new Multipart(req)) {
				expect(part.type).toBe("text/plain"); // Splits on ';', ignores params
				expect(part.headers.get("content-type")).toBe(
					"text/plain; charset=utf-8",
				); // Full header preserved
			}
		});

		it("ignores malformed header lines without colon", async () => {
			const malformedPayload = [
				`--${BOUNDARY}`,
				`Content-Disposition: form-data; name="malformed"`,
				`Invalid-Header-Line`, // No colon
				``,
				"value",
				`--${BOUNDARY}--`,
			].join("\r\n");

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: malformedPayload,
			});

			for await (const part of new Multipart(req)) {
				expect(part.name).toBe("malformed");
				expect(part.headers.get("invalid-header-line")).toBeNull(); // Ignored
				expect(await part.text()).toBe("value");
			}
		});
	});

	describe("Content with Boundary-Like Sequences", () => {
		it("handles content containing boundary-like sequences mid-part", async () => {
			const boundaryLike = `\r\n--${BOUNDARY.slice(0, -2)}`; // Partial boundary in content
			const content = `Normal content${boundaryLike}more content`;
			const payload = multipartPayload(BOUNDARY, [
				{ name: "content", content },
			]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			for await (const part of new Multipart(req)) {
				expect(await part.text()).toBe(content); // Full content yielded, no false boundary
			}
		});
	});

	describe("Large-Scale Scenarios", () => {
		const ONE_MB = 1024 * 1024;

		it("handles many small parts without exceeding memory", async () => {
			const numParts = 100; // Many small parts
			const partsData = Array.from({ length: numParts }, (_, i) => ({
				name: `part${i}`,
				content: "small".repeat(100), // ~500 bytes each, total ~50KB
			}));
			const payload = multipartPayload(BOUNDARY, partsData);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: payload,
			});

			let count = 0;
			for await (const part of new Multipart(req, { memory: 512 * 1024 })) {
				// Tight memory
				expect(part.name).toBe(`part${count}`);
				expect(await part.text()).toBe("small".repeat(100));
				count++;
			}
			expect(count).toBe(numParts);
		});

		it("enforces payload limit with many small parts accumulating over limit", async () => {
			const numParts = 20; // Accumulate to >1MB custom limit
			const partsData = Array.from({ length: numParts }, (_, i) => ({
				name: `part${i}`,
				content: "a".repeat(60 * 1024), // ~60KB each, total ~1.2MB
			}));
			const payload = multipartPayload(BOUNDARY, partsData);

			const encoder = new TextEncoder();
			const bytes = encoder.encode(payload);

			// Split into chunks of ~100KB each to simulate streaming
			const chunkSize = 100 * 1024;
			const chunks: Uint8Array[] = [];
			for (let i = 0; i < bytes.length; i += chunkSize) {
				chunks.push(bytes.slice(i, i + chunkSize));
			}

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: streamChunks(chunks),
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			let count = 0;
			const read = async () => {
				for await (const _ of new Multipart(req, { payload: ONE_MB })) {
					count++;
				}
			};

			await expect(read()).rejects.toThrow(RangeError);

			expect(count).toBeGreaterThan(0);
			expect(count).toBeLessThan(numParts);
		});

		it("handles boundary search spanning buffer resizes", async () => {
			// Large part where boundary search starts near end of buffer, triggers resize during #find
			const largeContent = new Uint8Array(3 * ONE_MB - 1000); // Close to memory limit
			for (let i = 0; i < largeContent.length; i++) largeContent[i] = i % 256;

			const encoder = new TextEncoder();
			const header = encoder.encode(
				`--${BOUNDARY}\r\nContent-Disposition: form-data; name="large"; filename="span.bin"\r\n\r\n`,
			);
			const boundaryStart = encoder.encode(`\r\n--${BOUNDARY}--`); // Boundary after large content

			// Chunks: header + most of large (triggers resize) + end of large + partial boundary + rest
			const midLarge = largeContent.length - 500;
			const chunk1 = largeContent.slice(0, midLarge);
			const chunk2 = largeContent.slice(midLarge);
			const partialBoundary = boundaryStart.slice(0, 3); // Partial to span
			const chunk3 = boundaryStart.slice(3);

			const stream = streamChunks([
				header,
				chunk1,
				chunk2,
				partialBoundary,
				chunk3,
			]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${BOUNDARY}`,
				},
				body: stream,
				// @ts-expect-error - required for streaming
				duplex: "half",
			});

			for await (const part of new Multipart(req)) {
				expect(part.name).toBe("large");
				const bytes = await part.arrayBuffer();
				const received = new Uint8Array(bytes);
				// a loop, as a deep equality of 3MB takes seconds
				let same = 0;
				while (same < received.length && received[same] === largeContent[same])
					same++;
				expect(received.length).toBe(largeContent.length);
				expect(same).toBe(largeContent.length);
			}
		});
	});

	describe("Error Conditions", () => {
		it.each([71, 252, 508])(
			"rejects a %i-character boundary before reading the body",
			(length) => {
				const req = new Request("https://example.com/upload", {
					method: "POST",
					headers: {
						"content-type": `multipart/form-data; boundary=${"a".repeat(length)}`,
					},
					body: "x".repeat(300),
				});

				// a 256-byte needle made the search loop hang before boundaries were limited
				expect(() => new Multipart(req)).toThrow(TypeError);
			},
		);

		it("accepts a 70-character boundary", () => {
			const req = new Request("https://example.com/upload", {
				method: "POST",
				headers: {
					"content-type": `multipart/form-data; boundary=${"a".repeat(70)}`,
				},
				body: "x",
			});

			expect(() => new Multipart(req)).not.toThrow();
		});

		it("throws on request without body", async () => {
			const req = new Request("http://localhost", { method: "POST" }); // No body

			await expect(async () => new Multipart(req)).rejects.toThrow(TypeError);
		});

		it("throws on invalid Content-Type (no boundary)", async () => {
			const req = new Request("http://localhost", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "--boundary\r\n\r\ndata\r\n--boundary--",
			});

			await expect(async () => new Multipart(req)).rejects.toThrow(TypeError);
		});

		it("throws on multipart Content-Type without boundary parameter", async () => {
			const payload = multipartPayload(BOUNDARY, [
				{ name: "data", content: "value" },
			]);

			const req = new Request("http://localhost", {
				method: "POST",
				headers: { "content-type": "multipart/form-data" },
				body: payload,
			});

			await expect(async () => new Multipart(req)).rejects.toThrow(
				"Boundary Not Found",
			);
		});
	});
});

describe("Multipart input ownership", () => {
	const entries = [
		{ name: "empty", filename: "empty.bin", content: "" },
		{
			name: "file",
			filename: "file.bin",
			content: "payload\r\n--almost a boundary\0".repeat(40),
		},
		{ name: "tail", content: "café ☕\r\n-false-boundary" },
	];
	const encoder = new TextEncoder();
	const input = encoder.encode(multipartPayload(BOUNDARY, entries));

	/** Create demand-driven input, optionally overwriting the same source buffer. */
	function request(size: number, reuse = false) {
		let offset = 0;
		const buffer = new Uint8Array(size);
		return new Request("http://localhost/upload", {
			method: "POST",
			headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
			body: new ReadableStream(
				{
					pull(controller) {
						if (offset === input.length) controller.close();
						else {
							const bytes = input.subarray(offset, offset + size);
							offset += bytes.length;
							if (reuse) {
								buffer.fill(0);
								buffer.set(bytes);
								controller.enqueue(buffer.subarray(0, bytes.length));
							} else controller.enqueue(bytes);
						}
					},
				},
				{ highWaterMark: 0 },
			),
			// @ts-expect-error - Node requires duplex for streaming request bodies
			duplex: "half",
		});
	}

	it("mutating and transferring output cannot change input or later parts", async () => {
		const snapshot = input.slice();
		for (const size of [1, 7, 257, 65536]) {
			let i = 0;
			for await (const part of new Multipart(request(size))) {
				expect(part).toBeInstanceOf(Request);
				expect(part.name).toBe(entries[i]!.name);
				const bytes: number[] = [];
				for await (const chunk of part.body) {
					bytes.push(...chunk);
					new Uint8Array(chunk.buffer).fill(0);
					structuredClone(chunk.buffer, { transfer: [chunk.buffer] });
				}
				expect(new Uint8Array(bytes)).toEqual(
					encoder.encode(entries[i++]!.content),
				);
			}
			expect(i).toBe(entries.length);
			expect(input).toEqual(snapshot);
		}
	});

	it.each([1, 7, 257, 65536])(
		"BYOB handles empty parts, split boundaries and view offsets with %i-byte input",
		async (size) => {
			for (const length of [1, 7, 1024, 65536]) {
				let i = 0;
				for await (const part of new Multipart(request(size))) {
					const reader = part.body.getReader({ mode: "byob" });
					let buffer = new ArrayBuffer(length + 16);
					const bytes: number[] = [];
					try {
						while (true) {
							new Uint8Array(buffer).fill(0xa5);
							const result = await reader.read(
								new Uint8Array(buffer, 8, length),
							);
							if (result.value) {
								bytes.push(...result.value);
								buffer = result.value.buffer;
								expect(new Uint8Array(buffer, 0, 8)).toEqual(
									new Uint8Array(8).fill(0xa5),
								);
								expect(new Uint8Array(buffer, 8 + length)).toEqual(
									new Uint8Array(8).fill(0xa5),
								);
							}
							if (result.done) break;
						}
					} finally {
						reader.releaseLock();
					}
					expect(new Uint8Array(bytes)).toEqual(
						encoder.encode(entries[i++]!.content),
					);
				}
				expect(i).toBe(entries.length);
			}
		},
	);

	it("default and BYOB reads survive producers reusing their input buffer", async () => {
		for (const size of [1, 7, 257]) {
			for (const byob of [false, true]) {
				const bodies: Uint8Array[][] = [];
				for await (const part of new Multipart(request(size, true))) {
					const chunks: Uint8Array[] = [];
					if (byob) {
						const reader = part.body.getReader({ mode: "byob" });
						let buffer = new ArrayBuffer(17);
						try {
							while (true) {
								const result = await reader.read(new Uint8Array(buffer));
								if (result.value) {
									chunks.push(result.value.slice());
									buffer = result.value.buffer;
								}
								if (result.done) break;
							}
						} finally {
							reader.releaseLock();
						}
					} else {
						for await (const chunk of part.body) chunks.push(chunk);
					}
					bodies.push(chunks);
				}
				expect(bodies).toHaveLength(entries.length);
				for (let i = 0; i < bodies.length; i++) {
					expect(
						new Uint8Array(bodies[i]!.flatMap((chunk) => [...chunk])),
					).toEqual(encoder.encode(entries[i]!.content));
				}
			}
		}
	});

	it("typed BYOB views preserve alignment and finish a short final read", async () => {
		let i = 0;
		for await (const part of new Multipart(request(7))) {
			if (!part.filename) expect(await part.text()).toBe(entries[i++]!.content);
			else {
				const reader = part.body.getReader({ mode: "byob" });
				let buffer = new ArrayBuffer(32);
				const bytes: number[] = [];
				try {
					while (true) {
						const result = await reader.read(new Uint16Array(buffer, 6, 8), {
							min: 8,
						});
						if (result.value) {
							expect(result.value).toBeInstanceOf(Uint16Array);
							expect(result.value.byteOffset).toBe(6);
							bytes.push(
								...new Uint8Array(
									result.value.buffer,
									result.value.byteOffset,
									result.value.byteLength,
								),
							);
							buffer = result.value.buffer;
						}
						if (result.done) break;
					}
				} finally {
					reader.releaseLock();
				}
				expect(new Uint8Array(bytes)).toEqual(
					encoder.encode(entries[i++]!.content),
				);
			}
		}
		expect(i).toBe(entries.length);
	});

	it("switching from BYOB to a default reader preserves pending bytes", async () => {
		let i = 0;
		for await (const part of new Multipart(request(65536))) {
			const reader = part.body.getReader({ mode: "byob" });
			const result = await reader.read(new Uint8Array(3));
			const bytes = result.value ? [...result.value] : [];
			reader.releaseLock();
			for await (const chunk of part.body) bytes.push(...chunk);
			expect(new Uint8Array(bytes)).toEqual(
				encoder.encode(entries[i++]!.content),
			);
		}
		expect(i).toBe(entries.length);
	});
});

describe("hostile and malformed bodies", () => {
	const encode = (text: string) => new TextEncoder().encode(text);
	const request = (boundary: string, chunks: Uint8Array[]) =>
		new Request("http://localhost", {
			method: "POST",
			headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
			body: streamChunks(chunks),
			...{ duplex: "half" },
		});
	const fields = async (multipart: Multipart) => {
		const found: [string | null, string][] = [];
		for await (const part of multipart)
			found.push([part.name, await part.text()]);
		return found;
	};

	it("skips the rest of a part its reader stopped reading, so it cannot inject parts", async () => {
		const injected = `\r\nContent-Disposition: form-data; name="role"\r\n\r\nadmin`;
		const multipart = new Multipart(
			request("XyZ", [
				encode(
					'--XyZ\r\nContent-Disposition: form-data; name="avatar"; filename="a.png"\r\n\r\nfirst chunk',
				),
				encode(injected),
				encode(
					'\r\n--XyZ\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello\r\n--XyZ--\r\n',
				),
			]),
		);
		const names: (string | null)[] = [];
		for await (const part of multipart) {
			names.push(part.name);
			if (part.name === "avatar") {
				// sniff the first chunk, then stop reading
				const reader = part.body.getReader();
				await reader.read();
				await reader.cancel();
			} else await part.text();
		}
		expect(names).toEqual(["avatar", "title"]);
	});

	it("a reader left on a part gets nothing once the parser moves on", async () => {
		const multipart = new Multipart(
			request("XyZ", [
				encode('--XyZ\r\nContent-Disposition: form-data; name="a"\r\n\r\none'),
				encode(
					'two\r\n--XyZ\r\nContent-Disposition: form-data; name="b"\r\n\r\nbee\r\n--XyZ--',
				),
			]),
		);
		const iterator = multipart[Symbol.asyncIterator]();
		const first = (await iterator.next()).value!;
		const reader = first.body.getReader();
		await reader.read();
		reader.releaseLock();
		const second = (await iterator.next()).value!;
		expect(await second.text()).toBe("bee");
		await iterator.return?.();
	});

	it.each([
		[
			"a part that ends without its boundary",
			'--XyZ\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello wor',
		],
		[
			"a body without the closing delimiter",
			'--XyZ\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello\r\n--X',
		],
		[
			"a body that never opens a part",
			'Content-Disposition: form-data; name="title"\r\n\r\nhello',
		],
	])("rejects %s", async (_, body) => {
		await expect(
			fields(new Multipart(request("XyZ", [encode(body)]))),
		).rejects.toThrow(TypeError);
	});

	it("accepts linear whitespace after a multipart delimiter", async () => {
		const multipart = new Multipart(
			request("XyZ", [
				encode(
					'--XyZ\r\nContent-Disposition: form-data; name="first"\r\n\r\none\r\n--XyZ \t\r\nContent-Disposition: form-data; name="second"\r\n\r\ntwo\r\n--XyZ--\r\n',
				),
			]),
		);
		expect(await fields(multipart)).toEqual([
			["first", "one"],
			["second", "two"],
		]);
	});

	it("accepts transport padding split across chunks, and rejects text after it", async () => {
		const padded = new Multipart(
			request("XyZ", [
				encode("--XyZ \t"),
				encode(" "),
				encode(
					'\r\nContent-Disposition: form-data; name="first"\r\n\r\none\r\n--XyZ',
				),
				encode("--\r\n"),
			]),
		);
		expect(await fields(padded)).toEqual([["first", "one"]]);

		const text = new Multipart(
			request("XyZ", [
				encode(
					'--XyZ \tx\r\nContent-Disposition: form-data; name="first"\r\n\r\none\r\n--XyZ--\r\n',
				),
			]),
		);
		await expect(fields(text)).rejects.toThrow(TypeError);
	});

	it("only an opening delimiter at the start of a line can introduce fields", async () => {
		const multipart = new Multipart(
			request("XyZ", [
				encode("The preamble mentions "),
				encode(
					'--XyZ\r\nContent-Disposition: form-data; name="role"\r\n\r\nadmin\r\n',
				),
				encode(
					'--XyZ\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello\r\n--XyZ--\r\n',
				),
			]),
		);
		expect(await fields(multipart)).toEqual([["title", "hello"]]);
	});

	it("a boundary prefix inside file data cannot introduce a field", async () => {
		const content =
			'photo\r\n--XyZsuffix\r\nContent-Disposition: form-data; name="role"\r\n\r\nadmin';
		const multipart = new Multipart(
			request("XyZ", [
				encode(
					`--XyZ\r\nContent-Disposition: form-data; name="upload"; filename="a.txt"\r\n\r\n${content}\r\n--XyZ--\r\n`,
				),
			]),
		);
		try {
			expect(await fields(multipart)).toEqual([["upload", content]]);
		} catch (error) {
			// A strict parser may reject the malformed delimiter instead.
			if (!(error instanceof TypeError)) throw error;
		}
	});

	it("does not parse fields from the epilogue of an empty form", async () => {
		const multipart = new Multipart(
			request("XyZ", [
				encode("--XyZ--\r\n"),
				encode(
					'--XyZ\r\nContent-Disposition: form-data; name="role"\r\n\r\nadmin\r\n--XyZ--\r\n',
				),
			]),
		);
		expect(await fields(multipart)).toEqual([]);
	});

	it("accepts a form without fields, which sends only the closing delimiter", async () => {
		expect(
			await fields(new Multipart(request("XyZ", [encode("--XyZ--\r\n")]))),
		).toEqual([]);
	});

	it("searches a hostile boundary in linear time", async () => {
		const boundary = "a".repeat(70);
		const chunk = encode("a".repeat(64 * 1024));
		const body = [
			encode(
				`--${boundary}\r\nContent-Disposition: form-data; name="f"\r\n\r\n`,
			),
			...Array.from({ length: 128 }, () => chunk),
			encode(`\r\n--${boundary}--`),
		];
		const started = performance.now();
		const found = await fields(new Multipart(request(boundary, body)));
		// 8 MB of near matches: about a second with a quadratic search
		expect(performance.now() - started).toBeLessThan(500);
		expect(found[0]![1].length).toBe(128 * 64 * 1024);
	});

	it("finds each boundary among content made of the boundary's own bytes", async () => {
		// a boundary that repeats its bytes moves the search on the least
		const boundary = "abcab";
		const delimiter = `\r\n--${boundary}`;
		const pieces = ["\r", "\n", "-", "a", "b", "c", "x", "\r\n--abca", "ab"];
		let seed = 1;
		const random = () => (seed = (seed * 48271) % 2147483647);
		const expected = Array.from({ length: 32 }, (_, i) => {
			let content = "";
			for (let length = random() % 96; content.length < length;)
				content += pieces[random() % pieces.length];
			// near matches only, never the delimiter itself
			while (content.includes(delimiter))
				content = content.replace(delimiter, "");
			return [`field-${i}`, content];
		});
		const body = encode(
			expected
				.map(
					([name, content]) =>
						`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${content}\r\n`,
				)
				.join("") + `--${boundary}--\r\n`,
		);

		for (const size of [1, 2, 3, 7, 31, 4096]) {
			const chunks: Uint8Array[] = [];
			for (let i = 0; i < body.length; i += size)
				chunks.push(body.slice(i, i + size));
			expect(await fields(new Multipart(request(boundary, chunks)))).toEqual(
				expected,
			);
		}
	});
});

describe("quoted header parameters", () => {
	it.each([
		["file", "レポート.pdf"],
		["説明", "notes.txt"],
	])(
		"preserves a browser's Unicode field %s and filename %s",
		async (name, filename) => {
			const form = new FormData();
			form.set(name, new File(["content"], filename, { type: "text/plain" }));
			const request = new Request("http://localhost", {
				method: "POST",
				body: form,
			});
			const native = (await request.clone().formData()).get(name);
			expect(native).toBeInstanceOf(File);

			const parsed = (await new Multipart(request).data()).get(name);
			expect(parsed).toBeInstanceOf(File);
			if (!(parsed instanceof File)) throw new Error("Missing uploaded file");
			expect(parsed.name).toBe(filename);
			expect(await parsed.text()).toBe("content");
		},
	);

	it("keeps a ; or an escaped quote inside a quoted value", async () => {
		const body =
			'--XyZ\r\nContent-Disposition: form-data; name="na;me"; filename="notes;v2 \\"final\\".txt"\r\n\r\ncontent\r\n--XyZ--\r\n';
		const multipart = new Multipart(
			new Request("http://localhost", {
				method: "POST",
				headers: { "content-type": "multipart/form-data; boundary=XyZ" },
				body,
			}),
		);
		const parts: [string | null, string | null][] = [];
		for await (const part of multipart) {
			parts.push([part.name, part.filename]);
			await part.text();
		}
		expect(parts).toEqual([["na;me", 'notes;v2 "final".txt']]);
	});

	it("decodes only the escapes browsers write in a quoted filename", async () => {
		const body =
			'--XyZ\r\nContent-Disposition: form-data; name="file"; filename="100%41 %22a%22%0A.txt"\r\n\r\ncontent\r\n--XyZ--\r\n';
		const multipart = new Multipart(
			new Request("http://localhost", {
				method: "POST",
				headers: { "content-type": "multipart/form-data; boundary=XyZ" },
				body,
			}),
		);
		for await (const part of multipart) {
			expect(part.filename).toBe('100%41 "a"\n.txt');
			await part.text();
		}
	});
});

it("reads a server's own request object, which the platform cannot copy", async () => {
	const body = new FormData();
	body.set("text", "Buy milk");
	const native = new Request("http://localhost/todos", {
		method: "POST",
		body,
	});

	// like srvx's request: the same fields, but not a platform Request
	const foreign = {
		url: native.url,
		method: native.method,
		headers: native.headers,
		body: native.body,
		signal: native.signal,
	} as Request;
	expect(() => new Request(foreign)).toThrow();

	const parts: [string | null, string][] = [];
	for await (const part of new Multipart(foreign))
		parts.push([part.name, await part.text()]);

	expect(parts).toEqual([["text", "Buy milk"]]);
});

it("a part keeps the request's URL and method, and its signal aborts with the request's", async () => {
	const body = new FormData();
	body.set("text", "Buy milk");
	body.set("done", "on");
	const controller = new AbortController();
	const multipart = new Multipart(
		new Request("http://localhost/todos?list=1", {
			method: "PUT",
			body,
			signal: controller.signal,
		}),
	);

	const signals: AbortSignal[] = [];
	for await (const part of multipart) {
		expect(part.url).toBe("http://localhost/todos?list=1");
		expect(part.method).toBe("PUT");
		expect(part.signal.aborted).toBe(false);
		signals.push(part.signal);
		await part.text();
	}

	controller.abort(new Error("gone"));
	expect(signals.length).toBe(2);
	for (const signal of signals) {
		expect(signal.aborted).toBe(true);
		expect(signal.reason).toEqual(new Error("gone"));
	}
});

it("names its errors as types too", () => {
	const limit = (error: unknown) => error instanceof Multipart.Limit;
	const error: unknown = new Multipart.Limit("Too Many Parts");

	if (limit(error)) expectTypeOf(error).toEqualTypeOf<Multipart.Limit>();
	expectTypeOf<Multipart.Unsupported>().toExtend<Multipart.Malformed>();
});

it("limits the headers of a part", async () => {
	const request = (extra: number) =>
		new Request("http://localhost", {
			method: "POST",
			headers: { "content-type": "multipart/form-data; boundary=b" },
			body: `--b\r\n${Array.from({ length: extra }, (_, i) => `x-${i}: 1\r\n`).join("")}Content-Disposition: form-data; name="a"\r\n\r\nvalue\r\n--b--\r\n`,
		});

	const [part] = await Array.fromAsync(new Multipart(request(63)), (part) =>
		part.text(),
	);
	expect(part).toBe("value");
	await expect(Array.fromAsync(new Multipart(request(64)))).rejects.toThrow(
		new Multipart.Malformed("Too Many Part Headers"),
	);
});
