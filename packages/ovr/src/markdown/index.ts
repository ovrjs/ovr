import type { Context as View } from "../context/read.js";
import type { JSX } from "../jsx/index.js";
import {
	type Chunk,
	Group,
	Leaf,
	Renderer,
	Source,
	Tag,
} from "../markup/index.js";

/** Parsed element */
type Node = {
	/** Tag name, `""` for an implicit paragraph, `"!"` for raw HTML */
	tag: string;

	/** Attributes */
	attrs: Record<string, string>;

	/** Child elements and decoded text */
	children: (Node | string)[];

	/** A table's row, written once it ended */
	row?: Row;
};

/** Written row of a table */
type Row = {
	/** Markdown of its cells */
	readonly line: string;

	/** How many cells it has */
	readonly cells: number;
};

/** Field described in a form */
type Field = {
	/** Label text */
	label: string;

	/** Field name */
	name: string;

	/** Input type, `select`, or `textarea` */
	type: string;

	/** Current value(s) */
	value: string[];

	/** Choices for selects, radios, and checkbox groups */
	options: string[];

	/** Notes such as errors that follow the field */
	notes: string[];

	/** Requirements from attributes */
	rules: string[];

	/** A single checkbox without a `value`, a boolean, not a group of one */
	lone?: boolean;
};

/** Markdown conversion options */
export type Options = {
	/**
	 * Resolves relative links and form actions, usually the request URL,
	 * which it is when `context` is given
	 */
	readonly base?: string | URL | undefined;

	/**
	 * Context of the request the element is rendered for, which each
	 * component is given as its second argument
	 */
	readonly context?: View<any> | undefined;

	/**
	 * Finds the tool that submits a form, if there is one, set by
	 * an MCP endpoint. A form is then written as the call to its tool, with
	 * the arguments its address holds, its values, and its messages. A form
	 * without a tool is left out: the agent has no way to submit it.
	 *
	 * @param method Form method
	 * @param action Resolved form action
	 * @returns The tool's name, the arguments from the address's parameters,
	 * the fields whose choices are given as the form renders, which its
	 * input schema can't list, and the fields it takes as an array, which
	 * the form shows as rows or lines
	 */
	readonly [Writer.tools]?:
		| ((
				method: string,
				action: URL,
		  ) =>
				| {
						name: string;
						args: Record<string, string>;
						choices: ReadonlySet<string>;
						lists: ReadonlySet<string>;
				  }
				| undefined)
		| undefined;
};

/** Writes text as Markdown that reads as the same text */
class Syntax {
	/**
	 * Marks where a line of Markdown source starts in a paragraph, which is
	 * written as it is: a character that text does not hold, as no HTML
	 * parser keeps it
	 */
	static readonly source = "\u0000";

