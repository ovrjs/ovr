import type { Context as View } from "../context/read.js";
import type { JSX } from "../jsx/index.js";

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
		return this.raw ? this.value : Markup.escape(this.value);
	}
}

/**
 * Start or end tag of an element, internal to ovr. It keeps the element's
 * name and props, so the render can also be written as Markdown.
 */
export class Tag extends Chunk {
	/** An attribute name, which cannot end its tag or start another attribute */
	static readonly #attributeName = /^[^\s\p{Cc}"'<>/=]+$/u;

	/**
	 * Attribute names already checked: what is written before the value, and
	 * whether the value is a URL, or `null` for a name that is left out
	 */
	static readonly #attributes = new Map<
		string,
		{ readonly start: string; readonly url: boolean } | null
	>();

	/** Attributes whose URL a browser follows or loads */
	static readonly #urls = new Set([
		"href",
		"src",
		"action",
		"formaction",
		"data",
		"xlink:href",
	]);

	/** A `javascript:` URL, as a browser reads one, with the characters it skips */
	static readonly #script =
		/^[\0-\x20]*j[\t\n\r]*a[\t\n\r]*v[\t\n\r]*a[\t\n\r]*s[\t\n\r]*c[\t\n\r]*r[\t\n\r]*i[\t\n\r]*p[\t\n\r]*t[\t\n\r]*:/i;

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

		return Tag.start(Tags.get(name), props);
	}

	/**
	 * @param key Attribute name
	 * @returns How the attribute is written, `null` if it is left out
	 */
	static #attribute(key: string) {
		let attribute = Tag.#attributes.get(key);

		if (attribute === undefined) {
			// a name that would break the tag, such as a key of an object from a
			// user spread into props, is left out
			attribute = Tag.#attributeName.test(key)
				? { start: ` ${key}="`, url: Tag.#urls.has(key.toLowerCase()) }
				: null;
			// names can come from a user, so not every one is kept
			if (Tag.#attributes.size < 1024) Tag.#attributes.set(key, attribute);
		}

		return attribute;
	}

	/**
	 * @param tags How the element's tags are written
	 * @param props Props of the element
	 * @returns Markup of its start tag
	 */
	static start(tags: Tags, props: JSX.Props) {
		let start = tags.start;

		for (const key in props) {
			// more memory efficient to skip children instead of destructuring and
			// using ...rest
			if (key === "children") continue;

			const value = props[key];
			const type = typeof value;

			if (type === "string") {
				const attribute = Tag.#attribute(key);
				// a link that runs script, such as a website a user gave, is left out
				if (
					attribute &&
					!(
						attribute.url &&
						(value as string).includes(":") &&
						Tag.#script.test(value as string)
					)
				)
					start += attribute.start + Markup.escape(value as string, true) + '"';
			} else if (type === "number" || type === "bigint") {
				const attribute = Tag.#attribute(key);
				if (attribute) start += attribute.start + String(value) + '"';
			} else if (value === true && Tag.#attribute(key)) {
				// just put the key without the value
				start += ` ${key}`;
			}
			// otherwise, don't include the attribute
		}

		// most elements have no attributes, and share one string
		return start === tags.start ? tags.open : start + tags.end;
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
		return `${super.toString()}${Markup.escape(this.text)}</${this.name}>`;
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

/** How the tags of a name are written, shared by every render. */
class Tags {
	/** Tags by name */
	static readonly #names = new Map<string, Tags>();

	/** A tag name, which cannot end its tag or start a comment */
	static readonly #valid = /^[a-z][^\s\p{Cc}"'<>/=]*$/iu;

	/**
	 * HTML tags that do not require a closing tag.
	 *
	 * [MDN Reference](https://developer.mozilla.org/en-US/docs/Glossary/Void_element#self-closing_tags)
	 */
	static readonly #voids = new Set([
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

	/** Start tag up to its attributes */
	readonly start: string;

	/** What ends the start tag */
	readonly end: string;

	/** Markup of the start tag without attributes */
	readonly open: string;

	/** End tag, which has no props, so one is shared */
	readonly close: Tag;

	/** Markup of the end tag */
	readonly closed: string;

	/** Has no end tag, unless it has children */
	readonly void: boolean;

	/** @param name Tag name */
	private constructor(name: string) {
		const xml = name === "xml";
		this.start =
			name === "html" ? "<!doctype html><html" : xml ? "<?xml" : `<${name}`;
		this.end = xml ? "?>" : ">";
		this.open = this.start + this.end;
		this.close = new Tag(name);
		this.closed = `</${name}>`;
		this.void = Tags.#voids.has(name);
	}

	/**
	 * @param name Tag name
	 * @returns Its tags
	 */
	static get(name: string) {
		let tags = Tags.#names.get(name);

		if (!tags) {
			// checked once for each name
			if (!Tags.#valid.test(name))
				throw new TypeError(`Invalid tag name: ${name}`);
			tags = new Tags(name);
			if (Tags.#names.size < 1024) Tags.#names.set(name, tags);
		}

		return tags;
	}
}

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
			const render = new Renderer({ context }, element);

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

/** Shared operations for rendering markup. */
export class Markup {
	/** Internal protocol for a render, to read the element it renders. */
	static readonly source = Symbol("source");

	/**
	 * Escapes text for markup.
	 *
	 * @param text Text to escape
	 * @param attr Set to `true` if the value is an attribute, otherwise it is content
	 * @returns Escaped text
	 */
	static escape(text: string, attr?: boolean) {
		// most text has nothing to escape, which `includes` finds fastest
		if (text.includes("&")) text = text.replaceAll("&", "&amp;");
		if (text.includes("<")) text = text.replaceAll("<", "&lt;");
		if (attr && text.includes('"')) text = text.replaceAll('"', "&quot;");
		return text;
	}
}

/** What a step renders: a chunk, or the text of as many as it could write */
type Output = Chunk | string;

/** One step of a render: output, a wait before the next step, or nothing once it is done */
export type Step = Output | Promise<unknown> | undefined;

/** Iterator a render is reading, of a generator or anything async iterable */
type Sequence = {
	readonly iterator: Iterator<JSX.Element> | AsyncIterator<JSX.Element>;
	readonly async: boolean;
};

/** What follows an element: end tags, and iterators and children in progress */
type Stack = (Tags | List | Sequence | Parallel)[];

/** Array whose children are written in place, for as long as none has to wait */
class List {
	/** Children */
	readonly children: readonly unknown[];

	/** Index of the next child */
	next = 0;

	/** Length of the step's text before the current child */
	start = 0;

	/** @param children Children */
	constructor(children: readonly unknown[]) {
		this.children = children;
	}
}

/** Options of a render, the same for each of its children */
type Options = {
	/** Disables escaping, for content that is not markup */
	readonly raw?: boolean | undefined;

	/** Request the element is rendered for, given to each component */
	readonly context?: View | undefined;

	/**
	 * Steps are text instead of chunks: all that renders without waiting, up
	 * to about `Renderer.limit`, written as it is reached. Nothing is allocated
	 * for each element, so it is several times faster, for a render that only
	 * needs its markup.
	 */
	readonly text?: boolean;

	/**
	 * Steps are groups of chunks: all that renders without waiting, up to about
	 * `Renderer.most`, for a render that reads chunks and not when each is
	 * ready. A chunk is passed on by each list it is within, so one at a time
	 * costs far more in deep markup.
	 */
	readonly groups?: boolean;

	/**
	 * Renders that are done, for the next children to use, so a list in each
	 * item of a list does not make its own. Never more than are in use at once.
	 */
	spares?: Renderer[];
};

/**
 * Renders an element one step at a time, internal to ovr. A step is
 * synchronous unless the element has to be waited for, so nested elements cost
 * a loop instead of a generator and a promise for each chunk at every level.
 */
export class Renderer {
	/**
	 * Length of text a step stops at, so siblings go on together, and a stream
	 * renders about as far ahead as its buffer
	 */
	static readonly limit = 2048;

	/** Number of chunks a step stops at, when its steps are groups */
	static readonly most = 64;

	/** Output rendered before the element is its parent's current child */
	queue: Output[] | undefined;

	/** Waiting, set by the parent of a child */
	waiting = false;

	/** Nothing more to render, set by the parent of a child */
	done = false;

	/** Element to render next */
	#element: unknown;

	/** `0` no element is next, `1` an element is, `2` the value of a promise is */
	#next: 0 | 1 | 2 = 1;

	/** Options */
	readonly #options: Options;

	/** What follows the element: end tags, and iterators and children in progress */
	#stack: Stack | undefined;

	/**
	 * Lists on the stack. With any, all else on it is end tags: whatever has to
	 * be waited for splits them first, so their other children start too.
	 */
	#lists = 0;

	/** Text of the next step written before it was split from its parent */
	#text = "";

	/** The wait the last step returned, or reached after its text */
	#wait: Promise<unknown> | undefined;

	/** The wait was reached after text, and is the next step */
	#held = false;

	/**
	 * @param options Options
	 * @param element Element to render, given to `next` when it is left out
	 */
	constructor(options: Options, element?: unknown) {
		this.#options = options;
		this.#element = element;
	}

	/** `true` when nothing remains to step after the output just returned */
	get finished() {
		return !this.#next && !this.#held && !this.#stack?.length;
	}

	/** @returns The wait reached after the text just returned, if it was */
	release() {
		if (!this.#held) return;
		this.#held = false;
		return this.#wait;
	}

	/** @param element Element to render next, also once this one is done */
	next(element: unknown) {
		this.#element = element;
		this.#next = 1;
		this.done = false;
	}

	// the callbacks of a wait are made in methods of their own: in `step`, the
	// variables they use would be allocated each time around its loop, for the
	// elements that do not wait too

	/**
	 * @param element Promise of an element
	 * @returns The wait for it, which renders its value next
	 */
	#resolve(element: Promise<unknown>) {
		return element.then((value) => {
			this.#element = value;
			this.#next = 2;
		});
	}

	/**
	 * @param stack The stack, which the iterator is put back on
	 * @param top Async iterator to read
	 * @returns The wait for its next element, which is rendered next
	 */
	#read(stack: Stack, top: Sequence) {
		return Promise.resolve(top.iterator.next()).then((result) => {
			if (!result.done) {
				stack.push(top);
				this.next(result.value);
			}
		});
	}

	/**
	 * @param wait What to wait for
	 * @param output Output to return first, if there is any
	 * @returns The step
	 */
	#hold(wait: Promise<unknown>, output: Output | undefined): Step {
		this.#wait = wait;
		if (!output) return wait;

		this.#held = true;
		// handled when it is awaited, after the text is read
		wait.catch(() => {});
		return output;
	}

	/**
	 * What only ends elements is written with the text before it, so a page is
	 * not sent with its last tags, such as `</html>`, in a piece of their own.
	 *
	 * @returns The end tags that are next
	 */
	#end() {
		const stack = this.#stack;
		let text = "";

		while (!this.#next && stack?.length) {
			const top = stack[stack.length - 1]!;
			if (top instanceof Tags) text += top.closed;
			else if (!(top instanceof Parallel && top.done)) break;
			stack.pop();
		}

		return text;
	}

	/**
	 * Renders the lists in progress as `Parallel` instead, from the innermost:
	 * the current child of each goes on in a render of its own, and the rest
	 * start.
	 *
	 * @param text What the step has written
	 * @returns What it has written before the lists' current children
	 */
	#split(text: string) {
		const stack = this.#stack!;

		for (let i = stack.length - 1; this.#lists; i--) {
			const list = stack[i]!;
			if (!(list instanceof List)) continue;

			const child = new Renderer(this.#options);
			child.#stack = stack.splice(i + 1);
			child.#element = this.#element;
			child.#next = this.#next;
			child.#text = text.slice(list.start);
			text = text.slice(0, list.start);
			this.#element = undefined;
			this.#next = 0;
			this.#lists--;

			stack[i] = new Parallel(
				list.children.slice(list.next) as JSX.Element[],
				this.#options,
				child,
			);
		}

		return text;
	}

	/**
	 * @returns The next output, a promise to wait for before the next step, or
	 * `undefined` once the element is rendered
	 */
	step(): Step {
		if (this.#held) return this.release();

		try {
			return this.#step();
		} catch (error) {
			if (!this.#lists) throw error;

			// the other children start when one fails, so a promise among them is
			// not left to reject unhandled
			this.next(() => {
				throw error;
			});
			this.#split("");
			return this.#step();
		}
	}

	/** @returns The next step, when none is held */
	#step(): Step {
		this.#wait = undefined;

		const { raw, context, text: writes, groups } = this.#options;

		/** What this step has written, always empty when steps are chunks */
		let text = this.#text;
		this.#text = "";

		/** Chunks of this step, when it is a group */
		let chunks: Chunk[] | undefined;

		for (;;) {
			if (text.length >= Renderer.limit) {
				if (!this.#lists) return text + this.#end();

				// every child of a list starts before its text is read
				if (text.length >= Parallel.piece) {
					text = this.#split(text);
					continue;
				}
			}
			if (chunks && chunks.length >= Renderer.most) return new Group(chunks);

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
					if (typeof element === "object" && element instanceof Promise) {
						if (this.#lists) {
							this.next(element);
							text = this.#split(text);
							continue;
						}

						return this.#hold(
							this.#resolve(element),
							chunks ? new Group(chunks) : text,
						);
					}
				}

				// resolve based on type

				if (element == null || typeof element === "boolean" || element === "") {
					// should not render
					continue;
				}

				if (typeof element === "object") {
					// an element is written as markup whatever the options, so one
					// in content that is not markup is iterated as it always was
					if (element instanceof Element && !raw && element.take()) {
						const { tag, props } = element;

						if (typeof tag === "function") {
							// component or fragment
							// a render that is not given a context has none to give
							this.next(tag(props, context!));
							continue;
						}

						// intrinsic element

						const tags = Tags.get(tag);
						const { children } = props;
						// if children and a void element, render it like normal
						// to account for cases like XML <link>content</link>
						// assumes the user knows what they are doing
						const closed = children == null && tags.void;
						// text alone is the most common child
						const leaf =
							typeof children === "string" || typeof children === "number";

						if (!closed && !leaf) {
							(this.#stack ??= []).push(tags);
							this.next(children);
						}

						if (!writes) {
							// its markup is only built if it is written
							const chunk = leaf
								? new Leaf(tag, props, children)
								: new Tag(tag, props, closed);
							if (!groups) return chunk;
							(chunks ??= []).push(chunk);
							continue;
						}

						text += Tag.start(tags, props);
						if (leaf)
							text +=
								(typeof children === "string"
									? Markup.escape(children)
									: children) + tags.closed;
						continue;
					}

					if (element instanceof Chunk) {
						// already escaped or raw
						if (groups) (chunks ??= []).push(element);
						else if (!writes) return element;
						else text += element.toString();
						continue;
					}

					if (Markup.source in element) {
						// a render as a child: its element, which its strings would
						// be escaped as text
						this.next(element[Markup.source]);
						continue;
					}

					if (Symbol.asyncIterator in element) {
						// any async iterable - lazily resolve
						(this.#stack ??= []).push({
							iterator:
								element instanceof Element
									? // in content that is not markup, or already taken
										element.chunks(context)
									: (element as AsyncIterable<JSX.Element>)[
											Symbol.asyncIterator
										](),
							async: true,
						});
						if (this.#lists) text = this.#split(text);
						continue;
					}

					if (Symbol.iterator in element) {
						if ("next" in element) {
							// sync generator - lazily resolve, avoids loading all in memory
							(this.#stack ??= []).push({
								iterator: (element as Iterable<JSX.Element>)[Symbol.iterator](),
								async: false,
							});
							if (this.#lists) text = this.#split(text);
							continue;
						}

						if (
							writes &&
							this.#lists < Parallel.most &&
							Array.isArray(element)
						) {
							this.#lists++;
							(this.#stack ??= []).push(new List(element));
							continue;
						}

						// other iterable - array, set, etc.
						const children = new Parallel(
							element as Iterable<JSX.Element>,
							this.#options,
						);
						if (children.text === undefined) {
							(this.#stack ??= []).push(children);
							if (this.#lists) text = this.#split(text);
						} else text += children.text;
						continue;
					}
				}

				// primitive or other object
				if (groups) (chunks ??= []).push(new Chunk(element, raw));
				else if (!writes) return new Chunk(element, raw);
				else text += raw ? String(element) : Markup.escape(String(element));
				continue;
			}

			const stack = this.#stack;

			// checked before it is read: an index of -1 is not one of an array's
			// elements, so V8 looks it up by name, which was a tenth of a render
			if (!stack?.length) return chunks ? new Group(chunks) : text || undefined;

			const top = stack[stack.length - 1]!;

			if (top instanceof Tags) {
				stack.pop();
				if (groups) (chunks ??= []).push(top.close);
				else if (!writes) return top.close;
				else text += top.closed;
			} else if (top instanceof List) {
				const { children } = top;
				let child: unknown;

				// text is written here, without a turn of the loop for each
				while (top.next < children.length) {
					child = children[top.next++];
					if (typeof child === "string")
						text += raw ? child : Markup.escape(child);
					else if (typeof child === "number") text += child;
					else if (child != null && typeof child !== "boolean") break;
					child = undefined;
				}

				if (child === undefined) {
					stack.pop();
					this.#lists--;
				} else {
					top.start = text.length;
					this.#element = child;
					this.#next = 1;
				}
			} else if (top instanceof Parallel) {
				// stays on the stack to be closed if it throws
				const result = top.step();

				if (!result) stack.pop();
				else if (typeof result === "string") text += result;
				else if (result instanceof Chunk) {
					if (!groups) return result;
					// a group is made by a step and read once, so its chunks are
					// added to in place of a copy at each level
					if (!(result instanceof Group)) (chunks ??= []).push(result);
					else if (chunks)
						for (const chunk of result.chunks) chunks.push(chunk);
					else chunks = result.chunks;
				} else return this.#hold(result, chunks ? new Group(chunks) : text);
			} else {
				// a generator is read no faster than what it yields is
				if (text) return text;
				if (chunks) return new Group(chunks);

				// an iterator is off the stack while it is read, so one that
				// throws is not closed as well
				stack.pop();

				if (top.async) return (this.#wait = this.#read(stack, top));

				const result = (top.iterator as Iterator<JSX.Element>).next();

				if (!result.done) {
					stack.push(top);
					this.next(result.value);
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
			// on to its output, so a promise it reaches is not left to reject
			// unhandled
			if (this.#wait) {
				await this.#wait;
				this.#held = false;

				for (let result: Step; (result = this.step()) instanceof Promise;)
					await result;
			}
		} catch {}

		for (let top; (top = this.#stack?.pop());) {
			try {
				if (top instanceof Parallel) await top.close();
				else if (!(top instanceof Tags || top instanceof List))
					await top.iterator.return?.();
			} catch {}
		}
	}
}

/**
 * Children of an array, or another iterable that is not a generator: rendered
 * at the same time, and yielded in order.
 */
class Parallel {
	/**
	 * Length of text a long list is split at, so it is encoded and let go a
	 * piece at a time instead of held twice, as its text and as its bytes
	 */
	static readonly piece = 65536;

	/**
	 * Most lists within lists stepped in one call. Each is a few calls deep, so
	 * a component that nests itself without end, such as replies to replies,
	 * would otherwise overflow the stack.
	 */
	static readonly most = 100;

	/** How many lists, of any render, the current call is within */
	static #depth = 0;

	/**
	 * All of the children, when they rendered without waiting to text short
	 * enough for one piece, which most do. There is nothing to step then.
	 */
	readonly text: string | undefined;

	/** Render of each child, or its output when it finished synchronously */
	#children: (Renderer | Output | undefined)[] | undefined;

	/**
	 * Children after the current one that can step: not waiting, and not done.
	 * Only these are looked at as the others wait, so a list of many children
	 * that each wait costs no more for each one that resolves.
	 */
	#idle: Renderer[] | undefined;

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
	 * @param options Options of the render
	 * @param first Child before them, already in progress
	 */
	constructor(
		elements: Iterable<JSX.Element>,
		options: Options,
		first?: Renderer,
	) {
		const { raw, text: writes } = options;
		const spares = (options.spares ??= []);

		/** Text of the children since the last one still rendering */
		let text = "";

		/** Render that is done, so the next child can use it */
		let spare: Renderer | undefined;

		if (first) {
			const output = this.#advance(first);
			if (output) Parallel.#queue(first, output);
			// kept even if it is done, so there is always something to step
			this.#push(first);
		}

		// each child starts before any is waited for
		for (const element of elements) {
			if (element == null || typeof element === "boolean" || element === "")
				continue;

			if (
				typeof element === "string" ||
				typeof element === "number" ||
				typeof element === "bigint"
			) {
				if (!writes) this.#push(new Chunk(element, raw));
				else {
					text +=
						raw || typeof element !== "string"
							? element
							: Markup.escape(element);
					if (text.length >= Parallel.piece) {
						this.#push(Parallel.#flat(text));
						text = "";
					}
				}
				continue;
			}

			const child = spare ?? spares.pop() ?? new Renderer(options);
			child.next(element);
			spare = undefined;
			const output = this.#advance(child);

			if (child.done) {
				if (typeof output === "string") {
					text += output;
					if (text.length >= Parallel.piece) {
						this.#push(Parallel.#flat(text));
						text = "";
					}
				} else if (output) this.#push(output);
				else if (!writes) {
					// keeps its place, so chunks are stepped in the same rounds
					this.#push(child);
					continue;
				}
				spare = child;
			} else {
				if (text) {
					this.#push(Parallel.#flat(text));
					text = "";
				}
				if (output) Parallel.#queue(child, output);
				if (this.#push(child) > 1 && !child.waiting)
					(this.#idle ??= []).push(child);
			}
		}

		if (spare) spares.push(spare);

		if (!this.#children && !this.#failed) this.text = text;
		else if (text) this.#push(Parallel.#flat(text));
	}

	/**
	 * Text that was added to is held as each string added, several times its
	 * size, until its characters are read.
	 *
	 * @param text Text that waits to be written
	 * @returns The text, held as one string
	 */
	static #flat(text: string) {
		// compared, since a read that is not used can be optimized away
		return text.charCodeAt(0) === 0 ? text.slice() : text;
	}

	/**
	 * @param child Child, or its output
	 * @returns How many there are
	 */
	#push(child: Renderer | Output) {
		return (this.#children ??= []).push(child);
	}

	/** `true` when all of the children have been read */
	get done() {
		const children = this.#children!;
		const child = children[this.#current];

		return (
			!this.#failed &&
			(!child ||
				(child instanceof Renderer &&
					child.done &&
					!child.queue &&
					this.#current === children.length - 1))
		);
	}

	/** @returns The next step of the children, in their order */
	step(): Step {
		for (;;) {
			if (this.#failed) throw this.#error;

			const children = this.#children!;
			const child = children[this.#current];

			if (!child) return;

			if (!(child instanceof Renderer)) {
				children[this.#current++] = undefined;
				this.#rest();
				return child;
			}

			const { queue } = child;

			if (queue) {
				child.queue = undefined;

				// the others go on as the current one is read, so whatever they
				// wait for has started before they are next
				this.#rest();

				if (queue.length === 1) return queue[0];
				// chunks are queued, never changed, the same chunk may be rendered again
				if (typeof queue[0] === "string") return queue.join("");
				return new Group(
					queue[0] instanceof Group
						? // one group, so they are not a level deeper at each list
							(queue as Chunk[]).flatMap((chunk) =>
								chunk instanceof Group ? chunk.chunks : chunk,
							)
						: (queue as Chunk[]),
				);
			}

			if (child.done) children[this.#current++] = undefined;
			else if (child.waiting) return this.#wait(child);
			else {
				const output = this.#advance(child);

				if (output) {
					this.#rest();
					return output;
				}
			}
		}
	}

	/** Ends the children in progress. */
	close() {
		this.#closed = true;
		this.#wake();

		const closing: Promise<void>[] = [];
		const deep = Parallel.#depth >= Parallel.most;
		Parallel.#depth++;
		for (const child of this.#children ?? [])
			if (child instanceof Renderer)
				closing.push(
					deep ? Promise.resolve().then(() => child.close()) : child.close(),
				);
		Parallel.#depth--;

		return Promise.allSettled(closing);
	}

	/**
	 * Steps a child once, and starts the wait it reached after its text.
	 *
	 * @param child Child that is not waiting
	 * @returns The output, if it rendered any
	 */
	#advance(child: Renderer): Output | undefined {
		if (Parallel.#depth >= Parallel.most) {
			// goes on in a call of its own, once this one has returned
			this.#resume(child, Promise.resolve());
			return;
		}

		let wait: Promise<unknown> | undefined;
		let output: Output | undefined;

		Parallel.#depth++;
		try {
			const result = child.step();

			if (typeof result === "string" || result instanceof Chunk) {
				output = result;
				if (child.finished) child.done = true;
				wait = child.release();
				if (!wait) return output;
			} else wait = result;
		} catch (error) {
			this.#fail(error);
			return;
		} finally {
			Parallel.#depth--;
		}

		if (wait) this.#resume(child, wait);
		else child.done = true;

		return output;
	}

	/**
	 * Steps a child again once what it waits for is ready. Its own method, so
	 * children that do not wait allocate nothing for its callbacks.
	 *
	 * @param child Child
	 * @param wait What it waits for
	 */
	#resume(child: Renderer, wait: Promise<unknown>) {
		child.waiting = true;
		wait.then(
			() => {
				child.waiting = false;

				// a step goes on to its output without being asked again, so
				// whatever the child waits for next starts as soon as it can
				if (!this.#failed && !this.#closed) {
					const output = this.#advance(child);

					if (output) Parallel.#queue(child, output);
					if (
						!child.done &&
						!child.waiting &&
						child !== this.#children![this.#current]
					)
						(this.#idle ??= []).push(child);
				}

				this.#wake();
			},
			(error: unknown) => this.#fail(error),
		);
	}

	/**
	 * @param child Child
	 * @param output What it rendered before it is the current one
	 */
	static #queue(child: Renderer, output: Output) {
		if (typeof output === "string") output = Parallel.#flat(output);

		// most have one before they are read, so there is no room made for more
		if (child.queue) child.queue.push(output);
		else child.queue = [output];
	}

	/**
	 * Steps each child after the current one that can step. Their output is
	 * queued until they are the current one.
	 *
	 * @returns `true` if a child stepped
	 */
	#rest() {
		const idle = this.#idle;

		if (!idle?.length || this.#failed || this.#closed) return false;

		const current = this.#children![this.#current];
		let stepped = false;
		let kept = 0;

		for (let i = 0; i < idle.length; i++) {
			const child = idle[i]!;

			// the current child is stepped as it is read
			if (child !== current) {
				const output = this.#advance(child);

				if (output) Parallel.#queue(child, output);
				// one that waits is added again once it can step
				if (!child.done && !child.waiting) idle[kept++] = child;
				stepped = true;
			}
		}

		idle.length = kept;

		return stepped;
	}

	/**
	 * Waits for the current child, until it has output or can step: one may
	 * render text and then wait again, and its text does not wait with it. The
	 * others go on meanwhile, a round of steps at a time, so the current one is
	 * next as soon as it can be.
	 *
	 * @param child Current child, which is waiting
	 */
	async #wait(child: Renderer) {
		while (child.waiting && !child.queue && !this.#failed && !this.#closed) {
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
