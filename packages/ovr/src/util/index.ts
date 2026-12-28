/** General utility types */
export namespace Util {
	/**
	 * Function type wrapper that opts into bivariant parameter checking.
	 *
	 * Useful for public structural types that need to accept handlers from
	 * compatible but differently-parameterized generic instances.
	 *
	 * @template Fn Function type
	 */
	export type Bivariant<Fn extends (...args: any[]) => any> = {
		bivariant(...args: Parameters<Fn>): ReturnType<Fn>;
	}["bivariant"];

	/**
	 * Recursive array type that allows a value or nested arrays of that value.
	 *
	 * @template T Item type
	 */
	export type DeepArray<T> = T | DeepArray<T>[];

	/**
	 * Flattens an inferred object type for improved readability in tooling.
	 *
	 * @template T Object type to normalize
	 */
	export type Prettify<T> = { [K in keyof T]: T[K] } & {};
}

/** Media type utils */
export class Mime {
	/**
	 * Mime type constants. Written out, since a static computed by calling
	 * other members is a side effect, which keeps the class in every bundle
	 * that imports this module.
	 */
	static type = {
		html: "text/html",
		md: "text/markdown",
		text: "text/plain",
		json: "application/json",
		stream: "application/octet-stream",
		mp: "multipart/form-data",
	} as const;

	static readonly #markup = new Set<string>([
		"text/html",
		"text/xml",
		"application/xml",
	]);

	/**
	 * @param mime Media type
	 * @returns `true` if the mime is markup
	 */
	static markup(mime: string) {
		return (
			Mime.#markup.has(mime) ||
			// covers other xml types like svg
			mime.includes("+xml")
		);
	}

	/**
	 * @param mime Media type
	 * @returns `true` if the mime is multipart
	 */
	static multipart(mime: string | null) {
		return mime?.startsWith("multipart/");
	}
}

/** Response caching policy. */
export class Cache {
	/**
	 * Keeps a response out of shared and browser caches, for one that is
	 * personal or used once.
	 *
	 * @param headers Response headers
	 */
	static noStore(headers: Headers) {
		headers.set("cache-control", "no-store");
	}
}

/** Header parsing utils */
export class Header {
	/** Header name constants */
	static readonly name = {
		type: "content-type",
		length: "content-length",
		disp: "content-disposition",
		etag: "etag",
		cache: "cache-control",
		none: "if-none-match",
		cookie: "cookie",
		set: "set-cookie",
		loc: "location",
		origin: "origin",
		fetch: "sec-fetch-site",
		accept: "accept",
		vary: "vary",
	} as const;

	/**
	 * @template M Media type
	 * @param mime Media type
	 * @returns The media type with `; charset=utf-8`
	 */
	static utf8<M extends string>(mime: M) {
		return `${mime}; charset=utf-8` as const;
	}

	/**
	 * @param header header value to parse
	 * @returns Base, trimmed and lowercase since media types ignore case, and its params
	 */
	static shift(header: string | null): [string | null, string | null] {
		if (header === null) return [null, null];
		const semi = header.indexOf(";");

		return semi === -1
			? [header.trim().toLowerCase(), null]
			: [header.slice(0, semi).trim().toLowerCase(), header.slice(semi)];
	}

	/**
	 * @param accept `Accept` header
	 * @param mime Media type to look for
	 * @param exact Ignore wildcard ranges
	 * @returns The quality the header gives the type, by its most specific match
	 */
	static quality(accept: string | null, mime: string, exact?: boolean) {
		if (!accept) return 0;
		// a type asked for by name is in the header, such as a browser's, which
		// never names Markdown
		if (exact && !accept.toLowerCase().includes(mime)) return 0;
		const [type] = mime.split("/");
		let best = -1;
		let q = 0;

		for (const range of accept.split(",")) {
			// trimmed and lowercase by `shift`
			const [match, params] = Header.shift(range);
			const score =
				match === mime
					? 2
					: exact
						? -1
						: match === `${type}/*`
							? 1
							: match === "*/*"
								? 0
								: -1;

			if (score > best) {
				best = score;
				const quality = Number(
					Header.params(params?.slice(1) ?? "", true).q ?? 1,
				);
				q = Number.isNaN(quality) ? 0 : quality;
			}
		}

		return q;
	}

	/**
	 * Only the spaces and tabs HTTP allows around a value. `String.trim` also
	 * removes others, such as a no-break space, which a browser keeps as part of
	 * a cookie's name: one that starts with it is not held to the rules of a
	 * `__Host-` cookie, so it must not be read as one.
	 *
	 * @param header Header value
	 * @param start Where to start
	 * @param end Where to end
	 * @returns The text between them, without the whitespace around it
	 */
	static #trim(header: string, start: number, end: number) {
		while (start < end && (header[start] === " " || header[start] === "\t"))
			start++;
		while (end > start && (header[end - 1] === " " || header[end - 1] === "\t"))
			end--;

