import type { Context as View } from "../context/read.js";
import type { JSX } from "../jsx/index.js";
import { Codec, Size } from "../util/index.js";

/** Chunk of a rendered element: text, or markup */
export class Chunk {
	/** Text, or markup when `raw` */
	readonly value: string;

	/** `true` if the value is markup, which is not escaped */
	readonly raw: boolean | undefined;

	/**
	 * Chunk of a rendered element.
	 *
	 * @param value Text, escaped when it is rendered as markup
	 * @param raw Set to `true` if the value is safe markup that should not be escaped
	 */
	constructor(value: unknown, raw?: boolean) {
		this.value = String(value ?? "");
		this.raw = raw;
	}

	/**
	 * @returns Safe markup to render
	 */
	toString(): string {
		return this.raw ? this.value : escape(this.value);
	}
}

/**
 * Start or end tag of an element, internal to ovr. It keeps the element's
 * name and props, so the render can also be written as Markdown.
 */
export class Tag extends Chunk {
	/** Tag name */
	readonly name: string;

	/** Props of a start tag, `undefined` for an end tag */
	readonly props: JSX.Props | undefined;

	/** `true` for a start tag without an end tag, such as `<input>` */
	readonly closed: boolean | undefined;

	/**
	 * @param name Tag name
	 * @param props Props of a start tag
	 * @param closed The element has no end tag
	 */
	constructor(name: string, props?: JSX.Props, closed?: boolean) {
		super("", true);
		this.name = name;
		this.props = props;
		this.closed = closed;
	}

	/** @returns The tag's markup, built when it is written */
	override toString() {
		const { name, props } = this;
		if (!props) return `</${name}>`;

		// faster to concatenate attributes than to yield them as separate chunks
		let opening = name;

		for (const key in props) {
			// more memory efficient to skip children instead of destructuring and
			// using ...rest. A name that would break the tag, such as a key of an
			// object from a user spread into props, is left out
			if (key === "children" || !attributeName.test(key)) continue;

			const value = props[key];

			if (value === true) {
				// just put the key without the value
				opening += ` ${key}`;
			} else if (typeof value === "string") {
				// a link that runs script, such as a website a user gave, is left out
				if (!(
					value.includes(":") &&
					urls.has(key.toLowerCase()) &&
					script.test(value)
				))
					opening += ` ${key}="${escape(value, true)}"`;
			} else if (typeof value === "number" || typeof value === "bigint") {
				opening += ` ${key}="${value}"`;
			}
			// otherwise, don't include the attribute
		}

		return name === "html"
			? `<!doctype html><${opening}>`
			: name === "xml"
				? `<?${opening}?>`
				: `<${opening}>`;
	}
}

/**
 * An element whose only child is text, the most common element, internal to
 * ovr: its tags and its text in one chunk.
 */
export class Leaf extends Tag {
	/** Text, escaped when it is written */
	readonly text: string;

	/**
	 * @param name Tag name
	 * @param props Props of the start tag
	 * @param text The element's text
	 */
	constructor(name: string, props: JSX.Props, text: string | number) {
		super(name, props);
		this.text = String(text);
	}

	override toString() {
		return `${super.toString()}${escape(this.text)}</${this.name}>`;
	}
}

/**
 * Markup with the Markdown agents get in its place, from `Render.raw`, internal to ovr. It
 * is written as its markup, and as its source in Markdown.
 */
export class Source extends Chunk {
	/** Markdown source */
	readonly markdown: string;

	/**
	 * @param markdown Markdown source
	 * @param html Safe markup it renders to
	 */
	constructor(markdown: unknown, html: unknown) {
		super(html, true);
		this.markdown = String(markdown ?? "");
	}
}

/**
 * Chunks a later sibling rendered while an earlier one was still rendering,
 * yielded together once they are next. Internal to ovr.
 */
export class Group extends Chunk {
	/** Chunks in order */
	readonly chunks: Chunk[];

