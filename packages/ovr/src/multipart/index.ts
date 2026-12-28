import { Codec, Header, Mime, Size } from "../util/index.js";

/** A request body over one of the parser's limits. */
export class Limit extends RangeError {}

/** A request that is not valid multipart form data, the client's error. */
export class Malformed extends TypeError {}

/** A request body of another type than multipart form data. */
export class Unsupported extends Malformed {}

/** Sequence of bytes to find within the stream */
class Needle extends Uint8Array {
	/** Index of the last character in the needle */
	readonly end = this.length - 1;

	/**
	 * How far the search can move on from the byte it reads where the needle
	 * would end: from that byte's last place in the needle to the needle's end,
	 * or the whole length for a byte the needle does not have. Most bytes of a
	 * file are not in its boundary, so most of a file is never read.
	 */
	readonly skip = new Uint8Array(256).fill(this.length);

	/**
	 * Index of a byte that occurs once in the needle, such as the `\r` of a
	 * boundary, searched for first. A match can only start at its occurrences,
	 * and comparing from each is linear in the haystack whatever the client
	 * chose as its boundary.
	 */
	readonly anchor: number;

	/** @param needle String to find within the stream, at most 255 bytes */
	constructor(needle: string) {
		super(Codec.encode(needle).buffer);

		// boundaries are at most 70 characters, checked before a needle is made

		// the last byte is where the search reads, so it moves on from before it
		for (let i = 0; i < this.end; i++) this.skip[this[i]!] = this.end - i;

		// a short needle without a unique byte, such as "\r\n\r\n", starts at 0
		const unique = this.findIndex(
			(byte) => this.indexOf(byte) === this.lastIndexOf(byte),
		);
		this.anchor = unique === -1 ? 0 : unique;
	}
}

/** Multipart part */
class Part extends Request {
	/**
	 * Form input `name` attribute
	 *
	 * @example
	 *
	 * ```html
	 * <input type="file" name="photo">
	 * ```
	 */
	readonly name: string | null;

	/**
	 * Filename from Content-Disposition header if file, as the sender chose
	 * it, so it can hold `../` and is not a safe path
	 *
	 * @example "my-image.png"
	 */
	readonly filename: string | null;

	// this is named `type` instead of `mime` to align with `Blob.type`
	/**
	 * Media type of the part
	 *
	 * @example "image/png"
	 */
	readonly type: string | null;

	// part body will always be defined, this removes the `null` type
	/** Part body */
	declare readonly body: ReadableStream<Uint8Array<ArrayBuffer>>;

	/** Most headers a part may have */
	static readonly #headers = 64;

	/** Signal of the request the part is from */
	readonly #signal: AbortSignal;

	/**
	 * Create a new multipart part
	 *
	 * @param req Original request
	 * @param body Part body
	 * @param rawHeaders Raw buffer of HTTP headers for the part
	 */
	constructor(req: Request, body: ReadableStream, rawHeaders: Uint8Array) {
		const headers: [string, string][] = [];

		// each byte as one character, so `Headers` accepts the UTF-8 bytes
		// browsers send in names and filenames, decoded below
		let text = "";
		for (let i = 0; i < rawHeaders.length; i++)
			text += String.fromCharCode(rawHeaders[i]!);

		// create headers
		for (const line of text.split("\r\n")) {
			const colon = line.indexOf(":");

			if (colon !== -1) {
				// a browser sends two or three, and in Bun the cost of `Headers`
				// grows with the square of their number
				if (headers.length === Part.#headers)
					throw new Malformed("Too Many Part Headers");

				headers.push([
					line.slice(0, colon).trim(),
					// no need to trim value - Headers.set does this already
					line.slice(colon + 1),
				]);
			}
		}

		// from its parts, since a server's own request object, such as srvx's,
		// is not one the platform's constructor can copy
		super(req.url, {
			method: req.method,
			// checked once, as the request is made, a `Headers` first is checked twice
			headers,
			body,
			// a request made from another follows its signal with a listener,
			// and each listener added is compared with all those before it, so
			// the cost of a form grew with the square of its number of parts,
			// the part has the request's own signal instead, see `signal`
			signal: null,
			// @ts-expect-error - streaming https://developer.mozilla.org/en-US/docs/Web/API/RequestInit#duplex
			duplex: "half",
		});

		this.#signal = req.signal;

		[this.type] = Header.shift(this.headers.get(Header.name.type));

		const { name, filename } = Header.params(
			this.headers.get(Header.name.disp),
			true,
		);
		this.name = Part.#utf8(name);
		this.filename = Part.#utf8(filename);
	}

	/** Signal of the request the part is from, the same one for each part */
	override get signal() {
		return this.#signal;
	}

	/**
	 * @param value Header parameter, one character per byte
	 * @returns The UTF-8 text it encodes, or `null` without one
	 */
	static #utf8(value: string | undefined) {
		if (value === undefined) return null;
		// most names are ASCII, which is the same text in UTF-8
		if (!/[^\0-\x7f]/.test(value)) return value;
		try {
			return Codec.decode(Uint8Array.from(value, (c) => c.charCodeAt(0)));
		} catch {
			// not UTF-8, the client's error
			throw new Malformed("Invalid Part Header");
		}
	}