		return header.slice(start, end);
	}

	/**
	 * @param header header value to parse
	 * @param parameter The header's parameters, whose names are
	 * case-insensitive and whose values can be quoted, a cookie's are neither
	 * @returns Map containing each key=value pair
	 */
	static params(header: string | null, parameter?: boolean) {
		// without a prototype, so a key such as "__proto__" is only a key
		const parsed: Record<string, string> = Object.create(null);

		if (header) {
			const headerLength = header.length;

			for (let cursor = 0; cursor < headerLength;) {
				const equal = header.indexOf("=", cursor);
				if (equal === -1) break; // done

				let semi = header.indexOf(";", cursor);
				if (semi === -1) semi = headerLength;

				if (equal > semi) {
					// equal is in the next pair, current is malformed
					// move the cursor to the start of the next and ignore
					cursor = header.lastIndexOf(";", equal - 1) + 1;
					continue;
				}

				let key = Header.#trim(header, cursor, equal);
				if (parameter) key = key.toLowerCase();
				let value: string;
				let quoted = false;

				// a quoted value ends at its closing quote, it can contain ";"
				let start = equal + 1;
				while (header[start] === " " || header[start] === "\t") start++;
				if (parameter && header[start] === '"') {
					quoted = true;
					value = "";
					let i = start + 1;
					for (; i < headerLength && header[i] !== '"'; i++)
						value += header[i] === "\\" ? (header[++i] ?? "") : header[i];
					semi = header.indexOf(";", i);
					if (semi === -1) semi = headerLength;
				} else {
					value = Header.#trim(header, start, semi);
					// a cookie's quotes are within its ";", so one cannot take in
					// the cookies after it
					if (/^".*"$/s.test(value)) value = value.slice(1, -1);
				}

				// first value should take precedence
				if (!(key in parsed)) {
					if (quoted) {
						// browsers escape only these in a quoted multipart filename,
						// so other "%" are the name's own, like "100%41.txt"
						value = value.replace(/%(22|0D|0A)/gi, (escape) =>
							decodeURIComponent(escape),
						);
					} else if (value.includes("%")) {
						// most values don't need to be decoded
						try {
							// cookies must be a simple string
							value = decodeURIComponent(value);
						} catch {
							// ignore
						}
					}

					parsed[key] = value;
				}

				cursor = semi + 1;
			}
		}

		return parsed;
	}
}

/** Checksum util */
export class Checksum {
	/**
	 * Fast checksum algorithm - [djb2](http://www.cse.yorku.ca/~oz/hash.html)
	 *
	 * @param s String to check
	 * @returns Checksum
	 */
	static djb2(s: string) {
		let c = 5381;
		let i = s.length;

		// the same as `c * 33`, whose product is too large for an integer
		while (i) c = Math.imul(c, 33) ^ s.charCodeAt(--i);

		return (c >>> 0).toString(36);
	}
}

/** Shared encoding to use across features */
export class Codec {
	static #encoder = new TextEncoder();

	/** Room to encode text in, for all but the longest */
	static #scratch?: Uint8Array<ArrayBuffer>;

	static #decoder = new TextDecoder("utf-8", { fatal: true });

	/**
	 * Encodes a string into UTF-8 bytes.
	 *
	 * @param s String to encode
	 * @returns UTF-8 bytes
	 */
	static encode(s: string) {
		const scratch = (Codec.#scratch ??= new Uint8Array(64 * Size.kb));

		// a character is at most three bytes
		if (s.length * 3 > scratch.length) return Codec.#encoder.encode(s);

		// twice as fast in Bun for text that was added to, and the same in Node
		return scratch.slice(0, Codec.#encoder.encodeInto(s, scratch).written);
	}

	/**
	 * Decodes UTF-8 bytes into a string.
	 *
	 * Note: do not use this for incremental/stream decoding.
	 *
	 * @param bytes UTF-8 bytes
	 * @returns Decoded string
	 */
	static decode(bytes?: Uint8Array) {
		return Codec.#decoder.decode(bytes);
	}

	/**
	 * Reads a body, cancelling it as soon as it exceeds the limit.
	 *
	 * @param body Body to read
	 * @param limit Largest size in bytes
	 * @returns The bytes, or `undefined` when the body is too large
	 */
	static async read(body: ReadableStream<Uint8Array> | null, limit: number) {
		if (!body) return new Uint8Array();

		const reader = body.getReader();
		/** Chunks of a small body, joined at the end */
		let chunks: Uint8Array[] = [];
		/**
		 * A larger body is copied in as its chunks arrive, into memory that
		 * grows with what was sent and never past the limit, so it is not held
		 * twice at the end, as its chunks and as the bytes they are joined into
		 */
		let buffer: ArrayBuffer | undefined;
		let size = 0;
		let finished = false;

		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) {
					finished = true;
					break;
				}
				const end = size + value.length;
				if (end > limit) return;
				// reserved for a body of more than one chunk that is not small, or
				// comes in very many: it costs more than a small body takes to read
				if (!buffer && size && (end > Codec.#small || chunks.length === 64)) {
					buffer = new ArrayBuffer(0, { maxByteLength: limit });
					buffer.resize(Math.min(limit, Math.max(end, size * 2)));
					Codec.#join(chunks, new Uint8Array(buffer));
					chunks = [];
				}
				if (buffer) {
					if (end > buffer.byteLength)
						buffer.resize(
							Math.min(limit, Math.max(end, buffer.byteLength * 2)),
						);
					new Uint8Array(buffer, size).set(value);
				} else if (value.length) chunks.push(value);
				size = end;
			}
		} finally {
			if (!finished) await reader.cancel().catch(() => {});
			reader.releaseLock();
		}

		if (buffer) return new Uint8Array(buffer, 0, size);
		// a chunk read is the reader's own, so a body of one is not copied
		return chunks.length === 1
			? chunks[0]!
			: Codec.#join(chunks, new Uint8Array(size));
	}

