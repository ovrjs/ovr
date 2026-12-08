import * as o from "ovr";

/** A chunk as it left the stream, before or after `db.todos()` resolved. */
export type Chunk = { phase: 0 | 1; value: string };

/** A step of the stream as you scroll, and the source lines it comes from. */
type Beat = { lines: number[]; weight: number };

/** How much more scrolling the wait for the todos takes than a piece. */
const wait = 6;

const voids = new Set(["input", "link", "meta"]);

/** A tag or text of the HTML, as it came and as it is shown. */
type Token = {
	phase: Chunk["phase"];
	raw: string;
	tag: boolean;
	value: string;
};

/**
 * Indent the HTML for reading, keeping each tag and text apart.
 *
 * @param chunks HTML chunks
 * @returns Its tags and text, in order
 */
const indent = (chunks: Chunk[]) => {
	const tokens = chunks.flatMap((chunk) =>
		(chunk.value.match(/<[^>]+>|[^<]+/g) ?? []).map((raw) => ({
			phase: chunk.phase,
			raw,
		})),
	);
	const out: Token[] = [];
	let depth = 0;

	const push = (t: number, newline = true) => {
		const { phase, raw } = tokens[t]!;
		const tag = raw.startsWith("<");
		let value = raw;

		if (tag && value.length > 44) {
			// one attribute a line, as a formatter would
			const [name, ...attrs] = value
				.slice(1, -1)
				.match(/[^\s"]+(?:"[^"]*")?/g)!;
			value = `<${name}${attrs.map((a) => `\n${"\t".repeat(depth + 1)}${a}`).join("")}\n${"\t".repeat(depth)}>`;
		}

		out.push({
			phase,
			raw,
			tag,
			value: (newline && t ? `\n${"\t".repeat(depth)}` : "") + value,
		});
	};

	for (let t = 0; t < tokens.length; t++) {
		const { raw } = tokens[t]!;
		const name = raw.match(/^<(\w+)/)?.[1];

		if (raw.startsWith("</")) {
			depth--;
			push(t);
		} else if (!name || voids.has(name)) {
			push(t);
		} else if (
			tokens[t + 2]?.raw === `</${name}>` &&
			!tokens[t + 1]!.raw.startsWith("<")
		) {
			// an element with only text stays on one line
			push(t);
			push(++t, false);
			push(++t, false);
		} else {
			push(t);
			depth++;
		}
	}

	return out;
};

/**
 * @param source Lines of the source, as text
 * @param text What to find
 * @returns The number of the first line with it
 * @throws When no line has it, so a change to the story's source is noticed
 */
const find = (source: string[], text: string | RegExp) => {
	const i = source.findIndex((line) =>
		typeof text === "string" ? line.includes(text) : text.test(line),
	);
	if (i === -1) throw new Error(`No line of the story's source has ${text}`);
	return i + 1;
};

/**
 * The source line each tag and text of the HTML comes from.
 *
 * @param tokens The HTML
 * @param source Lines of the source, as text
 * @returns A line for each token
 */
const locate = (tokens: Token[], source: string[]) => {
	const located: number[] = [];
	/** Lines of the elements open around a token */
	const open: number[] = [];
	/** Line of the form being sent, which is one component in the source */
	let form: number | undefined;

	for (let t = 0; t < tokens.length; t++) {
		const { raw } = tokens[t]!;
		const name = raw.match(/^<\/?(\w+)/)?.[1];
		let line: number;

		if (form !== undefined) {
			line = form;
			if (raw === "</form>") form = undefined;
		} else if (name === "form") {
			// its button names the component, such as `submit="Done"`
			const button = tokens.findIndex(
				(token, i) => i > t && token.raw === "<button>",
			);
			line = form = find(source, `submit="${tokens[button + 1]!.raw}"`);
		} else if (raw.startsWith("<!")) {
			line = find(source, "<html");
		} else if (raw.startsWith("</")) {
			line = find(source, raw);
			open.pop();
		} else if (name) {
			line = find(source, new RegExp(`<${name}[\\s/>]`));
			if (!voids.has(name)) open.push(line);
		} else {
			// text written in its element's line, or the expression after it
			const parent = open.at(-1)!;
			line = source[parent - 1]!.includes(raw.trim()) ? parent : parent + 1;
		}

		located.push(line);
	}

	return located;
};

/**
 * Split the Markdown where each element of the HTML starts, so both panes
 * stream it together.
 *
 * @param chunks Markdown chunks
 * @param keys The beat of each heading or item's text, and each form's path
 * @returns Pieces of the Markdown with their beat
 */
const split = (chunks: Chunk[], keys: Map<string, number[]>) => {
	const pieces: { beat: number; value: string }[] = [];
	/** Blank lines, shown with what follows them */
	let blank = "";

	for (const line of chunks
		.map((chunk) => chunk.value)
		.join("")
		.split(/(?<=\n)/)) {
		const text = line.trim();
		if (!text) {
			blank += line;
			continue;
		}

		const key =
			/^(?:#+|-) (.+)$/.exec(text)?.[1] ??
			/^\*\*Form:\*\* `\w+ (\S+)`/.exec(text)?.[1];
		const beat = key
			? keys.get(key.startsWith("http") ? new URL(key).pathname : key)?.shift()
			: undefined;

		if (beat !== undefined || !pieces.length) {
			if (beat === undefined)
				throw new Error(`Markdown starts with ${text}, not an element`);
			pieces.push({ beat, value: blank + line });
		} else pieces.at(-1)!.value += blank + line;
		blank = "";
	}
	pieces.at(-1)!.value += blank;

	// a line apart, so the pane streams it a line at a time
	return pieces.flatMap(({ beat, value }) =>
		value.split(/(?<=\n)(?=.)/).map((value) => ({ beat, value })),
	);
};

/**
 * The beats of the stream: each run of tags and text from one source line,
 * and the wait for the todos between the phases.
 *
 * @param tokens The HTML
 * @param located Each token's source line
 * @param waits The line that waits for the todos
 * @param call The line that renders the component that waits
 * @returns The beats, and each token's beat
 */
const beats = (
	tokens: Token[],
	located: number[],
	waits: number,
	call: number,
) => {
	const list: Beat[] = [];
	const of: number[] = [];

	for (let t = 0; t < tokens.length; t++) {
		const line = located[t]!;
		const phase = tokens[t]!.phase;

		if (t && phase !== tokens[t - 1]!.phase)
			list.push({ lines: [call, waits], weight: wait });
		else if (t && line === located[t - 1]) {
			of.push(list.length - 1);
			continue;
		}

		list.push({ lines: [line], weight: 1 });
		of.push(list.length - 1);
	}

	return { list, of };
};

/** A dark pane with the request it answers above what it streamed. */
const Pane = (props: {
	who: string;
	accept: string;
	children: o.JSX.Element;
}) => (
	<figure class="bg-base-900 text-base-100 border-base-700 -mx-4 my-0 flex min-w-0 scrollbar-gutter-auto flex-col overflow-hidden border sm:mx-0 sm:rounded-md">
		{/* the same route, asking for a different type */}
		<figcaption class="border-base-800 text-base-400 flex justify-between gap-4 border-b px-4 py-2 font-mono text-xs leading-4">
			<span>
				GET /todos
				<br />
				Accept: <span class="text-base-50">{props.accept}</span>
			</span>
			<span>{props.who}</span>
		</figcaption>
		{/* on wide screens both panes fit beside the source, following the stream like a terminal */}
		<pre class="my-0 scrollbar-none overflow-x-auto py-4 text-sm leading-5 tab-2 lg:max-h-[30vh] lg:overflow-y-auto">
			<code>{props.children}</code>
		</pre>
	</figure>
);

/**
 * The HTML and Markdown one request each streamed, replayed in the browser
 * as you scroll.
 *
 * @param props.source Lines of the source, as text
 * @param props.await The source line that waits for the todos
 */
export const Stream = (props: {
	html: Chunk[];
	md: Chunk[];
	source: string[];
	await: number;
}) => {
	const tokens = indent(props.html);
	const located = locate(tokens, props.source);
	const { list, of } = beats(
		tokens,
		located,
		props.await,
		// the component that waits, such as `<Todos />`
		find(props.source, /<[A-Z]\w* \/>/),
	);

	/** Each heading or item's text and each form's path, to its beat */
	const keys = new Map<string, number[]>();
	const key = (name: string, beat: number) =>
		keys.set(name, [...(keys.get(name) ?? []), beat]);
	/** @returns Whether the token is in an element named `name` */
	const inside = (t: number, name: string) =>
		tokens
			.slice(0, t)
			.findLast((token) => new RegExp(`^</?${name}[\\s>]`).test(token.raw))
			?.raw.startsWith(`<${name}`);
	for (let t = 0; t < tokens.length; t++) {
		const { raw } = tokens[t]!;
		const action = /^<form [^>]*action="([^"]+)"/.exec(raw)?.[1];
		if (action) key(action, of[t]!);
		// text of the page's own, not the title or a form's label or button
		else if (
			!raw.startsWith("<") &&
			raw.trim() &&
			!inside(t, "head") &&
			!inside(t, "form")
		)
			key(raw.trim(), of[t]!);
	}

	return (
		<div class="stream-track">
			<stream-demo
				class="grid gap-4"
				data-await={props.await}
				data-beats={JSON.stringify(list)}
			>
				{/* on small screens, the source line each piece streams from */}
				<figure
					hidden
					data-source
					class="bg-base-900 text-base-100 border-base-700 -mx-4 my-0 border font-mono sm:mx-0 sm:rounded-md lg:hidden"
				>
					<figcaption class="border-base-800 text-base-400 border-b px-4 py-2 text-xs leading-4">
						todos.tsx
					</figcaption>
					<pre class="shiki my-0 h-14 overflow-hidden py-2 text-sm leading-5 tab-2">
						<code />
					</pre>
				</figure>
				<Pane who="person" accept="text/html">
					{tokens.map((token, t) =>
						token.tag ? (
							<span class="text-base-400" data-beat={of[t]}>
								{token.value}
							</span>
						) : (
							<span data-beat={of[t]}>{token.value}</span>
						),
					)}
				</Pane>
				<Pane who="agent" accept="text/markdown">
					{split(props.md, keys).map((piece) => (
						<span data-beat={piece.beat}>{piece.value}</span>
					))}
				</Pane>
			</stream-demo>
		</div>
	);
};