	/**
	 *
	 * @returns Buffered FormDataEntryValue
	 */
	async value(): Promise<FormDataEntryValue> {
		if (this.filename || this.type === Mime.type.stream) {
			const blob = await this.blob();

			return new File([blob], this.filename ?? "blob", { type: blob.type });
		}

		return this.text();
	}
}

/**
 * Text fields already in memory, internal to ovr: what a form reads of a part,
 * without the request and the stream a `Part` is, which cost far more than
 * reading a short value does.
 */
export class TextPart {
	/** Internal protocol to read a body's parts, with text fields as values */
	static readonly read = Symbol("read");

	/**
	 * What a browser writes before the name of a text field. A part whose
	 * headers are any other is parsed and checked as a `Part`.
	 */
	static #before: Uint8Array | undefined;

	/** Longest name looked for, a longer one is a `Part`'s */
	static readonly #longest = 256;

	/** Reads text as a `Request` does: invalid bytes are replaced */
	static #decoder: TextDecoder | undefined;

	/**
	 * @param memory Bytes of the body
	 * @param start Where the field's value, or its name, starts
	 * @param end Where it ends
	 * @returns Its text
	 */
	static decode(memory: Uint8Array, start: number, end: number) {
		// a form has many fields left empty
		return start === end
			? ""
			: (TextPart.#decoder ??= new TextDecoder()).decode(
					memory.subarray(start, end),
				);
	}

	/**
	 * @param memory Bytes of the body
	 * @param start Where a part's headers start, with the new line before them
	 * @param end Where the bytes that have arrived end
	 * @returns Where the name of the text field they are for is, as
	 * `[start, end]`, `undefined` for any other part, or one whose headers have
	 * not all arrived. The name is in plain ASCII, without an escape, and the
	 * headers end with the quote after it.
	 */
	static named(
		memory: Uint8Array,
		start: number,
		end: number,
	): [number, number] | undefined {
		const before = (TextPart.#before ??= Codec.encode(
			'\r\nContent-Disposition: form-data; name="',
		));

		for (let i = 0; i < before.length; i++)
			if (memory[start + i] !== before[i]) return;

		const name = start + before.length;
		// the quote, and the empty line after it
		const last = Math.min(end - 5, name + TextPart.#longest);

		for (let i = name; i <= last; i++) {
			const byte = memory[i]!;

			if (byte === 34)
				return i > name &&
					memory[i + 1] === 13 &&
					memory[i + 2] === 10 &&
					memory[i + 3] === 13 &&
					memory[i + 4] === 10
					? [name, i]
					: undefined;

			// `%` and `\` start an escape
			if (byte < 32 || byte > 126 || byte === 37 || byte === 92) return;
		}
	}
}

/** What a form does with the text fields of a body, internal to ovr. */
export interface Texts {
	/** Every value is kept, so a small body is read at once, not as a stream */
	readonly whole: boolean;

	/**
	 * @param name Name of a text field
	 * @returns If the form takes its value alone, otherwise it is a `Part`
	 */
	reads(name: string): boolean;

	/**
	 * @param name Name of a text field
	 * @param value Its value
	 */
	take(name: string, value: string): void;
}