	/** Largest body kept as its chunks until it ends, or read at once, in bytes */
	static readonly #small = 65536;

	/**
	 * A server makes a stream of a body when it is asked for one, which costs
	 * more than all the rest of reading a small one, so that is read at once.
	 *
	 * @param req Request
	 * @param limit Largest size in bytes
	 * @returns `true` for a request that states its body is small and within
	 * the limit. The length is only stated, so what is read is still checked.
	 */
	static small(req: Request, limit: number) {
		const length = Number(req.headers.get(Header.name.length));
		return length > 0 && length <= Math.min(limit, Codec.#small);
	}

	/**
	 * @param req Request to read the body of
	 * @param limit Largest size in bytes
	 * @returns The bytes, or `undefined` when the body is too large
	 */
	static async body(req: Request, limit: number) {
		if (!Codec.small(req, limit)) return Codec.read(req.body, limit);

		const bytes = new Uint8Array(await req.arrayBuffer());
		return bytes.length > limit ? undefined : bytes;
	}

	/**
	 * @param chunks Chunks to join
	 * @param bytes Where they are written, from its start
	 * @returns The bytes
	 */
	static #join(chunks: readonly Uint8Array[], bytes: Uint8Array) {
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.length;
		}
		return bytes;
	}

	static readonly Base64 = class Base64 {
		/**
		 * Encodes bytes into a Base64 string.
		 *
		 * @param bytes Bytes to encode
		 * @returns Base64 string
		 */
		static encode(bytes: Uint8Array) {
			return bytes.toBase64();
		}

		/**
		 * Decodes a Base64 string into bytes.
		 *
		 * @param s Base64 string
		 * @returns Decoded bytes
		 */
		static decode(s: string) {
			return Uint8Array.fromBase64(s);
		}
	};

	static readonly Base64Url = class Base64Url {
		/**
		 * Encodes bytes into a Base64Url string.
		 *
		 * @param bytes Bytes to encode
		 * @returns Base64Url string
		 */
		static encode(bytes: Uint8Array) {
			return bytes.toBase64({ alphabet: "base64url", omitPadding: true });
		}

		/**
		 * Decodes a Base64Url string into bytes.
		 *
		 * @param s Base64Url string
		 * @returns Decoded bytes
		 */
		static decode(s: string) {
			return Uint8Array.fromBase64(s, { alphabet: "base64url" });
		}
	};
}

/** HTTP methods */
export class Method {
	static readonly get = "GET";
	static readonly post = "POST";
	static readonly head = "HEAD";

	/**
	 * @param method Request method
	 * @returns `true` for GET and HEAD, which have no body: their fields are in
	 * the URL
	 */
	static reads(method: string) {
		return method === Method.get || method === Method.head;
	}
}

// each constant is written out: a static that reads another one is a side
// effect, which keeps the class in every bundle that imports this module

/** Byte size constants */
export class Size {
	static readonly kb = 1024;
	static readonly mb = 1024 * 1024;
}

/** Times in milliseconds */
export class Time {
	static readonly second = 1000;
	static readonly minute = 60 * 1000;
	static readonly hour = 60 * 60 * 1000;
	static readonly day = 24 * 60 * 60 * 1000;
	static readonly week = 7 * 24 * 60 * 60 * 1000;
}

/** Descriptions written for people and agents */
export class Prose {
	/**
	 * Joins parts of a description into sentences. A part without its own
	 * end gets a period before the next, and parts joined end as a sentence.
	 * A single part is kept as written.
	 *
	 * @param parts Parts, empty ones skipped
	 * @returns The description, or an empty string
	 */
	static join(...parts: (string | undefined)[]) {
		const given = parts.filter((part): part is string => Boolean(part));
		const ended = (part: string) => /[.!?]$/.test(part);
		let joined = given.reduce(
			(text, part) =>
				text ? `${text}${ended(text) ? "" : "."} ${part}` : part,
			"",
		);
		if (given.length > 1 && !ended(joined)) joined += ".";
		return joined;
	}
}