	/** @param chunks Chunks in order */
	constructor(chunks: Chunk[]) {
		super("", true);
		this.chunks = chunks;
	}

	override toString() {
		// `join` is several times slower for chunks than for strings
		let markup = "";
		for (const chunk of this.chunks) markup += chunk.toString();
		return markup;
	}
}

/** End tags by name, shared by every render */
const ends = new Map<string, Tag>();

/** A tag name, which cannot end its tag or start a comment */
const tagName = /^[a-z][^\s\p{Cc}"'<>/=]*$/iu;

/** An attribute name, which cannot end its tag or start another attribute */
const attributeName = /^[^\s\p{Cc}"'<>/=]+$/u;

/** Attributes whose URL a browser follows or loads */
const urls = new Set([
	"href",
	"src",
	"action",
	"formaction",
	"data",
	"xlink:href",
]);

/** A `javascript:` URL, as a browser reads one, with the characters it skips */
const script =
	/^[\0-\x20]*j[\t\n\r]*a[\t\n\r]*v[\t\n\r]*a[\t\n\r]*s[\t\n\r]*c[\t\n\r]*r[\t\n\r]*i[\t\n\r]*p[\t\n\r]*t[\t\n\r]*:/i;

/**
 * HTML tags that do not require a closing tag.
 *
 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Glossary/Void_element#self-closing_tags)
 */
const voids = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"source",
	"track",
	"wbr",
	"xml",
]);

/**
 * Element created by `jsx`, internal to ovr. A render reads its tag and props
 * instead of iterating it, which costs a promise for each chunk at every level
 * of the tree. Anything else can still iterate it as the generator of its
 * chunks.
 */
export class Element implements AsyncGenerator<Chunk, void, unknown> {
	/** Tag name, or component */
	readonly tag: string | Component;

	/** Props */
	readonly props: JSX.Props;

	/** Rendered, or being rendered, which a generator is only once */
	#taken = false;

	/** Chunks for what iterates the element itself */
	#chunks?: AsyncGenerator<Chunk, void, unknown>;

	/**
	 * @param tag Tag name, or component
	 * @param props Props
	 */
	constructor(tag: string | Component, props: JSX.Props) {
		this.tag = tag;
		this.props = props;
	}

	/** @returns `true` once, to the render that writes the element */
	take() {
		return !this.#taken && (this.#taken = true);
	}

	/**
	 * Generator of the element's chunks, empty if it was already rendered.
	 * Chunks, not strings, so a render it is part of keeps its tags and what
	 * is already escaped.
	 *
	 * @param context Request the element is rendered for, which a render
	 * that iterates the element gives, and anything else has none of
	 * @returns The generator, the same one however often it is asked for
	 */
	chunks(context?: View): AsyncGenerator<Chunk, void, unknown> {
		return (this.#chunks ??= (async function* (element) {
			const render = new Renderer(element, undefined, context);

			try {
				for (let result: Step; (result = render.step());) {
					if (result instanceof Chunk) yield result;
					else await result;
				}
			} finally {
				await render.close();
			}
			// a copy the render can take, since this one now counts as rendered
		})(this.take() ? new Element(this.tag, this.props) : null));
	}

	/** @returns The element's next chunk */
	next() {
		return this.chunks().next();
	}

	/**
	 * @param value Returned when it is done
	 * @returns The end of the chunks
	 */
	return(value: void | PromiseLike<void>) {
		return this.chunks().return(value);
	}

	/**
	 * @param error Thrown into the render
	 * @returns The next chunk, if the render catches it
	 */
	throw(error: unknown) {
		return this.chunks().throw(error);
	}

	/** @returns The element, its own iterator */
	[Symbol.asyncIterator]() {
		return this;
	}

	async [Symbol.asyncDispose]() {
		await this.return();
	}
}

/**
 * A component: called with its props, and the context of the request it is
 * rendered for.
 */
type Component = (props: any, c: View<any>) => JSX.Element;