export namespace Multipart {
	/** Multipart options */
	export type Options = {
		/**
		 * Most memory the parser holds at once as it reads the body (default 4MB)
		 *
		 * Even for large files, the parser does not hold the entire file in memory,
		 * it processes each chunk of the request body as it arrives.
		 * Set to a larger number if for example clients are sending all the
		 * data in a massive chunk instead of broken into smaller packets.
		 *
		 * It bounds the parser, not what is read from it: `data()`, and
		 * `c.data()` in a route, keep each value, a file's included, so they are
		 * bounded by `payload`. An app's `multipart.memory` is also the largest request
		 * its MCP endpoint reads.
		 *
		 * @default 4 * 1024 * 1024
		 * @example
		 *
		 * ```ts
		 * const memory = 8 * 1024 * 1024; // increase to 8MB
		 * new Multipart(request, { memory });
		 * ```
		 */
		memory?: number | undefined;

		/**
		 * Maximum `Request.body` size in bytes (default 16MB)
		 *
		 * Prevents attackers from creating massive requests.
		 *
		 * Since the parser doesn't buffer all chunks in memory, it's possible
		 * to handle very large requests. Use this option to adjust the
		 * maximum total request body size that will be processed.
		 *
		 * @default 16 * 1024 * 1024
		 * @example
		 *
		 * ```ts
		 * const payload = 1024 ** 3; // increase to 1GB
		 * new Multipart(request, { payload });
		 * ```
		 */
		payload?: number | undefined;

		/**
		 * Maximum number of parts, each of which costs a little to read however
		 * small it is.
		 *
		 * @default 1000
		 * @example
		 *
		 * ```ts
		 * const parts = 4; // only allow 4 parts
		 * new Multipart(request, { parts });
		 * ```
		 */
		parts?: number | undefined;
	};

	// interfaces, so that declaration files name them `Multipart.Part` and
	// so on, which an alias of the class would not be

	/** A `Part` of the multipart body */
	export interface Part extends PartClass {}

	/** A body over a limit */
	export interface Limit extends LimitClass {}

	/** Malformed form data */
	export interface Malformed extends MalformedClass {}

	/** A content type other than multipart form data */
	export interface Unsupported extends UnsupportedClass {}
}

/** The classes `Multipart`'s types are named for */
type PartClass = Part;
type LimitClass = Limit;
type MalformedClass = Malformed;
type UnsupportedClass = Unsupported;

/** Request limits shared by the app and multipart parser. */
export class Defaults {
	/** Default most memory a request body takes while it is read, 4MB */
	static get memory() {
		return 4 * Size.mb;
	}
}

/**
 * The parts of a multipart request, read one at a time as the body arrives.
 * It reads the request's body, which cannot be read another way after.
 */
export class Multipart {
	/** Message for a body that ends before its closing boundary */
	static readonly #unexpectedEnd = "Unexpected End of Body";

	/** How far to look for a needle alone, as most fields' values are short */
	static readonly #near = 512;

	/** Most bytes of a body read at once for a form, a larger one is streamed */
	static readonly #small = 64 * Size.kb;

	/** New line needle shared by requests and parts. */
	static #newLine: Needle | undefined;

	/** A body over a limit, answered 413 when a route does not catch it */
	static readonly Limit: new (message?: string) => Multipart.Limit = Limit;

	/** Malformed form data, answered 400 when a route does not catch it */
	static readonly Malformed: new (message?: string) => Multipart.Malformed =
		Malformed;

	/**
	 * A content type other than multipart form data, answered 415 when a route
	 * does not catch it. A kind of `Malformed`.
	 */
	static readonly Unsupported: new (message?: string) => Multipart.Unsupported =
		Unsupported;

