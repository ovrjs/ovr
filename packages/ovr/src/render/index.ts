import type { Context as View } from "../context/read.js";
import type { JSX } from "../jsx/index.js";
import {
	Blocks,
	type Options as MarkdownOptions,
	Writer,
} from "../markdown/index.js";
import {
	Chunk as ChunkClass,
	Markup,
	Renderer,
	Source,
	type Step,
} from "../markup/index.js";
import { Codec, Size } from "../util/index.js";

export namespace Render {
	/** A piece of a render, an interface so declaration files name it */
	export interface Chunk extends ChunkClass {}

	export namespace Options {
		/** Options of a render of markup */
		export type Markup = {
			/** Set to `true` to disable escaping, for content that is not markup */
			raw?: boolean;

			/**
			 * Context of the request the element is rendered for, which each
			 * component is given as its second argument
			 */
			context?: View<any> | undefined;
		};

		/** Options of a render of Markdown */
		export type Markdown = MarkdownOptions;
	}

	/** Text to escape, by where it goes: one of them */
	export type Escape =
		| {
				/** Text for an element's content */
				readonly markup: string;
				readonly attr?: never;
				readonly markdown?: never;
		  }
		| {
				/** Text for an attribute's value */
				readonly attr: string;
				readonly markup?: never;
				readonly markdown?: never;
		  }
		| {
				/** Text for Markdown */
				readonly markdown: string;
				readonly markup?: never;
				readonly attr?: never;
		  };

	/**
	 * What is written as it is, for people, agents, or both. With only
	 * `markup`, agents get the markup too, which Markdown can contain.
	 */
	export type Raw =
		| {
				/** Safe markup the page shows */
				readonly markup: unknown;
				/** What agents reading the page as Markdown get in its place, empty for nothing */
				readonly markdown?: unknown;
		  }
		| {
				/** Safe markup the page shows, nothing when left out */
				readonly markup?: unknown;
				/** What agents reading the page as Markdown get */
				readonly markdown: unknown;
		  };
}

/**
 * A render of an element, to markup such as HTML for browsers or to Markdown
 * for agents: an `AsyncIterable` of strings, a stream, or a string. Its
 * static methods write what is already rendered as it is.
 *
 * ```tsx
 * const html = await new Render({ markup: <Page /> }).string();
 * const markdown = await new Render({ markdown: <Page /> }).string();
 *
 * for await (const chunk of new Render({ markup: <Page /> })) {
 * 	// each string as the element resolves
 * }
 * ```
 */
export class Render {
	/** Element to render */
	readonly #element: JSX.Element;

	/** Rendered to Markdown, otherwise to markup */
	readonly #markdown: boolean;

	/** Options of either */
	readonly #options:
		(Render.Options.Markup & Render.Options.Markdown) | undefined;

	/**
	 * @param element The element, by what to render it to: `markup`, such as
	 * HTML, SVG, or XML
	 * @param options Markup options
	 */
	constructor(
		element: { readonly markup: JSX.Element },
		options?: Render.Options.Markup,
	);
	/**
	 * @param element The element, by what to render it to: `markdown`, as
	 * agents that ask for it read a page. Each top level block is written as
	 * soon as it closes, and when the page has a `<main>` element, only its
	 * contents are kept
	 * @param options Markdown options
	 */
	constructor(
		element: { readonly markdown: JSX.Element },
		options?: Render.Options.Markdown,
	);
	constructor(
		element:
			{ readonly markup: JSX.Element } | { readonly markdown: JSX.Element },
		options?: Render.Options.Markup & Render.Options.Markdown,
	) {
		this.#markdown = "markdown" in element;
		this.#element = "markdown" in element ? element.markdown : element.markup;
		this.#options = options;
	}

	/** @returns The element, rendered in place where a render is a child */
	get [Markup.source]() {
		return this.#element;
	}

	/**
	 * @param text Each step of markup is as much text as is ready, instead of a
	 * chunk
	 * @returns What renders the element a step at a time, Markdown a block at a time
	 */
	#steps(text?: boolean) {
		return this.#markdown
			? new Blocks(this.#element, this.#options)
			: new Renderer(
					{
						raw: this.#options?.raw,
						context: this.#options?.context,
						text: text === true,
					},
					this.#element,
				);
	}