/** Internal protocol for a render, to read the element it renders. */
export const source = Symbol("source");

/** One step of a render: a chunk, a wait before the next step, or nothing once it is done */
export type Step = Chunk | Promise<unknown> | undefined;

/** Iterator a render is reading, of a generator or anything async iterable */
type Sequence = {
	readonly iterator: Iterator<JSX.Element> | AsyncIterator<JSX.Element>;
	readonly async: boolean;
};

/**
 * Renders an element one chunk at a time, internal to ovr. A step is
 * synchronous unless the element has to be waited for, so nested elements cost
 * a loop instead of a generator and a promise for each chunk at every level.
 */
export class Renderer {
	/** Chunks rendered before the element is its parent's current child */
	queue: Chunk[] | undefined;

	/** Waiting, set by the parent of a child */
	waiting = false;

	/** Nothing more to render, set by the parent of a child */
	done = false;

	/** Element to render next */
	#element: unknown;

	/** `0` no element is next, `1` an element is, `2` the value of a promise is */
	#next: 0 | 1 | 2 = 1;

	/** Disables escaping, for content that is not markup */
	readonly #raw: boolean | undefined;

	/** Request the element is rendered for, given to each component */
	readonly #context: View | undefined;

	/** What follows the element: end tags, and iterators and children in progress */
	#stack: (Tag | Sequence | Parallel)[] | undefined;

	/** The wait the last step returned, if it did */
	#wait: Promise<unknown> | undefined;

	/**
	 * @param element Element to render
	 * @param raw Set to `true` to disable escaping
	 * @param context Request the element is rendered for
	 */
	constructor(
		element: unknown,
		raw: boolean | undefined,
		context: View | undefined,
	) {
		this.#element = element;
		this.#raw = raw;
		this.#context = context;
	}

	/** `true` when nothing remains to step after the chunk just returned */
	get finished() {
		return !this.#next && !this.#stack?.length;
	}