	/**
	 * @param line A line of text
	 * @returns The line with what would start a block escaped, such as a
	 * heading, a quote, or a list
	 */
	static lead(line: string) {
		// most lines start with a letter, which starts no block
		if (!/^[\s>=#+\-\d|:]/.test(line)) return line;

		return (
			line
				// a quote needs no space after it, a heading takes up to six `#`, a
				// line of `=` makes a heading of the one above, and one of dashes
				// and pipes makes a table of it
				.replace(
					/^(\s*)(>|=+\s*$|[|:][|:\s]*-[-|:\s]*$|-[-|:\s]*$|(?:#{1,6}|[+-]|-{2,})(?=\s|$))/,
					"$1\\$2",
				)
				// the escape goes before the delimiter, one before a digit is text
				.replace(/^(\s*\d+)([.)])(?=\s|$)/, "$1\\$2")
		);
	}

	/**
	 * @param text Text
	 * @returns The text with each run of whitespace a single space
	 */
	static collapse(text: string) {
		// most text has single spaces alone, which a test finds faster than a replace
		return /\s\s|[^\S ]/.test(text) ? text.replace(/\s+/g, " ") : text;
	}

	/**
	 * @param text Text to put in inline code
	 * @returns Code span
	 */
	static code(text: string) {
		// one line, so a value cannot start a line of its own, such as a form
		// Each run of whitespace is matched once: a pattern for one around a line
		// break would search a long run of spaces again from each of them
		if (/[\r\n]/.test(text))
			text = text.replace(/\s+/g, (run) => (/[\r\n]/.test(run) ? " " : run));
		// without text it is only backticks, which a later span's would close
		text ||= " ";
		const ticks = "`".repeat(Syntax.ticks(text) + 1);
		const pad = /^`|`$|^ .* $/.test(text) ? " " : "";
		return `${ticks}${pad}${text}${pad}${ticks}`;
	}

	/**
	 * @param values Values
	 * @returns Each as code, separated by commas
	 */
	static codes(values: string[]) {
		return values.map((value) => Syntax.code(value)).join(", ");
	}

	/**
	 * @param text Text
	 * @returns Length of its longest run of backticks
	 */
	static ticks(text: string) {
		// a loop, a spread of many runs would overflow the stack
		let longest = 0;
		for (const [run] of text.matchAll(/`+/g))
			longest = Math.max(longest, run.length);
		return longest;
	}

	/**
	 * @param text Inline Markdown
	 * @param marker Emphasis marker
	 * @returns Text wrapped in the marker, with outer whitespace kept outside
	 */
	static wrap(text: string, marker: string) {
		const inner = text.trim();
		if (!inner) return text;

		const start = text.length - text.trimStart().length;
		return `${text.slice(0, start)}${marker}${inner}${marker}${text.slice(start + inner.length)}`;
	}

	/**
	 * @param text Plain text
	 * @returns Text with Markdown syntax characters escaped
	 */
	static escape(text: string) {
		// most text has none of these characters, and one test costs less than
		// the replaces below, which each read all of it
		if (!/[\\`*[\]<~&_\0]/.test(text)) return text;

		text = text
			// as an HTML parser does, so text never reads as source
			.replaceAll(Syntax.source, "\uFFFD")
			.replace(/[\\`*[\]<]/g, "\\$&");

		// a run of `~`, which strikes text through or opens a fence, and not
		// one alone, as in `~/projects`; and a character reference
		if (/[~&]/.test(text))
			text = text.replace(/~(?=~)|(?<=~)~|&(?=#?\w+;)/g, "\\$&");

		// looks at the characters around each, which costs the most
		if (text.includes("_"))
			text = text.replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, (m) =>
				m.replace("_", "\\_"),
			);

		return text;
	}
}

/** Links and form actions of a page, resolved against its address */
class Links {
	/** What relative links and form actions resolve against */
	readonly #base: string | URL | undefined;

	/** What a path is written after: the base's scheme and host */
	#origin: string | undefined;

	/** Schemes links and images may use */
	static readonly #schemes = new Set(["http:", "https:", "mailto:", "tel:"]);

	/**
	 * A path or address that parsing would leave as it is written, as most
	 * are: plain characters, no `.` or `..` segment, and a lowercase host name
	 * that is not a number.
	 */
	static readonly #plainUrl =
		/^(?:https?:\/\/[a-z][a-z\d]*(?:[.-][a-z][a-z\d]*)*(?=\/)|(?!\/\/))\/(?:[\w/-]|\.(?=\w))*(?:\?[\w=&./-]+)?(?:#[\w-]+)?$/;

	/** Resolves a relative URL without a base, which is written relative again */
	static readonly #relative = "https://relative.invalid/";

	/** Origin of {@link Links.#relative} */
	static readonly #relativeOrigin = "https://relative.invalid";

	/** @param base What relative links and form actions resolve against */
	constructor(base: string | URL | undefined) {
		this.#base = base;
	}

	/**
	 * @param href Possibly relative URL
	 * @returns Resolved URL, `undefined` if it is invalid or not a safe scheme such as `javascript:`
	 */
	url(href: string) {
		try {
			// parsed first, browsers remove characters such as tabs from the scheme
			const url = new URL(href, this.#base ?? Links.#relative);
			if (Links.#schemes.has(url.protocol)) return url;
		} catch {}
	}

	/**
	 * @param href Possibly relative URL
	 * @returns The URL to write, `undefined` if it is invalid or not a safe scheme
	 */
	link(href: string) {
		if (Links.#plainUrl.test(href)) {
			// with any username and password the base has, and empty for a base
			// that is invalid or has no host, which parsing decides
			if (this.#base !== undefined)
				this.#origin ??= this.url("/")?.href.slice(0, -1) ?? "";

			if (href[0] === "/") {
				if (this.#origin === undefined) return href;
				if (this.#origin.startsWith("http")) return this.#origin + href;
			} else if (this.#origin !== "" && !href.startsWith(Links.#relative))
				return href;
		}

		const url = this.url(href);
		return url && this.href(url);
	}

	/**
	 * @param url Resolved URL
	 * @returns Relative when it was written relative without a base, such as
	 * `/guide`, and whole when it names its own host, such as `https://docs.example/guide`
	 */
	href(url: URL) {
		return this.#base || url.origin !== Links.#relativeOrigin
			? url.href
			: url.pathname + url.search + url.hash;
	}

	/**
	 * @param url URL
	 * @returns The URL as a link destination, characters that could end it are percent-encoded
	 */
	static destination(url: string) {
		return url.replace(
			/[\s()<>]/g,
			(char) =>
				`%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
		);
	}
}

/** Writes Markdown from rendered chunks, one block at a time */
export class Writer {
	/** Allows the MCP endpoint to write a form as a tool call. */
	static readonly tools = Symbol("tools");

	/** Elements and their contents that are not written */
	static readonly #skip = new Set([
		"head",
		"script",
		"style",
		"template",
		"canvas",
		"iframe",
		"object",
		"dialog",
		"math",
	]);

	/** Containers that are not written themselves at the top level */
	static readonly #containers = new Set([
		"html",
		"body",
		"main",
		"div",
		"section",
		"article",
		"header",
		"footer",
		"nav",
		"aside",
		"hgroup",
		"search",
	]);

	/** Lists */
	static readonly #lists = new Set(["ul", "ol", "menu"]);

	/** Block elements, everything else is inline */
	static readonly #blockTags = new Set([
		...Writer.#containers,
		// raw HTML, its own block between blocks
		"!",
		"p",
		"h1",
		"h2",
		"h3",
		"h4",
		"h5",
		"h6",
		...Writer.#lists,
		"li",
		"pre",
		"blockquote",
		"hr",
		"table",
		"thead",
		"tbody",
		"tfoot",
		"tr",
		"td",
		"th",
		"caption",
		"details",
		"summary",
		"dl",
		"dt",
		"dd",
		"figure",
		"figcaption",
		"form",
		"fieldset",
		"legend",
		"address",
		"noscript",
	]);

	/** Attributes of an element without any, never changed */
	static readonly #none: Record<string, string> = Object.freeze({});

	/** Children of an element without any, never changed */
	static readonly #empty: (Node | string)[] = [];

	/** Length of text written at a time once the render ended */
	static readonly #piece = 65536;

	/** Conversion options */
	readonly #options: Options;

	/** Open elements below the top level */
	readonly #stack: Node[] = [];

	/** Inline content at the top level */
	#pending: Node = Writer.#node("");

	/** Depth inside a skipped element */
	#skipping = 0;

	/**
	 * Most elements within each other in a block. Deeper ones are written one
	 * after another at this depth, as browsers do past 512, since writing each
	 * level is a few calls deep and would overflow the stack.
	 */
	static readonly #most = 128;

	/** A form was opened since a top level table's last row */
	#formed = false;

	/** Writing a form's table, where a control in a cell is named */
	#controls = false;

	/** The array fields of the tool whose form's table is being written */
	#arrays: ReadonlySet<string> | undefined;

	/** Reader mode: before, inside, or after `<main>` */
	#main: "before" | "inside" | "after" = "before";

	/** `<main>` elements open, so a nested one does not end the outer one */
	#depth = 0;

	/** Output before `<main>`, written at the end if there is no `<main>` */
	#before: string[] = [];

	/** Blocks of it written at the end */
	#written = 0;

	/** Output ready to be read */
	#output = "";

	/** Blocks written */
	#count = 0;

	/** Links and form actions, resolved */
	readonly #links: Links;

	/** @param options Conversion options */
	constructor(options: Options = {}) {
		this.#options = options;
		this.#links = new Links(options.base ?? options.context?.url);
	}

	/** `<main>` has ended, so nothing after it is written */
	get done() {
		return this.#main === "after";
	}

	/**
	 * @returns The next of the Markdown left once the render ended, a piece at
	 * a time so a long page is not held twice, empty when all of it is written
	 */
	end() {
		this.#finish();

		const before = this.#before;
		while (
			this.#written < before.length &&
			this.#output.length < Writer.#piece
		) {
			const block = before[this.#written]!;
			before[this.#written++] = "";
			this.#write(block, true);
		}

		if (this.#count && this.#written === before.length) {
			this.#output += "\n";
			this.#count = 0;
		}

		return this.read();
	}

	/** @param chunk Rendered chunk, read by its kind instead of parsing its HTML */
	chunk(chunk: Chunk) {
		if (chunk instanceof Group) {
			for (const child of chunk.chunks) this.chunk(child);
		} else if (chunk instanceof Tag) {
			if (!chunk.props) return this.#close(chunk.name);
			if (this.#skipping) {
				// inside a skipped element, only its depth is counted
				if (!(chunk instanceof Leaf) && !chunk.closed) this.#skipping++;
				return;
			}

			let attrs: Record<string, string> | undefined;
			for (const name in chunk.props) {
				const value = chunk.props[name];
				// as `jsx` writes them, `true` is an attribute without a value
				if (name !== "children" && value != null && value !== false)
					(attrs ??= {})[name.toLowerCase()] =
						value === true ? "" : String(value);
			}
			// most elements have none, and a block's elements are all held until
			// it ends, so they share one empty set, which is never changed
			this.#open(chunk.name, attrs ?? Writer.#none);
			if (chunk instanceof Leaf) {
				this.#text(chunk.text);
				this.#close(chunk.name);
			} else if (chunk.closed) this.#close(chunk.name);
		} else if (chunk instanceof Source)
			this.#raw(
				chunk.markdown,
				// its own block when it is written as one, or stands for one. A
				// line for a line, such as a separator only agents read, stays
				// in its sentence
				chunk.markdown.trim().includes("\n") ||
					Writer.#rawBlock.test(chunk.value),
			);
		else if (chunk.raw) this.#raw(chunk.value);
		else this.#text(chunk.value);
	}

	/** @returns Markdown written since it was last read */
	read() {
		const output = this.#output;
		this.#output = "";
		return output;
	}

	/** @param text Added to the open element */
	#text(text: string) {
		if (!text || this.#skipping) return;
		const parent = this.#stack.at(-1) ?? this.#pending;
		if (parent.tag === "svg") return;
		const last = parent.children.length - 1;
		if (typeof parent.children[last] === "string")
			parent.children[last] += text;
		else Writer.#append(parent, text);
	}

	/**
	 * @param parent Element
	 * @param child Its next child
	 */
	static #append(parent: Node, child: Node | string) {
		// most elements of a long page hold one child, and an array made with it
		// has no room for more, which one added to does
		if (parent.children.length) parent.children.push(child);
		else parent.children = [child];
	}

	/**
	 * Raw HTML, such as from `Render.raw`, is valid Markdown, so it is
	 * written as it is, as is the Markdown it is given with.
	 *
	 * @param html HTML, or Markdown source
	 * @param source The text is Markdown source that is its own block
	 */
	#raw(html: string, source?: boolean) {
		if (!html || this.#skipping) return;
		const node = Writer.#node("!", source ? { source: "" } : {}, html);
		const parent = this.#stack.at(-1);
		if (parent?.tag === "svg") return;
		if (parent) Writer.#append(parent, node);
		else if (Writer.#isBlock(node)) {
			// its own block at the top level
			this.#flush();
			this.#write(html);
		} else Writer.#append(this.#pending, node);
	}

	/**
	 * @param tag Name of the element that starts
	 * @param attrs Its attributes
	 */
	#open(tag: string, attrs: Record<string, string>) {
		if (this.#skipping) {
			this.#skipping++;
			return;
		}

		if (
			Writer.#skip.has(tag) ||
			"hidden" in attrs ||
			attrs["aria-hidden"] === "true" ||
			// an image marked as decoration, not one that leaves `alt` out
			(tag === "img" && attrs.alt === "") ||
			// too deep to hold its fields, and a tool without them would mislead
			(tag === "form" && this.#stack.length >= Writer.#most) ||
			// only the title of a drawing is read, and only its text
			(this.#stack.at(-1)?.tag === "svg"
				? tag !== "title"
				: this.#stack.at(-2)?.tag === "svg")
		) {
			this.#skipping = 1;
			return;
		}

		if (tag === "main" && this.#main !== "after") {
			// the page's content, however it is wrapped, such as in a custom
			// element: what came before is dropped, and its contents are read as
			// top level
			if (this.#main === "before") {
				this.#stack.length = 0;
				this.#pending = Writer.#node("");
				this.#before = [];
				this.#main = "inside";
			}
			// a nested one is counted, so it does not end the outer one
			this.#depth++;
			return;
		}

		if (!this.#stack.length) {
			// a container is a block too, but is not written itself
			if (Writer.#blockTags.has(tag)) this.#flush();
			if (Writer.#containers.has(tag)) return;
		}

		if (tag === "form") this.#formed = true;

		const node: Node = { tag, attrs, children: Writer.#empty };
		Writer.#append(this.#parent, node);
		this.#stack.push(node);
	}

	/** Node the next element is added to: the one open, or the deepest allowed */
	get #parent() {
		const { length } = this.#stack;
		return this.#stack[Math.min(length, Writer.#most) - 1] ?? this.#pending;
	}

	/** @param tag Name of the element that ends */
	#close(tag: string) {
		if (this.#skipping) {
			this.#skipping--;
			return;
		}

		if (tag === "main" && this.#main === "inside") {
			if (--this.#depth) return;
			// elements left open end with it, so nothing after it is written
			this.#finish();
			this.#main = "after";
			return;
		}

		// an element ends the last one open, unless raw chunks left one unclosed
		const last = this.#stack.length - 1;
		const index =
			last >= 0 && this.#stack[last]!.tag === tag
				? last
				: this.#stack.findLastIndex((node) => node.tag === tag);

		if (index === -1) {
			if (!this.#stack.length && Writer.#containers.has(tag)) this.#flush();
			return;
		}

		const node = this.#stack[index]!;
		while (this.#stack.length > index) this.#stack.pop();

		if (node.tag === "svg" && !Writer.#drawing(node)) {
			// decoration, such as an icon beside its text
			const { children } = this.#parent;
			// the last, unless it was too deep to hold its own children
			children.splice(children.lastIndexOf(node), 1);
			return;
		}

		if (!index && (Writer.#blockTags.has(node.tag) || Writer.#holds(node))) {
			// a complete top level block
			this.#pending.children.pop();
			this.#flush();
			this.#write(this.#block(node));
			return;
		}

		// held until its block ends, so it is kept small: a table's row as it is
		// written, which is all a long table needs of it
		if (tag === "tr" && this.#rows()) {
			// but not one with a form, which is written with the table
			if (!this.#formed) {
				node.row = this.#row(node);
				node.children = Writer.#empty;
			}
			this.#formed = false;
		}
		// and other children, final now, at their size instead of the room an
		// array grows to as it is added to
		else if (node.children.length > 1) node.children = node.children.slice();
	}

	/** @returns If the element open is a top level table, or its section */
	#rows() {
		const [table, section, inner] = this.#stack;
		return (
			table?.tag === "table" &&
			!inner &&
			(!section || Writer.#sections.has(section.tag))
		);
	}

	/** Elements that group a table's rows */
	static readonly #sections = new Set(["thead", "tbody", "tfoot"]);

	/** Ends the elements left open, and writes what is pending */
	#finish() {
		while (this.#stack.length) this.#close(this.#stack.at(-1)!.tag);
		this.#flush();
	}

	/** Writes inline content at the top level as a paragraph */
	#flush() {
		const pending = this.#pending;
		if (!pending.children.length) return;
		this.#pending = Writer.#node("");
		this.#write(this.#block(pending));
	}

	/**
	 * @param block Markdown block
	 * @param force Write even before `<main>`
	 */
	#write(block: string, force?: boolean) {
		if (!block) return;
		if (this.#main === "after") return;
		if (this.#main === "before" && !force) {
			this.#before.push(block);
			return;
		}
		this.#output += (this.#count++ ? "\n\n" : "") + block;
	}

	/**
	 * @param children Nodes
	 * @param separator Between blocks
	 * @param list Before a list, an item's own list follows it without a gap
	 * @returns Markdown blocks, with inline runs as paragraphs
	 */
	#blocks(children: (Node | string)[], separator = "\n\n", list = separator) {
		let blocks = "";
		let run: (Node | string)[] = [];

		const add = (block: string, between = separator) => {
			if (block) blocks += (blocks && between) + block;
		};

		const paragraph = () => {
			if (!run.length) return;
			add(this.#paragraph(run));
			run = [];
		};

		for (const child of children) {
			if (
				typeof child === "string" ||
				!(Writer.#isBlock(child) || Writer.#holds(child))
			) {
				run.push(child);
			} else {
				paragraph();
				const block = this.#block(child);
				add(
					block,
					// a list, or a tool's call on one line, follows what it belongs to
					Writer.#lists.has(child.tag) ||
						(child.tag === "form" &&
							this.#options[Writer.tools] &&
							!block.includes("\n"))
						? list
						: separator,
				);
			}
		}
		paragraph();

		return blocks;
	}

	/**
	 * @param children Inline nodes
	 * @returns Paragraph with line start characters escaped, except in a
	 * line of Markdown source
	 */
	#paragraph(children: (Node | string)[]) {
		const text = this.#inline(children, true);

		// most are one line, without Markdown source
		if (!/[\r\n\0]/.test(text)) return Syntax.lead(text.trim());

		return text
			.split(/\r\n?|\n/)
			.map((line) => {
				const start = line.trimStart();
				// a source line keeps its end, such as the two spaces of a line break
				return start.startsWith(Syntax.source)
					? start.replaceAll(Syntax.source, "")
					: Syntax.lead(line.replaceAll(Syntax.source, "").trim());
			})
			.join("\n")
			.trim();
	}

	/**
	 * @param text Plain text, of one line or several
	 * @returns The text as Markdown that reads as the same text: its syntax
	 * characters escaped, and what would start a block on each line
	 */
	static escape(text: string) {
		return text
			.split(/\r\n?|\n/)
			.map((line) => Syntax.lead(Syntax.escape(line)))
			.join("\n");
	}

	/**
	 * @param node Block element
	 * @returns Markdown
	 */
	#block(node: Node): string {
		const { tag, children } = node;

		switch (tag) {
			case "":
			case "p":
			case "caption":
			case "legend":
				return this.#paragraph(children);
			case "h1":
			case "h2":
			case "h3":
			case "h4":
			case "h5":
			case "h6": {
				const text = Syntax.collapse(this.#inline(children)).trim();
				return text && `${"#".repeat(Number(tag[1]))} ${text}`;
			}
			case "dt":
			case "summary":
				return Syntax.wrap(this.#paragraph(children), "**");
			case "ul":
			case "ol":
			case "menu":
				return this.#list(node);
			case "pre":
				// a fence needs lines of its own, which there are none of in a link
				return this.#inlined
					? Syntax.code(Writer.#content(node))
					: this.#pre(node);
			case "blockquote": {
				const text = this.#blocks(children);
				return text && text.replace(/^/gm, "> ").replace(/^> $/gm, ">");
			}
			case "hr":
				return "---";
			case "table":
				return this.#table(node);
			case "form":
				return this.#form(node);
			case "!":
				return children[0] as string;
			default:
				return this.#blocks(children);
		}
	}

	/**
	 * @param node List element
	 * @returns Markdown list
	 */
	#list(node: Node) {
		const ordered = node.tag === "ol";
		// a start that is blank or no integer is 1, as a browser reads it
		let n = Number.parseInt(node.attrs.start ?? "", 10);
		if (Number.isNaN(n)) n = 1;
		const items: string[] = [];

		// lines that are not blank, which need no indent
		const indent = (text: string, width: number) =>
			text.replace(/\n(?=[^\n])/g, "\n" + " ".repeat(width)).trimEnd();

		// items inside a wrapper too, such as a custom element
		for (const child of Writer.#find(node, "li", ...Writer.#lists)) {
			if (child.tag === "li") {
				const marker = ordered ? `${n++}. ` : "- ";
				items.push(
					marker +
						indent(this.#blocks(child.children, "\n\n", "\n"), marker.length),
				);
				continue;
			}
			// a list directly in a list belongs to the item before it
			const nested = this.#list(child);
			if (!nested) continue;
			// on the lines after the item, indented as its contents are
			if (items.length)
				items[items.length - 1] += indent(
					`\n${nested}`,
					ordered ? `${n - 1}. `.length : 2,
				);
			else items.push(nested);
		}

		return items.join("\n");
	}

	/**
	 * @param node `<pre>` element
	 * @returns Fenced code block
	 */
	#pre(node: Node) {
		// a backtick or tilde in it would end the fence's opening line
		const language = /(?:^|\s)lang(?:uage)?-([^\s`~]+)/.exec(
			node.children.find(
				(child): child is Node =>
					typeof child !== "string" && child.tag === "code",
			)?.attrs.class ??
				node.attrs.class ??
				"",
		)?.[1];
		// line breaks as an HTML parser reads them, since a lone `\r` starts a line
		// in Markdown too, then without the newline HTML ignores after `<pre>`,
		// and a last one, which the fence's own line break replaces
		const text = Writer.#content(node)
			.replace(/\r\n?/g, "\n")
			.replace(/^\n|\n$/g, "");
		const fence = "`".repeat(Math.max(3, Syntax.ticks(text) + 1));
		return `${fence}${language ?? ""}\n${text}\n${fence}`;
	}

	/**
	 * @param node `<table>` element
	 * @returns GitHub flavored Markdown table
	 */
	#table(node: Node) {
		const rows: Row[] = [];
		let caption = "";
		// a form with fields cannot be written in a row, so it follows the table
		const forms: Node[] = [];

		const take = (parent: Node) => {
			// most cells are text alone, with nothing to take
			if (parent.children.every((child) => typeof child === "string")) return;
			parent.children = parent.children.flatMap<Node | string>((child) => {
				if (typeof child === "string") return [child];
				if (child.tag === "form") {
					const line = this.#form(child, true);
					if (line) return [Writer.#node("!", {}, line)];
					forms.push(child);
					return [];
				}
				take(child);
				return [child];
			});
		};

		for (const child of Writer.#find(node, "caption", "tr"))
			if (child.tag === "caption") caption = this.#paragraph(child.children);
			else {
				if (!child.row) child.children.filter(Writer.#isCell).forEach(take);
				rows.push(child.row ?? this.#row(child));
			}

		let table = "";
		if (rows.length) {
			// a loop, a spread of many rows would overflow the stack
			let width = 0;
			for (const row of rows) width = Math.max(width, row.cells);

			for (const [i, row] of rows.entries()) {
				if (i) table += `\n${row.line}`;
				else {
					// the header sets the columns, shorter rows are filled in by the reader
					table =
						row.line +
						"  |".repeat(Math.max(0, width - Math.max(row.cells, 1)));
					table += `\n${Writer.#line(Array<string>(width).fill("---"))}`;
				}
			}
		}

		return [caption, table, ...forms.map((form) => this.#form(form))]
			.filter(Boolean)
			.join("\n\n");
	}

	/**
	 * @param child Child of a table row
	 * @returns If it is a cell
	 */
	static #isCell(child: Node | string): child is Node {
		return (
			typeof child !== "string" && (child.tag === "td" || child.tag === "th")
		);
	}

	/**
	 * @param tr Table row
	 * @returns The row as it is written
	 */
	#row(tr: Node): Row {
		const cells: string[] = [];
		for (const cell of tr.children)
			if (Writer.#isCell(cell))
				cells.push(
					Syntax.collapse(this.#inline(cell.children))
						.trim()
						.replaceAll("|", "\\|"),
				);

		return { line: Writer.#line(cells), cells: cells.length };
	}

	/**
	 * @param cells Cells of a row
	 * @returns The row's line
	 */
	static #line(cells: string[]) {
		return `| ${cells.join(" | ")} |`;
	}

	/**
	 * Describes a form: where it submits, its fields, and its buttons.
	 *
	 * @param node `<form>` element
	 * @param cell For a table's cell: one line, empty if it does not fit
	 * @returns Markdown
	 */
	#form(node: Node, cell?: boolean) {
		const method = (node.attrs.method ?? "GET").toUpperCase();
		// an unsafe action is described as the page itself
		const action =
			this.#links.url(node.attrs.action ?? "") ?? this.#links.url("")!;
		const tool = this.#options[Writer.tools]?.(method, action);
		// read through an MCP endpoint, only what the agent can call is a form
		if (this.#options[Writer.tools] && !tool) return "";
		const labels = new Map<string, string>();
		const fields: Field[] = [];
		const byName = new Map<string, Field>();
		const submits: string[] = [];
		const notes: string[] = [];
		let legend = "";

		// labels with `for`
		for (const label of Writer.#find(node, "label"))
			if (label.attrs.for) labels.set(label.attrs.for, Writer.#plain(label));

		/** A new field, which a later control with its name may add to */
		const add = (label: string, name: string, type: string) => {
			const entry: Field = {
				label,
				name,
				type,
				value: [],
				options: [],
				notes: [],
				rules: [],
			};
			fields.push(entry);
			byName.set(name, entry);
			return entry;
		};

		/**
		 * @param text What a submit button says
		 * @param attrs Its attributes, where it submits when that is elsewhere,
		 * such as a delete
		 */
		const button = (text: string, attrs: Record<string, string>) => {
			let line = Syntax.escape(text);
			const to = attrs.formaction && this.#links.url(attrs.formaction);
			if (to) {
				const by = (attrs.formmethod ?? method).toUpperCase();
				const other = this.#options[Writer.tools]?.(by, to);
				line += other
					? ` (${Writer.#call(other)})`
					: ` (${Syntax.code(`${by} ${this.#links.href(to)}`)})`;
			}
			submits.push(line);
		};

		const field = (control: Node, label: string | undefined) => {
			const { attrs } = control;
			const name = attrs.name;
			const type =
				control.tag === "input"
					? (attrs.type ?? "text").toLowerCase()
					: control.tag;

			if (type === "submit" || type === "image") {
				button(
					Syntax.collapse(
						(type === "image" && attrs.alt?.trim()) ||
							attrs.value ||
							Writer.#label(control) ||
							"Submit",
					),
					attrs,
				);
				return;
			}
			// a tool's form shows its hidden values, such as an ID, which the
			// tool's arguments need and the page shows nowhere else
			if (type === "hidden" && tool && name && attrs.value !== undefined) {
				add(name, name, type).value.push(attrs.value);
				return;
			}
			if (!name || type === "hidden" || type === "button" || type === "reset")
				return;

			label =
				label ||
				(attrs.id && labels.get(attrs.id)) ||
				attrs["aria-label"] ||
				name;

			if (type === "checkbox" || type === "radio") {
				let group = byName.get(name);
				const value = attrs.value ?? "on";
				if (group?.type === type) group.lone = false;
				else {
					group = add(legend || label, name, type);
					group.lone = type === "checkbox" && attrs.value === undefined;
				}
				// a box without a label of its own, such as one in each row of a
				// table, is its value alone
				group.options.push(
					`${value}${label !== value && label !== name ? ` (${label})` : ""}`,
				);
				if ("checked" in attrs) group.value.push(value);
				Writer.#rules(group, attrs);
				return;
			}

			const entry = add(label, name, type);

			if (control.tag === "select") {
				if ("multiple" in attrs) entry.type = "select multiple";
				for (const option of Writer.#find(control, "option")) {
					const text = Writer.#plain(option);
					const value = option.attrs.value ?? text;
					// the empty choice of a select that may be left empty
					if (!value) continue;
					entry.options.push(
						`${value}${text && text !== value ? ` (${text})` : ""}`,
					);
					if ("selected" in option.attrs) entry.value.push(value);
				}
			} else if (control.tag === "textarea") {
				const value = Writer.#content(control).replace(/^\n/, "");
				if (value) entry.value.push(value);
			} else if (attrs.value) entry.value.push(attrs.value);

			Writer.#rules(entry, attrs);
		};

		// a block among the notes, with a line between it and the others
		const block = (text: string) => {
			if (!text) return;
			if (notes.length && notes.at(-1)) notes.push("");
			notes.push(text, "");
		};

		const visit = (parent: Node, label?: string, quiet?: boolean) => {
			for (const child of parent.children) {
				if (typeof child === "string") {
					// escaped as a paragraph is, so its text cannot write Markdown
					if (!quiet && child.trim()) notes.push(this.#paragraph([child]));
					continue;
				}

				switch (child.tag) {
					case "input":
					case "select":
					case "textarea":
						field(child, label);
						break;
					case "button":
						if ((child.attrs.type ?? "submit") === "submit")
							button(
								Writer.#label(child) || Writer.#plain(child) || "Submit",
								child.attrs,
							);
						break;
					case "label":
						// controls inside use the label
						visit(
							child,
							child.attrs.for
								? labels.get(child.attrs.for)
								: Writer.#plain(child, true),
							true,
						);
						break;
					case "legend":
						legend = Writer.#plain(child);
						break;
					case "table": {
						// its controls are fields, and the table is kept, with each
						// control named in its cell, a row's button included
						const before = submits.length;
						const from = fields.length;
						visit(child, label, true);
						submits.length = before;
						// a table of a list's rows alone is left out: the tool's
						// form lists its items as the array an agent sends
						const within = fields.slice(from);
						if (
							tool &&
							within.length &&
							within.every((f) => Writer.#cell(f.name, tool.lists))
						)
							break;
						this.#controls = true;
						this.#arrays = tool?.lists;
						block(this.#table(child));
						this.#controls = false;
						this.#arrays = undefined;
						break;
					}
					case "pre":
						block(this.#pre(child));
						break;
					case "!":
						// raw HTML, as it is
						if (!quiet) block(child.children[0] as string);
						break;
					case "a":
					case "svg":
					case "p":
					case "span":
					case "small":
					case "output":
					case "noscript":
					case "strong":
					case "em": {
						if (quiet) break;
						// the tool's input schema already describes the field with it
						if (tool && "data-description" in child.attrs) break;
						if (
							child.tag !== "a" &&
							child.children.some(
								(c) =>
									typeof c !== "string" &&
									["input", "select", "textarea", "button"].includes(c.tag),
							)
						) {
							visit(child, label);
							break;
						}
						const text = this.#paragraph(
							child.tag === "a" || child.tag === "svg"
								? [child]
								: child.children,
						);
						if (text) {
							const last = fields.at(-1);
							// messages after a field, such as errors, belong to it
							if (last && child.tag !== "noscript" && !submits.length)
								last.notes.push(text);
							else notes.push(text);
						}
						break;
					}
					default:
						visit(child, label, quiet);
				}
			}
		};
		visit(node);

		// what the form calls: its tool, or the address it submits to
		const call = tool
			? Writer.#call(tool)
			: Syntax.code(`${method} ${this.#links.href(action)}`);
		const submit = submits.join(", ");
		while (notes.at(-1) === "") notes.pop();

		const lines = tool
			? // the tool's input schema describes the fields, so only what the
				// page adds: current values, such as an edit form's, choices
				// known only as it renders, such as a record's own IDs, and messages
				Writer.#gather(fields, tool.lists)
					.map((f) => ({
						// a single checkbox is a boolean argument, unchecked included
						...(f.lone ? { ...f, value: [String(f.value.length > 0)] } : f),
						options: tool.choices.has(f.name) ? f.options : [],
					}))
					.filter((f) => f.value.length || f.options.length || f.notes.length)
					.map((f) => {
						let line = `- ${Syntax.code(f.name)}`;
						if (f.value.length) line += `: ${Syntax.codes(f.value)}`;
						if (f.options.length)
							line += `, options: ${Syntax.codes(f.options)}`;
						return Writer.#notes(f, line);
					})
			: fields.map((f) => {
					let line = `- ${Syntax.lead(Syntax.escape(Syntax.collapse(f.label)))} ${Syntax.code(f.name)} (${[Syntax.escape(Syntax.collapse(f.type)), ...f.rules].join(", ")})`;
					if (f.options.length) line += `, options: ${Syntax.codes(f.options)}`;
					if (f.value.length) line += `, value: ${Syntax.codes(f.value)}`;
					return Writer.#notes(f, line);
				});

		// a call an agent can make as it is written, such as a delete beside
		// each item, on one line, and only that fits in a table's cell
		if ((tool || cell) && !lines.length && !notes.length)
			return `${Syntax.lead(submit || "Submit")}: ${call}`;
		if (cell) return "";

		return [
			...(tool
				? [
						`**Tool:** ${Syntax.code(tool.name)}`,
						"",
						// arguments the address held, unless a field gives the same
						...Object.entries(tool.args)
							.filter(([name]) => !byName.get(name)?.value.length)
							.map((arg) => `- ${Writer.#argument(arg)}`),
						...lines,
					]
				: [
						// how to encode the body, for an agent that submits it itself
						`**Form:** ${call}${
							method !== "GET" && node.attrs.enctype
								? ` as ${Syntax.code(node.attrs.enctype)}`
								: ""
						}`,
						...(lines.length ? ["", ...lines] : []),
					]),
			...(notes.length ? ["", ...notes] : []),
			...(submits.length ? ["", `Submit: ${submit}`] : []),
		].join("\n");
	}

	/**
	 * @param name A control's name
	 * @param lists The fields a tool takes as an array
	 * @returns The list, place, and field of the row the control is in, named
	 * `steps.0` or `ingredients.0.amount`, `undefined` for any other control
	 */
	static #cell(
		name: string,
		lists: ReadonlySet<string>,
	): [list: string, place: number, key: string | undefined] | undefined {
		for (const list of lists) {
			if (!name.startsWith(`${list}.`)) continue;
			const [, place, key] =
				/^(\d+)(?:\.(.+))?$/s.exec(name.slice(list.length + 1)) ?? [];
			if (place !== undefined) return [list, Number(place), key];
		}
	}

	/**
	 * @param select `<select>` element
	 * @returns The value of its selected option, `undefined` without one
	 */
	static #chosen(select: Node) {
		for (const option of Writer.#find(select, "option"))
			if ("selected" in option.attrs)
				return option.attrs.value ?? Writer.#plain(option);
	}

	/**
	 * @param parent Element to look in
	 * @param tags Tags of the elements to find
	 * @yields Each element with one of the tags, in document order, and none
	 * of those inside one it yields
	 */
	static *#find(parent: Node, ...tags: string[]): Generator<Node> {
		for (const child of parent.children)
			if (typeof child !== "string")
				if (tags.includes(child.tag)) yield child;
				else yield* Writer.#find(child, ...tags);
	}

	/**
	 * @param fields A tool's form's fields, one for each control
	 * @param lists The fields the tool takes as an array
	 * @returns The fields as the tool takes them: a list's rows together, and
	 * lines apart, each as the array an agent sends
	 */
	static #gather(fields: Field[], lists: ReadonlySet<string>) {
		if (!lists.size) return fields;

		const gathered: Field[] = [];
		const found = new Map<
			string,
			{ entry: Field; rows: Map<number, { value: unknown; filled: boolean }> }
		>();

		/** A control's value, as its argument's type */
		const typed = (f: Field): unknown => {
			if (f.lone) return f.value.length > 0 || undefined;
			if (f.type === "checkbox" || f.type === "select multiple")
				return f.value.length ? f.value : undefined;

			const [value] = f.value;
			if (!value) return;

			return (f.type === "number" || f.type === "range") &&
				Number.isFinite(Number(value))
				? Number(value)
				: value;
		};

		for (const f of fields) {
			if (lists.has(f.name)) {
				// lines, one on each line of a textarea
				const lines = (f.value[0] ?? "")
					.split(/\r?\n/)
					.map((line) => line.trim())
					.filter(Boolean);
				gathered.push({
					...f,
					value: lines.length ? [JSON.stringify(lines)] : [],
				});
				continue;
			}

			const cell = Writer.#cell(f.name, lists);
			if (!cell) {
				gathered.push(f);
				continue;
			}

			const [list, place, key] = cell;
			let group = found.get(list);
			if (!group) {
				group = {
					entry: {
						...f,
						label: list,
						name: list,
						value: [],
						notes: [],
						lone: false,
					},
					rows: new Map(),
				};
				// one row's choices are every row's
				if (key !== undefined) group.entry.options = [];
				found.set(list, group);
				gathered.push(group.entry);
			}
			group.entry.notes.push(...f.notes);

			let row = group.rows.get(place);
			if (!row) {
				row = {
					// no prototype, a control's name is its key
					value: key === undefined ? undefined : Object.create(null),
					filled: false,
				};
				group.rows.set(place, row);
			}

			const value = typed(f);
			if (key === undefined) row.value = value;
			else if (value !== undefined)
				(row.value as Record<string, unknown>)[key] = value;
			// a hidden value, such as a row's ID, is in an empty row too
			if (value !== undefined && f.type !== "hidden") row.filled = true;

			// a column's choices, given once
			const column = `${list}.${key}`;
			if (key !== undefined && f.options.length && !found.has(column)) {
				const entry = {
					...f,
					label: column,
					name: column,
					value: [],
					notes: [],
					lone: false,
				};
				found.set(column, { entry, rows: new Map() });
				gathered.push(entry);
			}
		}

		for (const { entry, rows } of found.values()) {
			const items = [...rows]
				.sort(([a], [b]) => a - b)
				.flatMap(([, row]) => (row.filled ? [row.value] : []));
			if (items.length) entry.value = [JSON.stringify(items)];
		}

		return gathered;
	}

	/**
	 * @param tool Tool and the arguments an address gave
	 * @returns The call, as an agent makes it
	 */
	static #call(tool: { name: string; args: Record<string, string> }) {
		return [
			`tool ${Syntax.code(tool.name)}`,
			...Object.entries(tool.args).map(Writer.#argument),
		].join(", ");
	}

	/**
	 * @param argument Name and value
	 * @returns The argument, as code
	 */
	static #argument([name, value]: [string, string]) {
		return `${Syntax.code(name)}: ${Syntax.code(value)}`;
	}

	/**
	 * @param field Field in a form
	 * @param line Its line
	 * @returns The line, with the field's notes below it
	 */
	static #notes(field: Field, line: string) {
		for (const note of field.notes) line += `\n  - ${note}`;
		return line;
	}

	/** How many blocks written as inline text hold what is being written */
	#inlined = 0;

	/**
	 * @param children Inline nodes
	 * @param sources Mark where each line of Markdown source starts, for a paragraph
	 * @returns Inline Markdown with whitespace collapsed
	 */
	#inline(children: (Node | string)[], sources = false): string {
		let out = "";

		for (const child of children) {
			if (typeof child === "string") {
				out += Syntax.escape(Syntax.collapse(child));
				continue;
			}

			const text = this.#element(child, sources);
			// two code spans side by side are apart, their backticks would
			// otherwise read as one longer run, which ends neither
			if (out.endsWith("`") && /^\0?`/.test(text)) out += " ";
			out += text;
		}

		return out;
	}

	/**
	 * @param child Inline element, or a block within one
	 * @param sources Mark where each line of Markdown source starts, for a paragraph
	 * @returns Inline Markdown
	 */
	#element(child: Node, sources: boolean): string {
		let out = "";

		switch (child.tag) {
			case "br":
				out += "\n";
				break;
			case "!":
				// at each line's first character, so a line of only spaces
				// marks nothing, and an emphasis around it keeps its spaces outside
				out += sources
					? (child.children[0] as string).replace(
							/(?:^|\r\n?|\n)[^\S\r\n]*(?=\S)/g,
							`$&${Syntax.source}`,
						)
					: child.children[0];
				break;
			case "strong":
			case "b":
				out += Syntax.wrap(this.#inline(child.children, sources), "**");
				break;
			case "em":
			case "i":
			case "cite":
			case "dfn":
				out += Syntax.wrap(this.#inline(child.children, sources), "_");
				break;
			case "del":
			case "s":
				out += Syntax.wrap(this.#inline(child.children, sources), "~~");
				break;
			case "code":
			case "kbd":
			case "samp":
				out += Syntax.code(Syntax.collapse(Writer.#content(child)));
				break;
			case "a": {
				const label = Writer.#label(child);
				const text = label
					? Syntax.escape(label)
					: this.#inline(child.children, sources).trim();
				const href = child.attrs.href;
				const url = href?.startsWith("#")
					? href
					: href && this.#links.link(href);
				if (!url) {
					out += text;
					break;
				}
				const destination = Links.destination(url);
				out +=
					text === url || !text
						? `<${destination}>`
						: `[${text}](${destination})`;
				break;
			}
			case "img": {
				const url = child.attrs.src && this.#links.link(child.attrs.src);
				if (url)
					out += `![${Syntax.escape(Writer.#alt(child))}](${Links.destination(url)})`;
				break;
			}
			case "svg":
				if (child.attrs.role === "img")
					out += ` ${Syntax.escape(Writer.#drawing(child))} `;
				break;
			case "input":
			case "select":
			case "textarea":
			case "button": {
				// controls outside of a form do nothing without a script
				if (!this.#controls) break;
				const { name, value, type } = child.attrs;
				if (child.tag === "button") {
					const label = Writer.#label(child);
					out += label
						? Syntax.escape(label)
						: this.#inline(child.children, sources);
				}
				if (!name) break;
				// a list's row, whose items its tool's form lists
				if (this.#arrays && Writer.#cell(name, this.#arrays)) break;
				if (type !== "hidden") {
					const box = type === "checkbox" || type === "radio";
					const checked = "checked" in child.attrs;
					// what it holds now: a box with a value names its row and
					// says if it is checked, one without is "on" when it is, and
					// a select is the option chosen
					const sent = box
						? (value ?? (checked ? "on" : ""))
						: child.tag === "select"
							? (Writer.#chosen(child) ?? "")
							: (value ?? "");
					out += ` ${Syntax.code(sent ? `${name}=${sent}` : name)}${
						box && value !== undefined && checked ? " (checked)" : ""
					} `;
				}
				break;
			}
			default:
				if (Writer.#isBlock(child)) {
					this.#inlined++;
					out += ` ${this.#blocks(child.children, "\n")} `;
					this.#inlined--;
				} else out += this.#inline(child.children, sources);
		}

		return out;
	}

	/** Raw HTML that starts with a block element, or a comment */
	static readonly #rawBlock = new RegExp(
		`^\\s*<(?:!|(?:${[...Writer.#blockTags].filter((tag) => tag !== "!").join("|")})\\b)`,
		"i",
	);

	/**
	 * @param node Element
	 * @returns If the element is a block, raw HTML is one when it starts with one
	 */
	static #isBlock(node: Node) {
		return node.tag === "!"
			? "source" in node.attrs ||
					Writer.#rawBlock.test(node.children[0] as string)
			: Writer.#blockTags.has(node.tag);
	}

	/**
	 * @param node Inline element
	 * @returns If it holds blocks, so it is read as a container, such as a
	 * custom element around a card. A link is not, its contents are its text
	 */
	static #holds(node: Node): boolean {
		return (
			node.tag !== "a" &&
			node.tag !== "svg" &&
			node.children.some(
				(child) =>
					typeof child !== "string" &&
					(Writer.#isBlock(child) || Writer.#holds(child)),
			)
		);
	}

	/**
	 * @param tag Tag name
	 * @param attrs Attributes
	 * @param children Text it holds
	 * @returns New element node
	 */
	static #node(
		tag: string,
		attrs: Record<string, string> = {},
		...children: string[]
	): Node {
		return { tag, attrs, children };
	}

	/**
	 * @param field Field to add requirements to
	 * @param attrs Control attributes
	 */
	static #rules(field: Field, attrs: Record<string, string>) {
		const rules = new Set(field.rules);
		if ("required" in attrs) rules.add("required");
		if ("multiple" in attrs && field.type !== "select multiple")
			rules.add("multiple");
		for (const name of [
			"min",
			"max",
			"minlength",
			"maxlength",
			"step",
			"pattern",
			"accept",
		]) {
			if (attrs[name]) rules.add(`${name} ${Syntax.code(attrs[name])}`);
		}
		field.rules = [...rules];
	}

	/**
	 * @param node Element
	 * @param omitControls Leave out the text of nested controls
	 * @returns Text content with whitespace collapsed
	 */
	static #plain(node: Node, omitControls?: boolean): string {
		let text = "";
		for (const child of node.children) {
			if (typeof child === "string") text += child;
			// an image is read as its alternative text, such as a label's
			else if (child.tag === "img") text += ` ${Writer.#alt(child)} `;
			else if (child.tag === "svg")
				text +=
					child.attrs.role === "img" ? ` ${Writer.#drawing(child)} ` : " ";
			else if (!omitControls || !["select", "textarea"].includes(child.tag))
				text += " " + Writer.#plain(child, omitControls) + " ";
		}
		return Syntax.collapse(text).trim();
	}

	/**
	 * @param img `<img>` element
	 * @returns Its alternative text, or its title when it has none, as a
	 * browser names it
	 */
	static #alt(img: Node) {
		return img.attrs.alt ?? img.attrs.title ?? "";
	}

	/**
	 * @param svg `<svg>` element
	 * @returns What the drawing shows, from its label or its title, empty for
	 * decoration
	 */
	static #drawing(svg: Node) {
		return (
			Syntax.collapse(svg.attrs["aria-label"] ?? "").trim() ||
			Writer.#plain(svg)
		);
	}

	/**
	 * @param node Element
	 * @returns If it holds text, or an image with alternative text. A
	 * drawing's title is neither, since the element's own label comes first
	 */
	static #worded(node: Node): boolean {
		return node.children.some((child) =>
			typeof child === "string"
				? child.trim()
				: child.tag === "img"
					? Writer.#alt(child).trim()
					: child.tag !== "svg" && Writer.#worded(child),
		);
	}

	/**
	 * @param node Link or button
	 * @returns The label of one without text, such as an icon: its own, its
	 * drawing's, or its title. Empty for one with text, which is what a
	 * person sees
	 */
	static #label(node: Node) {
		if (Writer.#worded(node)) return "";

		const own = Syntax.collapse(node.attrs["aria-label"] ?? "").trim();
		if (own) return own;

		for (const svg of Writer.#find(node, "svg")) {
			const title = Writer.#drawing(svg);
			if (title) return title;
		}

		return Syntax.collapse(node.attrs.title ?? "").trim();
	}

	/**
	 * @param node Element
	 * @returns Raw text content
	 */
	static #content(node: Node): string {
		return node.children
			.map((child) =>
				typeof child === "string"
					? child
					: child.tag === "br"
						? "\n"
						: child.tag === "svg"
							? ""
							: Writer.#content(child),
			)
			.join("");
	}
}

/**
 * Renders an element to Markdown a step at a time, as a render of markup
 * steps through its chunks, so neither waits unless the element does.
 */
export class Blocks {
	/** Render of the element's chunks */
	readonly #render: Renderer;

	/** Writes Markdown from the chunks */
	readonly #writer: Writer;

	/** The render is closed, since nothing after `<main>` is written */
	#stopped = false;

	/**
	 * @param element Element to render
	 * @param options Markdown options
	 */
	constructor(element: JSX.Element, options?: Options) {
		this.#render = new Renderer(
			{ context: options?.context, groups: true },
			element,
		);
		this.#writer = new Writer(options);
	}

	/**
	 * @returns The Markdown of the next complete block or blocks, a promise to
	 * wait for before the next step, or `undefined` once all of it is written
	 */
	step() {
		for (
			let result;
			(result = this.#writer.done ? this.#stop() : this.#render.step());
		) {
			if (result instanceof Promise) return result;

			// its steps are groups of chunks, never text
			this.#writer.chunk(result as Chunk);
			const text = this.#writer.read();
			if (text) return text;
		}

		return this.#writer.end() || undefined;
	}

	/**
	 * @returns A promise to wait for as the render after `<main>` is closed,
	 * instead of rendered, then `undefined`
	 */
	#stop() {
		if (this.#stopped) return;
		this.#stopped = true;
		return this.#render.close();
	}

	/** Ends the render if it is not read to its end. */
	close() {
		return this.#render.close();
	}
}