	/** @yields Strings of the render, as the element resolves */
	async *[Symbol.asyncIterator](): AsyncGenerator<string, void, unknown> {
		const steps = this.#steps();

		try {
			for (let result: Step; (result = steps.step());) {
				if (typeof result === "string") yield result;
				else if (result instanceof ChunkClass) yield result.toString();
				else await result;
			}
		} finally {
			await steps.close();
		}
	}

	/**
	 * The render piped into a `ReadableStream`. Iterate it when possible, to
	 * avoid the overhead of the stream.
	 *
	 * @returns `ReadableStream` of the render
	 */
	stream() {
		const render = this.#steps(true);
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

		/** First half of a character, sent once the text with the rest renders */
		let half = "";

		/** Cancelled, so a pull that was waiting does not render more */
		let cancelled = false;

		return new ReadableStream<Uint8Array>(
			{
				// enables zero-copy transfer from underlying source when queue is empty
				// https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_byte_streams#overview
				type: "bytes",
				// `pull` ensures backpressure and cancelled requests stop the render
				async pull(c) {
					let text = half;
					let result: Step;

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
								if (
									text.length >= highWaterMark &&
									// nothing is left but to close
									!(render instanceof Renderer && render.finished)
								)
									break;
							} else if (Render.#whole(text)) {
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

					const end = result ? Render.#whole(text) : text.length;
					half = text.slice(end);

					if (end) {
						c.enqueue(
							// need to encode for Node (ex: during prerendering) or it will error
							// doesn't seem to be needed for browsers
							// faster than piping through a `TextEncoderStream`
							Codec.encode(half ? text.slice(0, end) : text),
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
	}

	/**
	 * A character outside the first 65,536, such as an emoji, is two in a
	 * string, and one encoded without the other is lost.
	 *
	 * @param text Rendered text
	 * @returns Its length, without a character at its end that is only half there
	 */
	static #whole(text: string) {
		const { length } = text;
		return (text.charCodeAt(length - 1) & 0xfc00) === 0xd800
			? length - 1
			: length;
	}

	/**
	 * The whole render as one string, which buffers it and gives up the
	 * benefits of streaming.
	 *
	 * @returns The render, concatenated
	 */
	async string() {
		const steps = this.#steps(true);
		let text = "";

		try {
			for (let result: Step; (result = steps.step());) {
				if (typeof result === "string") text += result;
				else await result;
			}
		} finally {
			await steps.close();
		}

		return text;
	}

	/**
	 * Writes markup, Markdown, or both as they are, dangerously bypassing
	 * escaping, so both must be safe.
	 *
	 * ```tsx
	 * Render.raw({ markup: icon }); // the page and agents get the markup
	 * Render.raw({ markup: render(steps), markdown: steps }); // each its own
	 * Render.raw({ markdown: " · " }); // only agents
	 * Render.raw({ markup: button, markdown: "" }); // only the page
	 * ```
	 *
	 * @param raw Safe markup for the page, and what agents get in its place
	 * @returns New _safe_ chunk
	 */
	static raw(raw: Render.Raw): Render.Chunk {
		return raw.markdown === undefined
			? new ChunkClass(raw.markup, true)
			: new Source(raw.markdown, raw.markup);
	}

	/**
	 * Escapes text, as a render does, to put in markup or Markdown you write
	 * yourself, such as what `Render.raw` is given.
	 *
	 * ```ts
	 * Render.escape({ markup: "a < b" }); // "a &lt; b"
	 * Render.escape({ attr: 'say "hi"' }); // "say &quot;hi&quot;"
	 * Render.escape({ markdown: "2 * 3" }); // "2 \\* 3"
	 * ```
	 *
	 * @param text Text to escape, by where it goes: `markup` for an element's
	 * content, `attr` for an attribute's value, or `markdown`
	 * @returns Escaped text
	 */
	static escape(text: Render.Escape) {
		return text.markdown !== undefined
			? Writer.escape(text.markdown)
			: text.attr !== undefined
				? Markup.escape(text.attr, true)
				: Markup.escape(text.markup);
	}
}