	/**
	 * @returns The next chunk, a promise to wait for before the next step, or
	 * `undefined` once the element is rendered
	 */
	step(): Step {
		this.#wait = undefined;

		for (;;) {
			if (this.#next) {
				let element = this.#element;
				const resolved = this.#next === 2;
				this.#next = 0;
				this.#element = undefined;

				if (!resolved) {
					// modifications
					// these are required to allow functions to be used as children
					// instead of creating a separate component to use them
					if (typeof element === "function") element = element();
					if (element instanceof Promise) {
						return (this.#wait = element.then((value: unknown) => {
							this.#element = value;
							this.#next = 2;
						}));
					}
				}

				// resolve based on type

				if (element == null || typeof element === "boolean" || element === "") {
					// should not render
					continue;
				}

				if (element instanceof Chunk) {
					// already escaped or raw
					return element;
				}

				if (typeof element === "object") {
					// an element is written as markup whatever the options, so one
					// in content that is not markup is iterated as it always was
					if (element instanceof Element && !this.#raw && element.take()) {
						const { tag, props } = element;

						if (typeof tag === "function") {
							// component or fragment
							// a render that is not given a context has none to give
							this.#element = tag(props, this.#context!);
							this.#next = 1;
							continue;
						}

						// intrinsic element, its markup is only built if it is written

						// if children and a void element, render it like normal
						// to account for cases like XML <link>content</link>
						// assumes the user knows what they are doing
						const closed = props.children == null && voids.has(tag);

						if (!closed) {
							// end tags have no props, so one of each is shared
							let end = ends.get(tag);
							if (!end) {
								// checked once for each name, as its end tag is made
								if (!tagName.test(tag))
									throw new TypeError(`Invalid tag name: ${tag}`);
								end = new Tag(tag);
								if (ends.size < 1024) ends.set(tag, end);
							}

							// text alone, the most common child, is one chunk with its tags
							const { children } = props;
							if (typeof children === "string" || typeof children === "number")
								return new Leaf(tag, props, children);

							(this.#stack ??= []).push(end);
							this.#element = children;
							this.#next = 1;
						}

						return new Tag(tag, props, closed);
					}

					if (source in element) {
						// a render as a child: its element, which its strings would
						// be escaped as text
						this.#element = element[source];
						this.#next = 1;
						continue;
					}

					if (Symbol.asyncIterator in element) {
						// any async iterable - lazily resolve
						(this.#stack ??= []).push({
							iterator:
								element instanceof Element
									? // in content that is not markup, or already taken
										element.chunks(this.#context)
									: (element as AsyncIterable<JSX.Element>)[
											Symbol.asyncIterator
										](),
							async: true,
						});
						continue;
					}

					if (Symbol.iterator in element) {
						(this.#stack ??= []).push(
							"next" in element
								? // sync generator - lazily resolve, avoids loading all in memory
									{
										iterator: (element as Iterable<JSX.Element>)[
											Symbol.iterator
										](),
										async: false,
									}
								: // other iterable - array, set, etc.
									new Parallel(
										element as Iterable<JSX.Element>,
										this.#raw,
										this.#context,
									),
						);
						continue;
					}
				}

				// primitive or other object
				return new Chunk(element, this.#raw);
			}

			const stack = this.#stack;
			const top = stack?.[stack.length - 1];

			if (!top) return;

			if (top instanceof Parallel) {
				// stays on the stack to be closed if it throws
				const result = top.step();

				if (!result) stack.pop();
				else if (result instanceof Chunk) return result;
				else return (this.#wait = result);
			} else {
				// an iterator is off the stack while it is read, so one that
				// throws is not closed as well
				stack.pop();

				if (top instanceof Tag) return top; // end tag

				if (top.async) {
					return (this.#wait = Promise.resolve(top.iterator.next()).then(
						(result) => {
							if (!result.done) {
								stack.push(top);
								this.#element = result.value;
								this.#next = 1;
							}
						},
					));
				}

				const result = (top.iterator as Iterator<JSX.Element>).next();

				if (!result.done) {
					stack.push(top);
					this.#element = result.value;
					this.#next = 1;
				}
			}
		}
	}

	/**
	 * Ends the iterators and children in progress, so a generator runs its
	 * `finally` block when the render fails or is not read to its end.
	 */
	async close() {
		try {
			// as `return` does for a generator: a step that is waiting first goes
			// on to its chunk, so a promise it reaches is not left to reject unhandled
			if (this.#wait) {
				await this.#wait;

				for (
					let result: Step;
					(result = this.step()) && !(result instanceof Chunk);
				)
					await result;
			}
		} catch {}

		for (let top; (top = this.#stack?.pop());) {
			try {
				if (top instanceof Parallel) await top.close();
				else if (!(top instanceof Tag)) await top.iterator.return?.();
			} catch {}
		}
	}
}

/**
 * Children of an array, or another iterable that is not a generator: rendered
 * at the same time, and yielded in order.
 */
class Parallel {
	/** Render of each child, or its lone chunk when it finished synchronously */
	readonly #children: (Renderer | Chunk | undefined)[];

	/**
	 * Children after the current one that can step: not waiting, and not done.
	 * Only these are looked at as the others wait, so a list of many children
	 * that each wait costs no more for each one that resolves.
	 */
	readonly #idle: Renderer[] = [];

	/** Index of the child being yielded */
	#current = 0;

	/** A child failed */
	#failed = false;

	/** What the child failed with */
	#error: unknown;

	/** Closed, so no child goes on */
	#closed = false;

	/** Ends the wait for a child */
	#notify: (() => void) | undefined;