	/** Parser options */
	readonly #options: Record<keyof Multipart.Options, number> = {
		memory: Defaults.memory,
		payload: 16 * Size.mb,
		parts: 1000,
	};

	/** Request the parts are read from */
	readonly #req: Request;

	/** Request body reader, made when it is first read if the body is small */
	#reader: ReadableStreamDefaultReader | undefined;

	/** Current values being buffered in memory */
	#memory = new Uint8Array(0);

	/** Owned storage for headers and boundaries spanning input chunks. */
	#scratch: Uint8Array<ArrayBuffer>;

	/** Dash and boundary, the first delimiter without a new line before it */
	readonly #opening: string;

	/** Part boundary needle */
	readonly #boundary: Needle;

	/** Where valid data ends, valid < #valid >= invalid or empty space */
	#valid = 0;

	/** Start index of the found needle */
	#start = 0;

	/** Start of unread data within the buffer. */
	#offset = 0;

	/** End index of the found needle */
	#end = 0;

	/** Total bytes read from the stream */
	#payloadSize = 0;

	/**
	 * Split a multipart request into parts.
	 *
	 * @param req Multipart request
	 * @param options Options
	 * @yields Multipart form data `Part`(s)
	 * @throws {TypeError} If request headers are invalid
	 * @example
	 *
	 * ```ts
	 * for await (const part of new Multipart(request)) {
	 * 	// ...
	 * }
	 * ```
	 */
	constructor(req: Request, options?: Multipart.Options) {
		const [mime, params] = Header.shift(req.headers.get(Header.name.type));

		if (!Mime.multipart(mime)) throw new Unsupported("Unsupported Media Type");

		const { boundary } = Header.params(params, true);

		if (!boundary) throw new Malformed("Boundary Not Found");
		// RFC 2046: 1 to 70 characters from a limited set, not ending in a space
		if (!/^[\w'()+,./:=? -]{0,69}[\w'()+,./:=?-]$/.test(boundary))
			throw new Malformed("Invalid Boundary");

		let key: keyof Multipart.Options;
		for (key in options) {
			const value = options![key]!;
			// undefined or NaN, such as from an unset environment variable, would
			// turn the limit off, so it keeps the default
			if (value >= 0) this.#options[key] = value;
		}
		this.#req = req;

		// a server makes a stream of a body when it is asked for one, which costs
		// more than all the rest of reading a small form
		if (!this.#isSmall()) this.#open();

		this.#opening = `--${boundary}`;
		this.#boundary = new Needle(`\r\n${this.#opening}`);

		// allocated lazily on first copy so small forms don't allocate 65KB upfront;
		// a plain buffer, a resizable one is slower to make and to search
		this.#scratch = new Uint8Array(0);
	}

	/** @returns `true` for a body whose stated length is small and within the limits */
	#isSmall() {
		const length = Number(this.#req.headers.get(Header.name.length));
		return (
			length > 0 &&
			length <=
				Math.min(Multipart.#small, this.#options.memory, this.#options.payload)
		);
	}

	/** Start to read the body as a stream */
	#open() {
		if (!this.#req.body) throw new Malformed("No Request Body");
		this.#reader ??= this.#req.body.getReader();
	}

	/** Read all of a small body */
	async #whole() {
		const value = new Uint8Array(await this.#req.arrayBuffer());
		if (!value.length) throw new Malformed("No Request Body");
		// its length was only stated, so it is still held to the limits
		this.#read({ done: false, value }, true, true);
		// these bytes are the parser's own
		this.#scratch = value;
	}

	/** @returns The next chunk of the body, none after one read at once */
	#next():
		| Promise<ReadableStreamReadResult<Uint8Array<ArrayBuffer>>>
		| ReadableStreamReadDoneResult<Uint8Array<ArrayBuffer>> {
		return this.#reader?.read() ?? { done: true, value: undefined };
	}

	/** Account for a source read and append or temporarily borrow its bytes. */
	#read(
		next: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>,
		append = true,
		borrow = false,
	) {
		if (next.done) return true;
		const nextLength = next.value.length;
		if ((this.#payloadSize += nextLength) > this.#options.payload) {
			throw new Limit("Payload Too Large");
		}
		if (append) {
			const length = this.#valid - this.#offset;
			const required = length + nextLength;
			if (required > this.#options.memory) {
				throw new Limit("Multipart buffer limit exceeded");
			}
			if (length || !borrow) {
				this.#retain();
				if (required > this.#scratch.length) {
					const grown = new Uint8Array(
						Math.min(
							this.#options.memory,
							Math.max(
								required + (this.#scratch.length ? 0 : Size.kb),
								this.#scratch.length ? this.#scratch.length * 2 : 4 * Size.kb,
							),
						),
					);
					if (length) grown.set(this.#scratch.subarray(0, length));
					this.#memory = this.#scratch = grown;
				}
				this.#scratch.set(next.value, length);
			} else {
				// the caller must consume or retain these bytes before yielding
				this.#memory = next.value;
			}
			this.#valid = required;
			this.#start -= this.#offset;
			this.#end -= this.#offset;
			this.#offset = 0;
		}
	}

	/** Preserve unread bytes before the source can reuse its input storage. */
	#retain() {
		const length = this.#valid - this.#offset;
		if (length > this.#scratch.length)
			this.#scratch = new Uint8Array(
				Math.min(this.#options.memory, Math.max(length + Size.kb, 4 * Size.kb)),
			);
		if (length)
			this.#scratch.set(this.#memory.subarray(this.#offset, this.#valid));
		this.#memory = this.#scratch;
		this.#valid = length;
		this.#start -= this.#offset;
		this.#end -= this.#offset;
		this.#offset = 0;
	}

	/**
	 * Cuts off the buffer < end index.
	 *
	 * @returns Shifted off buffer < start index
	 */
	#shift() {
		const before = this.#memory.subarray(this.#offset, this.#start);
		this.#offset = this.#start = this.#end;

		return before;
	}

	/**
	 * Attempts to find the needle within the current buffer (haystack).
	 * Sets start and end to the start and end of the found needle, or the
	 * safe place to start the next search from if not found.
	 *
	 * @param needle Needle to find
	 * @returns `true` if found
	 */
	#locate(needle: Needle) {
		const haystack = this.#memory;
		const haystackLength = this.#valid;
		const { anchor, end, length, skip } = needle;
		const byte = needle[anchor]!;
		const last = needle[end]!;

		/** @returns If the needle ends at `i` */
		const ends = (i: number) => {
			// the anchor is checked before comparing, so a haystack of near
			// matches costs one read for each of its bytes
			if (haystack[i] !== last || haystack[i - end + anchor] !== byte)
				return false;

			const start = i - end;
			let match = 0;
			while (match < length && needle[match] === haystack[start + match])
				match++;

			return match === length;
		};

		// reading only where the needle would end skips most of the haystack,
		// `Uint8Array.indexOf` reads every byte of it, and in V8 does so several
		// times slower than a loop
		let i = this.#start + end;
		const near = Math.min(haystackLength, i + Multipart.#near);
		while (i < near && !ends(i)) i += skip[haystack[i]!]!;

		if (i >= near && i < haystackLength) {
			// a longer value: each read waits on the one before, so two searches
			// run at once, one over each half: the first half's match is the
			// earlier one
			let j = (i + haystackLength) >> 1;
			const half = j;
			let later = -1;

			for (; i < half; i += skip[haystack[i]!]!) {
				if (ends(i)) break;
				if (later === -1 && j < haystackLength) {
					if (ends(j)) later = j;
					else j += skip[haystack[j]!]!;
				}
			}

			if (i >= half) {
				i = later;
				if (i === -1)
					for (i = j; i < haystackLength && !ends(i); i += skip[haystack[i]!]!);
			}
		}

		if (i < haystackLength) {
			this.#start = i - end;
			this.#end = this.#start + length;
			return true;
		}

		// where to safely start the next search in the concatenated chunk result
		// go back len - 1 in case it was partially at the end
		this.#start = this.#end = Math.max(
			this.#offset,
			haystackLength - (length - 1),
		);
		return false;
	}

	/**
	 * @param needle Needle to find
	 * @returns If found, shifts the buffer and returns the result.
	 */
	#find(needle: Needle) {
		if (this.#locate(needle)) return this.#shift();
	}

	/**
	 * Tries to find the needle in the buffer, if not found, the next
	 * chunk is read an concatenated onto the buffer.
	 *
	 * @param needle Needle to find
	 * @returns Buffer up until the found needle
	 */
	async #findConcat(needle: Needle) {
		let found: Uint8Array | undefined;
		while (!(found = this.#find(needle)) && !this.#read(await this.#next()));
		return found;
	}

	/**
	 * @param needle Needle to find
	 * @returns Stream that streams the content until the next find, and its
	 * state: whether it reached the needle, and its pull in progress
	 */
	#findStream(needle: Needle) {
		let pending: Uint8Array<ArrayBuffer> | undefined;
		const state: {
			/** Reached the needle */
			ended: boolean;
			/** The parser moved on, so a reader left on it gets no more */
			detached: boolean;
			/** Pull in progress, finished before the parser reads on */
			pulling?: Promise<void>;
		} = { ended: false, detached: false };
		const pull = async (c: ReadableByteStreamController) => {
			if (state.detached) {
				c.close();
				c.byobRequest?.respond(0);
				return;
			}

			if (!pending?.length) {
				let found: Uint8Array<ArrayBuffer> | undefined;
				for (
					let done: boolean | undefined;
					!(found = this.#find(needle)) && !done;
					done = this.#read(await this.#next(), true, true)
				) {
					// retain only a suffix that could begin a boundary
					this.#start = this.#end = this.#valid;
					const last = this.#valid - 1;
					if (this.#valid > this.#offset) {
						const byte = this.#memory[last]!;
						// each place the needle has the byte, the last one first
						search: for (
							let i = needle.lastIndexOf(byte);
							i !== -1;
							i = i ? needle.lastIndexOf(byte, i - 1) : -1
						) {
							for (
								let match = i, cursor = last;
								match >= 0 &&
								cursor >= this.#offset &&
								needle[match] === this.#memory[cursor];
								match--, cursor--
							) {
								if (match === 0) {
									this.#start = this.#end = cursor;
									break search;
								}
							}
						}
					}
					pending = this.#shift();
					if (pending.length) break;
					if (this.#memory !== this.#scratch) this.#retain();
				}
				if (!pending?.length) {
					// the body ended inside the part
					if (!found) throw new Malformed(Multipart.#unexpectedEnd);
					pending = found;
					state.ended = true;
				}
			}

			if (pending?.length) {
				const request = c.byobRequest;
				const view = request?.view;
				if (view) {
					const length = Math.min(view.byteLength, pending.length);
					new Uint8Array(view.buffer, view.byteOffset, length).set(
						pending.subarray(0, length),
					);
					pending = pending.subarray(length);
					request.respond(length);
				} else {
					// byte-stream enqueue transfers this independent allocation
					c.enqueue(new Uint8Array(pending));
					pending = undefined;
				}
			}
			if (this.#memory !== this.#scratch) {
				// source buffers may be reused on the next pull. Borrow only
				// within this synchronous continuation, including small BYOB reads
				if (pending?.length) pending = new Uint8Array(pending);
				this.#retain();
			}
			if (state.ended && !pending?.length) {
				c.close();
				// an empty part or final short BYOB read still needs a response
				c.byobRequest?.respond(0);
			}
		};

		const stream = new ReadableStream({
			type: "bytes",
			pull: (c) => (state.pulling = pull(c)),
		});

		return { stream, state };
	}

	/**
	 * Discard the rest of a part its reader stopped reading, up to its
	 * boundary, so its bytes are never parsed as the next part.
	 *
	 * @param needle Boundary
	 * @returns `false` when the body ends first
	 */
	async #skip(needle: Needle) {
		while (!this.#find(needle)) {
			// only a suffix that could begin the boundary is kept
			this.#offset = this.#start;
			if (this.#read(await this.#next())) return false;
		}
		return true;
	}

	/**
	 * Reads what follows a delimiter: `--` ends the body, a new line starts
	 * the next part's headers, which it is left in front of. Spaces and tabs
	 * before the new line are transport padding, which RFC 2046 says to ignore.
	 *
	 * @returns `true` when the delimiter closes the body
	 * @throws {Malformed} Otherwise, since RFC 2046 does not let the boundary
	 * start a line of content, as in `--boundary-suffix`
	 */
	async #closed() {
		/**
		 * @param i Index after the offset
		 * @returns The byte there, reading the next chunk if needed
		 */
		const at = async (i: number) => {
			while (
				this.#valid - this.#offset <= i &&
				!this.#read(await this.#next())
			);
			return this.#valid - this.#offset > i
				? this.#memory[this.#offset + i]
				: undefined;
		};

		if ((await at(0)) === 45 && (await at(1)) === 45) {
			// done, drain any epilogue without parsing it
			while (!this.#read(await this.#next(), false));
			return true;
		}

		// consumed as it is read, so padding cannot fill the buffer
		for (let byte = await at(0); byte === 32 || byte === 9; byte = await at(0))
			this.#start = this.#end = ++this.#offset;

		if ((await at(0)) === 13 && (await at(1)) === 10) return false;

		throw new Malformed("Invalid Boundary");
	}

	/**
	 * Most bodies start with their first delimiter, so it is not looked for.
	 *
	 * @returns `true` when what has arrived does, which is then read
	 */
	#starts() {
		const boundary = this.#boundary;
		const length = boundary.length - 2;
		if (this.#valid < length) return false;

		// without the new line before it
		for (let i = 0; i < length; i++)
			if (this.#memory[i] !== boundary[i + 2]) return false;

		this.#offset = this.#start = this.#end = length;
		return true;
	}

	/**
	 * @returns `true` when what follows a delimiter has arrived and starts a
	 * part, as most do, so there is nothing to wait for
	 */
	#opened() {
		return (
			this.#valid - this.#offset > 1 &&
			this.#memory[this.#offset] === 13 &&
			this.#memory[this.#offset + 1] === 10
		);
	}

	/** @returns Multipart form data `Part`(s) */
	[Symbol.asyncIterator](): AsyncGenerator<Multipart.Part, void> {
		// without fields to read as text, each is a `Part`
		return this[TextPart.read]();
	}

	/**
	 * @param texts Takes the value of each text field it reads that is already
	 * in memory
	 * @yields Each other part
	 */
	async *[TextPart.read](texts?: Texts): AsyncGenerator<Multipart.Part, void> {
		let complete = false;

		try {
			if (!this.#reader) {
				if (texts?.whole) await this.#whole();
				else this.#open();
			}

			if (this.#reader) this.#read(await this.#next());
			if (!this.#starts()) {
				let preamble = await this.#findConcat(new Needle(this.#opening));
				// the first delimiter starts the body or a line, one mentioned
				// within a line of the preamble is not one
				if (
					preamble?.length &&
					!(preamble.at(-2) === 13 && preamble.at(-1) === 10)
				)
					preamble = await this.#findConcat(this.#boundary);
				if (!preamble) throw new Malformed("Missing Opening Boundary");
			}

			// a form without fields sends only the closing delimiter
			for (let i = 0; this.#opened() || !(await this.#closed()); i++) {
				const named =
					texts && TextPart.named(this.#memory, this.#offset, this.#valid);
				let headers: Uint8Array | undefined;

				if (named) {
					if (i === this.#options.parts) throw new Limit("Too Many Parts");

					const memory = this.#memory;
					const headersStart = this.#offset;
					// they end with the quote after the name, and an empty line
					const start = named[1] + 5;
					this.#offset = this.#start = this.#end = start;

					// only when what has arrived could hold its end
					if (this.#valid - start >= this.#boundary.length) {
						const name = TextPart.decode(memory, ...named);

						// when its end has not arrived, the search goes on as a stream
						if (texts.reads(name) && this.#locate(this.#boundary)) {
							const value = TextPart.decode(memory, start, this.#start);
							this.#offset = this.#start = this.#end;
							texts.take(name, value);
							continue;
						}
					}

					headers = memory.subarray(headersStart, named[1] + 1);
				} else {
					const needle = (Multipart.#newLine ??= new Needle("\r\n\r\n"));
					headers = this.#find(needle) ?? (await this.#findConcat(needle));
					// a body ends with the closing delimiter, after the last part
					if (!headers) throw new Malformed(Multipart.#unexpectedEnd);
					if (i === this.#options.parts) throw new Limit("Too Many Parts");
				}

				const { stream, state } = this.#findStream(this.#boundary);
				let part: Part;
				try {
					part = new Part(this.#req, stream, headers);
				} catch (error) {
					// an invalid header name or value, the client's error
					throw error instanceof Malformed
						? error
						: new Malformed("Invalid Part Header");
				}
				yield part;

				// the next part starts after this one's boundary, however much of it
				// was read: skip the rest here, never parse it as headers
				if (!state.ended) {
					state.detached = true;
					await state.pulling?.catch(() => {});
					if (!state.ended && !(await this.#skip(this.#boundary)))
						throw new Malformed(Multipart.#unexpectedEnd);
				}
			}

			complete = true;
		} finally {
			// stopped early by a limit, an error, or the caller, so stop the upload
			if (!complete) await this.#reader?.cancel().catch(() => {});
			this.#reader?.releaseLock();
		}
	}

	/**
	 * Read every part into `FormData`, within the parser's limits.
	 *
	 * Only use `data` when buffering all content is needed, otherwise iterate through
	 * the multipart using `for await...of` instead.
	 *
	 * @returns Buffered `FormData`
	 */
	async data() {
		const data = new FormData();

		for await (const part of this) {
			if (part.name !== null) data.append(part.name, await part.value());
		}

		return data;
	}
}