	/**
	 * @param elements Children
	 * @param raw Set to `true` to disable escaping
	 * @param context Request the children are rendered for
	 */
	constructor(
		elements: Iterable<JSX.Element>,
		raw: boolean | undefined,
		context: View | undefined,
	) {
		this.#children = [];

		// each child starts before any is waited for
		for (const element of elements) {
			if (element == null || typeof element === "boolean" || element === "")
				continue;

			if (
				typeof element === "string" ||
				typeof element === "number" ||
				typeof element === "bigint"
			) {
				this.#children.push(new Chunk(element, raw));
				continue;
			}

			if (element instanceof Chunk) {
				this.#children.push(element);
				continue;
			}

			if (
				!raw &&
				element instanceof Element &&
				typeof element.tag === "string"
			) {
				const { tag, props } = element;
				const { children } = props;

				if (children == null && voids.has(tag) && element.take()) {
					this.#children.push(new Tag(tag, props, true));
					continue;
				}

				if (
					(typeof children === "string" || typeof children === "number") &&
					ends.has(tag) &&
					element.take()
				) {
					this.#children.push(new Leaf(tag, props, children));
					continue;
				}
			}

			const child = new Renderer(element, raw, context);
			const chunk = this.#advance(child);

			if (chunk && child.done) {
				this.#children.push(chunk);
			} else {
				if (chunk) child.queue = [chunk];
				if (this.#children.push(child) > 1 && !child.done && !child.waiting)
					this.#idle.push(child);
			}
		}
	}

	/** @returns The next step of the children, in their order */
	step(): Step {
		for (;;) {
			if (this.#failed) throw this.#error;

			const child = this.#children[this.#current];

			if (!child) return;

			if (child instanceof Chunk) {
				this.#children[this.#current++] = undefined;
				if (this.#idle.length) this.#rest();
				return child;
			}

			const chunks = child.queue;

			if (chunks) {
				child.queue = undefined;

				// the others go on as the current one is read, so whatever they
				// wait for has started before they are next
				if (this.#idle.length) this.#rest();

				// chunks are queued, never changed, the same chunk may be rendered again
				return chunks.length === 1 ? chunks[0] : new Group(chunks);
			}

			if (child.done) this.#children[this.#current++] = undefined;
			else if (child.waiting) return this.#wait(child);
			else {
				const chunk = this.#advance(child);

				if (chunk) {
					if (this.#idle.length) this.#rest();
					return chunk;
				}
			}
		}
	}

	/** Ends the children in progress. */
	close() {
		this.#closed = true;
		this.#wake();

		const closing: Promise<void>[] = [];
		for (const child of this.#children)
			if (child instanceof Renderer) closing.push(child.close());

		return Promise.allSettled(closing);
	}

	/**
	 * Steps a child once.
	 *
	 * @param child Child that is not waiting
	 * @returns The chunk, if it rendered one
	 */
	#advance(child: Renderer) {
		let result: Step;

		try {
			result = child.step();
		} catch (error) {
			return this.#fail(error);
		}

		if (result instanceof Chunk) {
			if (child.finished) child.done = true;
			return result;
		}

		if (result) {
			child.waiting = true;
			result.then(
				() => {
					child.waiting = false;

					// a step goes on to its chunk without being asked again, so
					// whatever the child waits for next starts as soon as it can
					if (!this.#failed && !this.#closed) {
						const chunk = this.#advance(child);

						if (chunk) (child.queue ??= []).push(chunk);
						if (
							!child.done &&
							!child.waiting &&
							child !== this.#children[this.#current]
						)
							this.#idle.push(child);
					}

					this.#wake();
				},
				(error: unknown) => this.#fail(error),
			);
		} else child.done = true;
	}

	/**
	 * Steps each child after the current one that can step. Their chunks are
	 * queued until they are the current one.
	 *
	 * @returns `true` if a child stepped
	 */
	#rest() {
		const idle = this.#idle;

		if (!idle.length || this.#failed || this.#closed) return false;

		const current = this.#children[this.#current];
		let stepped = false;
		let kept = 0;

		for (let i = 0; i < idle.length; i++) {
			const child = idle[i]!;

			// the current child is stepped as it is read
			if (child !== current) {
				const chunk = this.#advance(child);

				if (chunk) (child.queue ??= []).push(chunk);
				// one that waits is added again once it can step
				if (!child.done && !child.waiting) idle[kept++] = child;
				stepped = true;
			}
		}

		idle.length = kept;

		return stepped;
	}

	/**
	 * Waits for the current child. The others go on meanwhile, a round of
	 * steps at a time, so the current one is next as soon as it can be.
	 *
	 * @param child Current child, which is waiting
	 */
	async #wait(child: Renderer) {
		while (child.waiting && !this.#failed && !this.#closed) {
			if (this.#rest()) await undefined;
			else await new Promise<void>((resolve) => (this.#notify = resolve));
		}
	}

	/** Ends the wait, if there is one, to look at the children again. */
	#wake() {
		const notify = this.#notify;
		this.#notify = undefined;
		notify?.();
	}

	/** @param error What a child failed with, the first is thrown */
	#fail(error: unknown) {
		if (!this.#failed) {
			this.#failed = true;
			this.#error = error;
		}

		this.#wake();
	}
}

/**
 * A render piped into a `ReadableStream`, internal to ovr.
 *
 * @param render Render of markup, or of text such as Markdown
 * @returns `ReadableStream` of what it renders
 */
export const readable = (render: {
	step(): Chunk | string | Promise<unknown> | undefined;
	close(): Promise<unknown>;
}) => {
	// `highWaterMark` defaults to 1
	// https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/ReadableStream#highwatermark
	// setting this ensures at least a small buffer is maintained if the
	// underlying server does not have its own high water mark set
	// https://blog.cloudflare.com/unpacking-cloudflare-workers-cpu-performance-benchmarks/#inefficient-streams-adapters
	// in Node, the default is 16kb, so this stacks another 2kb in front
	// https://nodejs.org/api/http.html#outgoingmessagewritablehighwatermark
	const highWaterMark = 2 * Size.kb;

	/** Wait a pull left for the next one, since it had text to send first */
	let wait: Promise<unknown> | undefined;

	/** Cancelled, so a pull that was waiting does not render more */
	let cancelled = false;

	return new ReadableStream<Uint8Array>(
		{
			// enables zero-copy transfer from underlying source when queue is empty
			// https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_byte_streams#overview
			type: "bytes",
			// `pull` ensures backpressure and cancelled requests stop the render
			async pull(c) {
				let text = "";
				let result: ReturnType<typeof render.step>;

				try {
					if (wait) {
						const last = wait;
						wait = undefined;
						await last;
					}

					// the stream pulls until its queue is full, and each chunk it is
					// given costs far more than rendering one. So what is rendered
					// without waiting is sent together, up to as much as the stream
					// would have pulled
					while (!cancelled && (result = render.step())) {
						if (!(result instanceof Promise)) {
							text += result.toString();
							if (text.length >= highWaterMark) break;
						} else if (text) {
							// send what is rendered before waiting for more
							wait = result;
							// handled when it is awaited, by the next pull or the close
							result.catch(() => {});
							break;
						} else await result;
					}
				} catch (error) {
					await render.close();
					throw error;
				}

				if (cancelled) return;

				if (text) {
					c.enqueue(
						// need to encode for Node (ex: during prerendering) or it will error
						// doesn't seem to be needed for browsers
						// faster than piping through a `TextEncoderStream`
						Codec.encode(text),
					);
				}

				if (!result) c.close();
			},
			async cancel() {
				cancelled = true;
				await render.close();
			},
		},
		{ highWaterMark },
	);
};

/**
 * Escapes text for markup.
 *
 * @param text Text to escape
 * @param attr Set to `true` if the value is an attribute, otherwise it is content
 * @returns Escaped text
 */
export function escape(text: string, attr?: boolean) {
	// most text has nothing to escape, which `includes` finds fastest
	if (text.includes("&")) text = text.replaceAll("&", "&amp;");
	if (text.includes("<")) text = text.replaceAll("<", "&lt;");
	if (attr && text.includes('"')) text = text.replaceAll('"', "&quot;");
	return text;
}
