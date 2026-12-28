import type { Context as View } from "../context/read.js";
import { Fragment, type JSX, jsx } from "../jsx/index.js";
import { Multipart, TextPart } from "../multipart/index.js";
import { Schema, type ShapeUtil, Validation } from "../schema/index.js";
import { Checksum, Codec, Prose, type Util } from "../util/index.js";
import { Compression } from "./pack.js";

/** Form metadata shared by routes and request handlers. */
export class FormState {
	/** Internal protocol for a GET route, to make the form its fields render. */
	static readonly query = Symbol("query");

	/** Internal protocol for Auth, the message a `taken()` field shows */
	static readonly taken = Symbol("taken");

	/** A field's components and render, which a route's form reads */
	static readonly component = Symbol("component");

	static readonly render = Symbol("render");

	/**
	 * Each route's form, kept apart from the route so its parsing is not part of
	 * the route's API.
	 */
	static readonly forms = new WeakMap<object, Form<any>>();

	/**
	 * The values a valid parse was sent, for `c.reject()` to keep with its
	 * messages: read only then, so a form that is not rejected does no more work
	 */
	static readonly submitted = new WeakMap<object, () => Field.Value.Map>();

	/**
	 * Seconds a refused submission is kept to show again: long enough to fix it
	 * and send it back, and not much longer. Internal to ovr.
	 */
	static readonly kept = 60 * 60;
}

/**
 * A form's address: the path it submits to, whatever its trailing slash. A
 * refused submission is kept with it, so only the form it was sent to shows
 * it, and not another on the page with the same fields, such as another
 * row's.
 */
export class Address {
	/**
	 * @param pathname Path of the form's action, or of the request sent to it
	 * @returns The address
	 */
	static of(pathname: string) {
		return pathname.length > 1 && pathname.endsWith("/")
			? pathname.slice(0, -1)
			: pathname;
	}

	/**
	 * @param pathname Path of the request
	 * @returns Its address, to keep in a cookie
	 */
	static write(pathname: string) {
		return Codec.Base64Url.encode(Codec.encode(Address.of(pathname)));
	}

	/**
	 * @param text Address from a cookie, which anyone can write
	 * @returns The address, if it is one
	 */
	static read(text: string | undefined) {
		try {
			if (text !== undefined) return Codec.decode(Codec.Base64Url.decode(text));
		} catch {}
	}
}

/**
 * Form schema with JSX rendering capabilities.
 *
 * Parses `FormData` or `URLSearchParams` and generates form field
 * components.
 *
 * @template Shape Form field shape type
 */
export class Form<Shape extends Field.Shape = Field.Shape> {
	/**
	 * Most characters of a form's state once it is compressed, which a cookie
	 * holds: a browser takes about 4 KB of one, its name and attributes too.
	 */
	static readonly #maxStateChars = 3800;

	/**
	 * Most characters of state before it is compressed: text is about a third of
	 * its length compressed, so more than this could never fit, and is not tried.
	 */
	static get #maxStateText() {
		return Form.#maxStateChars * 6;
	}

	/** Query param keys ordered as `[return, form]`. */
	static readonly params = ["_return", "_form"] as const;

	/**
	 * @param url URL to remove the form's own params from
	 * @returns The URL, the rest of its search as it was written, which a
	 * delete would write again, such as `%20` as `+`
	 */
	static clean(url: URL) {
		const own: readonly string[] = Form.params;

		if (url.search && own.some((param) => url.searchParams.has(param))) {
			const search = url.search
				.slice(1)
				.split("&")
				.filter((part) => {
					// its name read as the search reads it, however it is escaped.
					// After `&`, a name's own leading `?` is kept
					const [name] = new URLSearchParams(`&${part}`).keys();
					return name === undefined || !own.includes(name);
				})
				.join("&");
			// the setter removes one leading `?`, not one of the first name's
			url.search = search && `?${search}`;
		}

		return url;
	}

	/**
	 * Cookie that keeps a refused submission. Only this host can set it, not
	 * another subdomain or an insecure page
	 */
	static readonly cookie = "__Host-form";

	/** Schema used to validate kept form values, see `#value`. */
	static #valueSchema?: Schema<Field.Value.Cell>;

	/** Form id. */
	readonly #id: string;

	/**
	 * If search params fill the fields by name, as a GET form submits them.
	 * Other forms restore only what a refused submission kept, so a link
	 * cannot fill them.
	 */
	#query = false;

	/** Field definitions. */
	readonly shape: Shape;

	/** Field names in definition order. */
	readonly names: ShapeUtil.Name<Shape>[];

	/** If a field's files are streamed, which the handler reads. */
	readonly #streams: boolean;

	/** Names of the lists, whose cells are named by them. */
	readonly #lists: ShapeUtil.Name<Shape>[];

	/** Maximum expected multipart parts derived from field cardinality. */
	readonly parts: number;

	/**
	 * Create a new form schema validator.
	 *
	 * @param shape Form fields
	 */
	constructor(shape: Shape) {
		this.shape = shape;
		this.names = Object.keys(this.shape) as ShapeUtil.Name<Shape>[];
		this.#lists = this.names.filter((name) => this.shape[name]!.item);
		this.#streams = this.names.some((name) => this.shape[name]!.streaming);
		this.#id = Checksum.djb2(this.names.join());
		this.parts = Object.values(this.shape).reduce(
			(sum, field) => sum + field.parts,
			0,
		);
	}

	/**
	 * Built on first use: a schema built as the class loads is a side effect,
	 * which would keep `Form` in bundles that only use `Field`.
	 *
	 * @returns Schema used to validate kept form values
	 */
	static #value() {
		return (Form.#valueSchema ??= Schema.union([
			Schema.string(),
			Schema.number(),
			Schema.boolean(),
			Schema.array(Schema.string()),
		]));
	}

	/** @returns The form for a GET route, whose submission is the page's URL */
	[FormState.query]() {
		const form = new Form(this.shape);
		form.#query = true;
		return form;
	}

	/**
	 * @param name Form data name
	 * @returns The field, own fields only, so a name such as "constructor" has
	 * none. A list's cell, such as `steps.0`, is its list's.
	 */
	#field(name: string) {
		if (Object.hasOwn(this.shape, name)) return this.shape[name];

		for (const list of this.#lists) {
			const field = this.shape[list]!;
			if (FieldSchema.cell(field.item!, list, name)) return field;
		}
	}

	/**
	 * @param entries Where to keep it
	 * @param name Form data name
	 * @param value Its value
	 * @returns `false` when no field has the name
	 */
	#add(entries: Entries, name: string, value: FormDataEntryValue) {
		let known = false;

		if (Object.hasOwn(this.shape, name)) {
			entries.append(name, value);
			known = true;
		}

		for (const list of this.#lists) {
			const cell = FieldSchema.cell(this.shape[list]!.item!, list, name);
			if (cell) {
				entries.row(list, cell[0]).append(cell[1], value);
				known = true;
			}
		}

		return known;
	}

	/**
	 * @param item What each item of a list is
	 * @param value Candidate items
	 * @returns The items a list can render, without what a cell cannot
	 */
	static #items(item: Field.Item, value: unknown) {
		if (!Array.isArray(value)) return;

		const cell = (field: Field.Cell, value: unknown) => {
			if (field.type === "file" || field.type === "password" || value == null)
				return;

			const result = Form.#value().parse(value);
			if (!result.issues) return result.data;
		};

		return value.map((row: unknown) => {
			// a place is kept, so the items after it stay where they were
			if (Fields.is(item)) return cell(item, row) ?? "";

			const cells: Record<string, Field.Value.Cell> = {};
			if (row && typeof row === "object") {
				for (const key of Object.keys(item)) {
					const value = cell(item[key]!, (row as Record<string, unknown>)[key]);
					if (value !== undefined) Validation.own(cells, key, value);
				}
			}
			return cells;
		});
	}

	/**
	 * @param name Unexpected form field name
	 * @param path Parent path
	 * @returns Schema issue for unexpected form field names
	 */
	#unexpected(name: string, path: Schema.Issue.Path = []) {
		return new Schema.Issue(
			"known form data name",
			[...path, name],
			"Unexpected form data name",
		);
	}

	/**
	 * Sanitizes render-state values by removing unsupported or oversized entries.
	 *
	 * @param values Candidate values to keep
	 * @param limit When `true`, drop values too long to keep in the state
	 * @returns Sanitized values, never a file's or a password's
	 */
	#sanitize(values?: Record<string, unknown>, limit = true) {
		const sanitized: Field.Value.Map<Shape> = {};

		if (values) {
			for (const [name, value] of Object.entries(values)) {
				const field = this.#field(name);

				if (
					field &&
					field.type !== "file" &&
					field.type !== "password" &&
					value != null
				) {
					if (field.item) {
						// a cleared list is recorded empty, and no list has a size of
						// its own: the state's limit holds them all
						const items =
							value === ""
								? []
								: Form.#items(
										field.item,
										// no more rows from the state than the list takes
										limit && Array.isArray(value)
											? value.slice(0, FieldSchema.most(field))
											: value,
									);
						if (items) Validation.own(sanitized, name, items);
						continue;
					}

					const result = Form.#value().parse(value);

					if (
						!result.issues &&
						// a value that could not fit the state alone is not kept
						(!limit || JSON.stringify(result.data).length <= Form.#maxStateText)
					) {
						Validation.own(sanitized, name, result.data);
					}
				}
			}

			if (Object.keys(sanitized).length) return sanitized;
		}
	}

	/**
	 * An issue by place means nothing without the rows it was found in, and a
	 * list's rows are only shown again when they fit the state.
	 *
	 * @param state Restored state
	 * @returns The state, where an issue of a cell whose list's rows were not
	 * restored is the list's own, and says which row and field it is about
	 */
	#unplaced(state?: Field.State<Shape>): Field.State<Shape> | undefined {
		if (!state?.issues || !this.#lists.length) return state;

		return {
			...state,
			issues: state.issues.map((issue) => {
				const [name, place, key] = issue.path;
				if (
					typeof place !== "number" ||
					!this.#lists.includes(name as ShapeUtil.Name<Shape>) ||
					state.values?.[name as ShapeUtil.Name<Shape>] !== undefined
				)
					return issue;

				// the field as people know it, by its column's heading
				const { item } = this.shape[name as ShapeUtil.Name<Shape>]!;
				const cell =
					typeof key === "string" &&
					!Fields.is(item) &&
					Object.hasOwn(item!, key)
						? `, ${FieldSchema.named(item![key]!, key)}`
						: "";

				return new Schema.Issue(
					issue.expected,
					[name!],
					`Row ${place + 1}${cell}: ${issue.message}`,
				);
			}) as unknown as Schema.Issue.List,
		};
	}

	/**
	 * @param state What a request kept for the form
	 * @param initial Initial values, submitted values take precedence
	 * @returns The state over the initial values
	 */
	#over(
		state: Field.State<Shape> | undefined,
		initial?: Field.Value.Initial<Shape>,
	): Field.State<Shape> | undefined {
		// initial values come from the server, so no size limit
		const values = this.#sanitize(initial, false);

		if (!values && !state?.values) return state;

		const over: Field.Value.Map = { ...values, ...state?.values };

		// a row's hidden value, such as its ID, is the server's to give: one
		// sent back is shown only when the page gives it, in a row of its own,
		// which may be in another place, as a person can move or remove rows.
		// Otherwise it has none, such as a row the person added, and never
		// another row's, which would make two rows one
		for (const name of this.#lists) {
			const kept = state?.values?.[name];
			if (!Array.isArray(kept)) continue;

			const given = values?.[name];
			const rows = Array.isArray(given) ? given : [];
			const item = this.shape[name]!.item!;
			/** Hidden values the page gives, by cell */
			const gives = new Map<string, Set<string | undefined>>();
			const cell = (row: unknown, key: string) =>
				key ? (row as Record<string, unknown> | undefined)?.[key] : row;
			/**
			 * @param row Kept row
			 * @param key The hidden cell, `""` for a list of hidden values
			 * @returns The value to show, if the page gives it
			 */
			const hidden = (row: unknown, key: string) => {
				// as the page writes it, so an ID of `7` is the `"7"` sent back
				const text = (row: unknown) => {
					const value = cell(row, key);
					return value == null ? undefined : String(value);
				};
				const sent = text(row);
				let values = gives.get(key);
				if (!values) gives.set(key, (values = new Set(rows.map(text))));
				if (sent !== undefined && values.has(sent)) return sent;
			};

			over[name] = kept.map((row) => {
				if (Fields.is(item))
					return item.type === "hidden" ? (hidden(row, "") ?? "") : row;
				if (!row || typeof row !== "object") return row;

				const cells = { ...row } as Record<string, Field.Value.Cell>;
				for (const key of Object.keys(item)) {
					if (item[key]!.type !== "hidden") continue;
					const value = hidden(row, key);
					if (value === undefined) delete cells[key];
					else Validation.own(cells, key, value);
				}
				return cells;
			}) as Field.Value.Map[string];
		}

		return { id: this.#id, ...state, values: over };
	}

	/**
	 * What a request kept for the form. Memoized by the request, so each of a
	 * page's forms of the route, such as one in every row, shares one read.
	 *
	 * @param source Finds what the request holds for the form
	 * @param c Request context
	 */
	readonly #kept = async (source: (c: View) => Form.Source, c: View) => {
		const held = source(c);

		return {
			sent: held.sent,
			state: this.#unplaced(await this.#restore(held)),
		};
	};

	/**
	 * Restore what a request holds for the form.
	 *
	 * @param source The page's URL, and the state a refused submission kept
	 */
	async #restore({
		url,
		state,
	}: Form.Source): Promise<Field.State<Shape> | undefined> {
		if (this.#query) {
			if (!url) return;

			// a GET form's submission is the page's URL, which fills its fields
			const { searchParams } = url;
			const entries = new Entries();
			let sent = false;
			for (const [name, value] of searchParams)
				if (this.#add(entries, name, value)) sent = true;
			// and once it sends any of them, what is wrong is found again in it
			const issues = sent ? (await this.parse(searchParams)).issues : undefined;
			const values = this.#sanitize(
				this.names.reduce<Record<string, unknown>>((data, name) => {
					const field = this.shape[name]!;

					if (field.item ? entries.rows(name) : entries.has(name)) {
						const value = FieldSchema.read(field, entries, name);

						if (value != null) Validation.own(data, name, value);
					}

					return data;
				}, {}),
			);

			return issues || values
				? { id: this.#id, ...(issues && { issues }), ...(values && { values }) }
				: undefined;
		}

		const bytes =
			state && state.length <= Form.#maxStateChars
				? await Compression.unpack(state, Form.#maxStateText * 3)
				: undefined;
		if (!bytes) return;

		try {
			const result = Schema.string()
				.json(
					Schema.object({
						id: Schema.literal(this.#id),
						issues: Schema.array(
							Schema.object({
								expected: Schema.string(),
								path: Schema.array(
									Schema.union([Schema.string(), Schema.number()]),
								),
								message: Schema.string(),
							}).transform(
								(issue) =>
									new Schema.Issue(issue.expected, issue.path, issue.message),
							),
						).optional(),
						values: Schema.object(
							this.names.reduce<Schema.Object.Shape>((shape, name) => {
								Validation.own(
									shape,
									name,
									// a list's items are checked as they are sanitized
									this.shape[name]!.item
										? Schema.unknown()
										: Form.#value().optional(),
								);

								return shape;
							}, {}),
						).optional(),
					}),
				)
				.parse(Codec.decode(bytes));

			// valid only for this form, its id is a literal
			if (!result.issues)
				return {
					...result.data,
					values: this.#sanitize(result.data.values),
				} as unknown as Field.State<Shape>;
		} catch {}
	}

	/**
	 * Keep the issues and the values sent compressed, so the form's next
	 * render can show them.
	 *
	 * @param issues Issues
	 * @param values Values sent, never a file's or a password's
	 * @returns The state, `undefined` when even the issues alone are too long
	 */
	async state(issues: Schema.Issue.List, values?: Field.Value.Map) {
		const kept = values && { ...values };
		let state: string | undefined;

		// encode everything first, then leave values out until the state fits
		for (let i = this.names.length; ; i--) {
			const text = JSON.stringify({
				issues,
				id: this.#id,
				// issues only when nothing is kept
				...(kept && Object.keys(kept).length ? { values: kept } : {}),
			} satisfies Field.State);
			// only what could fit is compressed
			const packed =
				text.length <= Form.#maxStateText
					? await Compression.pack(Codec.encode(text))
					: undefined;

			if (packed !== undefined && packed.length <= Form.#maxStateChars) {
				state = packed;
				break;
			}

			if (!kept || !i) break;

			delete kept[this.names[i - 1]!];
		}

		return state;
	}

	/**
	 * Parse and validate form data.
	 *
	 * @param source FormData, URLSearchParams, or Multipart to parse
	 * @param path Internal path reference
	 * @param sent The fields an agent's tool call gave, which are all it
	 * updates. Without it the source is a form's, which sends every field it
	 * has.
	 * @returns Parsed result
	 */
	parse = async (
		source: FormData | URLSearchParams | Multipart,
		path: Schema.Issue.Path = [],
		sent?: ReadonlySet<string>,
	): Promise<Field.Parse.Result<Shape>> => {
		const data: Record<string, unknown> = {};
		const updates: Record<string, unknown> = {};
		const issues: Schema.Issue[] = [];
		const values: Record<string, unknown> = {};
		const form = new Entries();
		let stream: AsyncGenerator<Multipart.Part> | undefined;
		/** Stops reading the request's parts, when it is read one at a time */
		let stop: (() => Promise<unknown>) | undefined;

		if (source instanceof FormData) {
			const unknown = new Set<string>();
			for (const [name, value] of source)
				if (!this.#add(form, name, value)) unknown.add(name);
			for (const name of unknown) issues.push(this.#unexpected(name, path));
		} else if (source instanceof URLSearchParams) {
			for (const [name, value] of source) this.#add(form, name, value);
		} else {
			// the only other source is a Multipart, read one part at a time
			const iter = source[TextPart.read]({
				whole: !this.#streams,
				reads: (name) => !this.#streams || !this.#field(name)?.streaming,
				take: (name, value) => {
					// after a streamed file, only files are expected
					if (!stream && !this.#add(form, name, value))
						issues.push(this.#unexpected(name, path));
				},
			});
			stop = () => iter.return().catch(() => {});
			/** Files chosen for each streamed field */
			const chosen = new Map<string, number>();
			/**
			 * @param part Part of the request
			 * @returns Issues with a streamed field's part, `null` for a part
			 * that is no streamed field's or has no file chosen
			 * @throws A `Multipart.Limit` for more files than the field takes
			 */
			const streamed = (part: Multipart.Part) => {
				const field = part.name ? this.#field(part.name) : undefined;
				if (!field?.streaming) return null;

				const problems = Form.#part(field, part, path);
				if (problems === null) return null;

				const count = (chosen.get(part.name!) ?? 0) + 1;
				chosen.set(part.name!, count);
				// a browser sends one file, or as many as `max()`
				if (
					count >
					(Validation.base(field.def).type === "array"
						? FieldSchema.most(field)
						: 1)
				)
					throw new Multipart.Limit("Too Many Files");

				return problems;
			};

			// a failure ends the parts, which also stops the upload
			try {
				let current: IteratorResult<Multipart.Part>;

				while ((current = await iter.next()) && !current.done) {
					const part = current.value;

					if (part.name) {
						const field = this.#field(part.name);

						if (!field) {
							issues.push(this.#unexpected(part.name, path));
						} else if (field.streaming) {
							const problems = streamed(part);
							if (problems === null) continue;
							if (problems) {
								Validation.append(issues, problems);
								continue;
							}

							// expose current and rest of the parts to the user
							stream = (async function* () {
								try {
									// have to yield the current part first
									// this is why the multipart can't be passed directly
									yield part;

									let next: IteratorResult<Multipart.Part>;

									// only the parts of streamed fields that pass their
									// checks, which the handler expects
									while ((next = await iter.next()) && !next.done) {
										if (streamed(next.value) === undefined) yield next.value;
									}
								} finally {
									try {
										await iter.return();
									} catch {}
								}
							})();

							break;
						} else {
							this.#add(form, part.name, await part.value());
						}
					}
				}
			} catch (error) {
				await iter.return().catch(() => {});
				throw error;
			}

			// one that never came, or came empty, is missing, unless the stream
			// began before it could
			if (!stream)
				for (const [name, field] of Object.entries(this.shape))
					if (field.streaming && !chosen.has(name)) {
						const result = field.parse(undefined, [...path, name]);
						if (result.issues) Validation.append(issues, result.issues);
					}
		}

		for (const [name, field] of Object.entries(this.shape)) {
			if (!field.streaming) {
				const value = FieldSchema.read(field, form, name);
				const result = field.parse(value, [...path, name]);

				if (result.issues) {
					Validation.append(issues, result.issues);
				} else if (result.data !== undefined) {
					Validation.own(data, name, result.data);
				}

				// what the request sets: a field sent empty is cleared, and one
				// not sent keeps its value
				if (sent ? sent.has(name) : FieldSchema.sent(field, form, name))
					Validation.own(updates, name, result.data ?? null);

				// a cleared field is recorded empty, so it overrides initial values
				Validation.own(values, name, value ?? "");
			}
		}

		if (issues.length) {
			// an invalid result does not expose the streamed parts, so the rest of
			// the upload is not read
			if (stream) await stop?.();

			return new Schema.AggregateIssue(issues, this.#sanitize(values));
		}

		const result = {
			data: data as Field.Parse.Data<Shape>,
			updates: updates as Field.Parse.Updates<Shape>,
			stream,
		};
		FormState.submitted.set(
			result,
			() => this.#sanitize(values) as Field.Value.Map,
		);

		return result;
	};

	/**
	 * @param field A streamed field
	 * @param part One of its parts
	 * @param path Path of the form
	 * @returns Issues with a file part, checked as a file of its name and type
	 * since its body is the handler's to read, `null` when no file was chosen
	 */
	static #part(
		field: Field.Any,
		part: Multipart.Part,
		path: Schema.Issue.Path,
	) {
		if (field.type !== "file") return;
		if (!part.filename) return null;
		const def = Validation.base(field.def);
		// each file of `multiple()` is checked as one, and counted as it
		// arrives
		return (def.type === "array" ? def.item : field).parse(
			new File([], part.filename, { type: part.type ?? "" }),
			[...path, part.name!],
		).issues;
	}

	/**
	 * What a request kept for this form: what a refused submission sent to
	 * its address, read once for the request however many forms ask.
	 *
	 * @param c Request context
	 * @param source Finds what the request holds for the form
	 * @param to The form's address, to take only what was sent to it
	 * @param initial The form's initial values. Its hidden ones tell it from
	 * another form at the same address, such as a button in every row that
	 * sends the row's ID
	 * @returns The kept state, if it is this form's
	 */
	read = async (
		c: View,
		source: (c: View) => Form.Source,
		to: string,
		initial?: Field.Value.Initial<Shape>,
	) => {
		const { sent, state } = await c.memo(this.#kept)(source, c);

		if (sent === undefined) return state;

		// another form's, such as another row's, is not this one's to show
		if (sent !== to) return;

		// a GET form's submission is its page's URL, which is no other form's
		if (state?.values && initial) {
			for (const name of this.names) {
				const mine = (initial as Record<string, unknown>)[name];
				const theirs = (state.values as Record<string, unknown>)[name];

				if (
					this.shape[name]!.type === "hidden" &&
					mine != null &&
					theirs !== undefined &&
					String(mine) !== String(theirs)
				)
					return;
			}
		}

		return state;
	};

	/**
	 * The form's parts, with the values to show.
	 *
	 * @param initial Initial values, for example the record being edited
	 * @param kept What a refused submission sent, which takes precedence
	 * @param scope What its elements' IDs start with, for a form that is
	 * not the first on its page
	 * @returns The form's components, its issues, and its values
	 */
	bind = (
		initial?: Field.Value.Initial<Shape>,
		kept?: Field.State<Shape>,
		scope?: string,
	): Form.Bound<Shape> => {
		const shown = this.#over(kept, initial);
		const state = scope ? { id: this.#id, ...shown, scope } : shown;

		return {
			Field: (props) =>
				this.shape[props.name][FormState.render]({ ...props, state }),
			Fields: (props = {}) =>
				this.names.map((name) =>
					this.shape[name]![FormState.render]({ ...props, name, state }),
				),
			component: (props) =>
				this.shape[props.name][FormState.component]({ ...props, state }),
			issues: state?.issues,
			values: state?.values,
		};
	};
}

export namespace Form {
	/** What a request holds for a form */
	export type Source = {
		/** The page's URL, which fills a GET form's fields */
		readonly url?: URL | undefined;

		/** The state a refused submission kept, compressed */
		readonly state?: string | undefined;

		/** The address of the form the submission was sent to */
		readonly sent?: string | undefined;
	};

	/**
	 * A form's parts, as its `Form` gives them to a function child: its
	 * fields with the values they show.
	 *
	 * @template Shape Form field shape type
	 */
	export type Bound<Shape extends Field.Shape> = {
		/**
		 * Render a single form field.
		 *
		 * ```tsx
		 * <form.Field name="username" />
		 * ```
		 *
		 * @param props Component props
		 * @returns The field's label, control, description, and issue
		 */
		readonly Field: (props: Field.Component.Props<Shape>) => JSX.Element;

		/**
		 * Render all form fields.
		 *
		 * ```tsx
		 * <form.Fields />
		 * ```
		 *
		 * @param props Component props
		 * @returns Every field
		 */
		readonly Fields: (
			// partial because name is not required
			props?: Partial<Field.Component.Props<Shape>> & {
				/** Each field's own: give them to its `Field` or `component` */
				options?: never;
			},
		) => JSX.Element;

		/**
		 * Access the parts of a field, to lay it out yourself.
		 *
		 * ```tsx
		 * const Radio = form.component({ name: "radio" });
		 *
		 * <Radio.Label />
		 * <Radio.Control />
		 * ```
		 *
		 * @template N Type of the form field name
		 * @param props Field component props
		 * @returns The field's parts
		 */
		readonly component: <N extends ShapeUtil.Name<Shape>>(
			props: { name: N } & Field.Component.Props<Shape>,
		) => Field.Component<Shape[N]>;

		/** What was wrong with a refused submission, `undefined` without one */
		readonly issues: Schema.Issue.List | undefined;

		/**
		 * The values the fields show: the initial ones, under what a refused
		 * submission sent
		 */
		readonly values: Field.Value.Map<Shape> | undefined;
	};
}

/** Reading submitted controls and reporting missing values. */
class Input {
	/** Default message for a required field */
	static readonly required = "Required field";

	/** Default message for a choice that is not one of the options */
	static readonly choose = "Select an option";

	/**
	 * @param value Form data entry
	 * @returns `true` for a file a person chose, a browser sends an empty one otherwise
	 */
	static chosenFile(value: FormDataEntryValue | null): value is File {
		return value instanceof File && (value.name !== "" || value.size > 0);
	}

	/**
	 * @param data Form data
	 * @param name HTML name attribute
	 * @returns Every value of the name, or `undefined` when there is none
	 */
	static readMany(data: Entries, name: string) {
		const value = data.getAll(name);

		return value.length ? value : undefined;
	}
}

/**
 * What a form was sent, by field: a list's cells by their row, so each is
 * found once as it arrives, and not again for every field that reads.
 */
class Entries {
	/** A name's value, or its values when it was sent more than once */
	readonly #values = new Map<
		string,
		FormDataEntryValue | FormDataEntryValue[]
	>();

	/** Rows of each list, by place, whose names are its cells' keys */
	#rows: Map<string, Map<number, Entries>> | undefined;

	/**
	 * @param name Form data name
	 * @param value Its value, after those it has
	 */
	append(name: string, value: FormDataEntryValue) {
		const current = this.#values.get(name);

		if (current === undefined) this.#values.set(name, value);
		else if (Array.isArray(current)) current.push(value);
		else this.#values.set(name, [current, value]);
	}

	/**
	 * @param name Form data name
	 * @returns Its first value, or `null`
	 */
	get(name: string) {
		const value = this.#values.get(name) ?? null;

		return Array.isArray(value) ? value[0]! : value;
	}

	/**
	 * @param name Form data name
	 * @returns Each of its values
	 */
	getAll(name: string) {
		const value = this.#values.get(name);

		return Array.isArray(value) ? value : value === undefined ? [] : [value];
	}

	/**
	 * @param name Form data name
	 * @returns `true` when it has a value
	 */
	has(name: string) {
		return this.#values.has(name);
	}

	/**
	 * @param list Name of a list
	 * @param place Place of a row
	 * @returns The row, made if it is new
	 */
	row(list: string, place: number) {
		let rows = (this.#rows ??= new Map()).get(list);
		if (!rows) this.#rows.set(list, (rows = new Map()));

		let row = rows.get(place);
		if (!row) rows.set(place, (row = new Entries()));

		return row;
	}

	/**
	 * @param list Name of a list
	 * @returns Its rows by place, `undefined` when none was sent
	 */
	rows(list: string) {
		return this.#rows?.get(list);
	}
}

/**
 * Represents a form field with parsing logic and rendering metadata.
 *
 * @template Output Output type of the field
 * @template Tag Tag name
 * @template Type Input type
 * @template Values Persisted field value type
 * @template Stream If the field should be streamed as a part
 * @template Item What each item of a list is
 */
class FieldSchema<
	Output = unknown,
	Tag extends Field.Tag = "input",
	Type extends Field.Type = Field.Type,
	Values extends Field.Options | undefined = undefined,
	Stream extends boolean | undefined = undefined,
	Item extends Field.Item | undefined = undefined,
> extends Schema<Output> {
	/** Read the value from form data */
	readonly #read: Field.Read;

	/** Field type */
	readonly type: Type;

	// tag and options are public so emitted .d.ts preserves
	// field discriminants for correct types
	/** Field tag */
	readonly tag: Tag;

	/** Choices of a select, radio, or checkbox group */
	readonly options: Values;

	/** What each item of a list is: a field, or fields by name */
	readonly item: Item;

	/** Maximum expected multipart part count for this field name. */
	readonly parts: number;

	/** If the field should be streamed as a part */
	readonly streaming: Stream | undefined;

	/** Field options */
	readonly #config: Field.Config<Values, Tag>;

	/** If the control can't be left empty, found on first render */
	#requires?: boolean;

	/** What the control checks as the schema does, found on first render */
	#constraints?: Readonly<Record<string, string | number>>;

	/**
	 * Create a new field.
	 *
	 * @param config Field options
	 * @param schema How to validate the input
	 * @param read How to read the form data
	 * @param parts Maximum expected multipart parts for this field
	 * @param stream If this field should be streamed as a multipart part
	 */
	constructor(
		config: Field.Config<Values, Tag>,
		schema: Schema<Output> | Schema.Def,
		// default to a single value, treating blank as missing
		read: Field.Read = (data, name) => data.get(name) || undefined,
		parts = 1,
		stream?: Stream,
	) {
		super(schema instanceof Schema ? schema.def : schema);

		this.#config = config;
		this.tag = (config.tag ?? "input") as Tag;
		this.options = config.options as Values;
		this.item = config.item as Item;
		this.#read = read;
		this.type = config.props?.type as Type;
		// a list takes as many rows as its `max()`, or the most any list
		// does, so a request cannot send rows without end. A cell that takes
		// any number of values would multiply that, so the most rows count
		// one part a cell
		const { item } = this;
		if (item) {
			const cells = item instanceof FieldSchema ? [item] : Object.values(item);
			this.parts = Math.min(
				Math.min(this.#most(), FieldSchema.rows) *
					cells.reduce((sum, cell) => sum + cell.parts, 0),
				FieldSchema.rows * cells.length,
			);
		} else this.parts = parts;
		this.streaming = stream;
	}

	/**
	 * @returns `true` when the control can't be left empty
	 */
	#required() {
		return (this.#requires ??=
			// a lone checkbox reads as false, and `required` on each box of a
			// group would make every box required
			this.type !== "checkbox" &&
			this.type !== "hidden" &&
			Boolean(this.parse(this.#read(new Entries(), "")).issues));
	}

	/** Inputs whose value is text a person types */
	static readonly #typed = new Set<unknown>([
		"text",
		"search",
		"tel",
		"email",
		"url",
		"password",
	]);

	/**
	 * @returns The attributes that have the browser check what the schema
	 * does, so a person is told before the form is sent: a length, a range, a
	 * pattern. A check made after the value is changed, as by `transform()`,
	 * is of another value than the control's, and is left to the server.
	 */
	#constrain() {
		if (this.#constraints) return this.#constraints;

		const attributes: Record<string, string | number> = {};
		let checks: Schema.Check[] = [];
		let def: Schema.Def = this.def;

		while ("inner" in def) {
			if (def.type === "check") checks.push(def.check);
			else if (
				def.type === "transform" ||
				def.type === "json" ||
				def.type === "pipe"
			)
				checks = [];
			def = def.inner.def;
		}

		const input = this.tag === "input";
		const typed =
			this.tag === "textarea" || (input && FieldSchema.#typed.has(this.type));
		const picked =
			input && Object.hasOwn(FieldSchema.#formats, this.type as string);
		const numeric = input && (this.type === "number" || this.type === "range");
		/** Keeps the stricter of two bounds */
		const bound = <V extends string | number>(
			name: string,
			value: V,
			stricter: (current: V) => boolean,
		) => {
			const current = attributes[name] as V | undefined;
			if (current === undefined || stricter(current)) attributes[name] = value;
		};

		// innermost first, so the attributes are in the order they were written
		for (const check of checks.reverse()) {
			if (check.name === "pattern") {
				// a textarea has no pattern of its own
				if (def.type === "string" && typed && input) {
					attributes.pattern = check.source;
					// what the value must be, which a browser shows with its own
					// words for a mismatch: what people already read under the control
					const shown = this.#shown();
					if (shown) attributes.title = shown;
				}
				continue;
			}
			if (check.name !== "min" && check.name !== "max") continue;

			const min = check.name === "min";
			const { value } = check;

			if (typeof value === "string") {
				if (def.type === "string" && picked)
					bound(check.name, value, (current) =>
						min ? value > current : value < current,
					);
			} else if (typeof value === "number") {
				if (def.type === "number" && numeric)
					bound(check.name, value, (current) =>
						min ? value > current : value < current,
					);
				else if (def.type === "string" && typed) {
					// a browser counts UTF-16 code units, where the schema counts
					// characters, so one outside the basic plane is two to it
					const length = min ? Math.ceil(value) : Math.floor(value);
					// `required` already asks for one character
					if (!min || length > 1)
						bound(`${check.name}length`, length, (current) =>
							min ? length > current : length < current,
						);
				}
			}
		}

		if (def.type === "number" && numeric) {
			const steps = checks.flatMap((check) =>
				check.name === "step" ? [check.value] : [],
			);
			const [step] = steps;
			const from = attributes.min;

			if (step !== undefined)
				// a browser counts steps from the control's `min`, where the schema
				// counts them from zero, so a range that starts between steps, or
				// more than one step, is left to the server
				attributes.step =
					steps.length === 1 &&
					(typeof from !== "number" || Validation.multiple(from, step))
						? step
						: "any";
			// a number input takes whole numbers unless it is told otherwise
			else if (!checks.some((check) => check.name === "int"))
				attributes.step = "any";
		}

		return (this.#constraints = attributes);
	}

	/** How each picker writes its value, a sentence so it reads alone too */
	static readonly #formats: Record<string, string | undefined> = {
		date: "Date as YYYY-MM-DD.",
		"datetime-local": "Date and time as YYYY-MM-DDTHH:mm.",
		month: "Month as YYYY-MM.",
		week: "Week as YYYY-Www, such as 2026-W46.",
		time: "Time as HH:mm.",
		color: "Color as #rrggbb.",
	};

	/**
	 * @internal The label people read, which names a terse field such as
	 * `dob`, and an unchecked box's default
	 * @param io Side of the description
	 * @returns Keywords added to the property's JSON Schema
	 */
	override [Validation.annotate](io: "input" | "output") {
		const { label } = this.#config;
		const { description } = this;
		// what a browser's picker sends, which a string alone does not say
		const format = FieldSchema.#formats[this.type as string];
		// what people call a choice, where it is not its value
		const named = Object.entries(this.#config.labels ?? {})
			.filter(([value, label]) => label !== value)
			.map(([value, label]) => `${value} (${label})`)
			.join(", ");
		// a picker's bounds, which JSON Schema has no keyword for
		const { min, max } = format ? this.#constrain() : {};
		// as `accept()` wrote them for the picker
		const accepted =
			this.type === "file"
				? (
						this.#config.props as { accept?: string } | undefined
					)?.accept?.split(",")
				: undefined;
		const described = Prose.join(
			description,
			format,
			min !== undefined ? `No earlier than ${min}.` : undefined,
			max !== undefined ? `No later than ${max}.` : undefined,
			accepted && `Accepts ${FieldSchema.#any(accepted)}.`,
			named && `Choices: ${named}.`,
		);

		return {
			...(label && { title: label }),
			...(described && { description: described }),
			...(this.type === "date" && { format: "date" }),
			// a browser leaves an unchecked box out and it reads as false, so
			// input, such as an agent's, may leave it out too
			...(io === "input" &&
				this.type === "checkbox" &&
				!this.options && { default: false }),
		};
	}

	/**
	 * @param field Field instance
	 * @param data Form data source
	 * @param name HTML name attribute
	 * @returns Raw field input
	 */
	static read(field: Field.Any, data: Entries, name: string) {
		return field.#read(data, name);
	}

	/**
	 * @param field Field
	 * @param data A form's data
	 * @param name The field's name
	 * @returns `true` when the form sent the field. A browser sends nothing
	 * for a box that is not ticked or a choice not made, so those are always
	 * sent: empty is their value.
	 */
	static sent(field: Field.Any, data: Entries, name: string) {
		if (
			field.type === "checkbox" ||
			field.type === "radio" ||
			(field.tag === "select" && field.#config.props?.multiple)
		)
			return true;

		return field.item ? data.rows(name) !== undefined : data.has(name);
	}

	/**
	 * @param item What each item of the list is
	 * @param list The list's name
	 * @param name Form data name
	 * @returns The place of the item the name is a cell of, and the cell's key,
	 * such as `[2, "amount"]` for `ingredients.2.amount`, or `[2, ""]` for
	 * `steps.2` of a list of one field, `undefined` for any other name
	 */
	static cell(
		item: Field.Item,
		list: string,
		name: string,
	): [place: number, key: string] | undefined {
		const start = list.length + 1;
		// its other names are most often another field's
		if (name.charCodeAt(list.length) !== 46 || !name.startsWith(list)) return;

		// a place is 0, or up to nine digits that do not start with it
		let place = 0;
		let end = start;
		for (; end < start + 9; end++) {
			const digit = name.charCodeAt(end) - 48;
			if (!(digit >= 0 && digit <= 9)) break;
			place = place * 10 + digit;
			if (!place) {
				end++;
				break;
			}
		}
		if (end === start) return;

		if (item instanceof FieldSchema)
			return end === name.length ? [place, ""] : undefined;

		if (name.charCodeAt(end) !== 46) return;
		const key = name.slice(end + 1);

		return key && Object.hasOwn(item, key) ? [place, key] : undefined;
	}

	/**
	 * @param item What each item of the list is
	 * @returns How the list reads its items, in the order of their places. An
	 * item left empty is left out, so a person clears a row to remove it.
	 */
	static items(item: Field.Item): Field.Read {
		const filled = (value: Field.Input) =>
			value !== undefined && value !== false;
		const cells = item instanceof FieldSchema ? [] : Object.entries(item);

		return (all, name) => {
			const rows = all.rows(name);
			if (!rows) return;

			const items: Field.Input.Cell[] | Record<string, Field.Input.Cell>[] = [];
			for (const [, data] of [...rows].sort(([a], [b]) => a - b)) {
				if (item instanceof FieldSchema) {
					const value = item.#read(data, "") as Field.Input.Cell;
					if (filled(value)) (items as Field.Input.Cell[]).push(value);
					continue;
				}

				const row: Record<string, Field.Input.Cell> = {};
				let any = false;
				for (const [key, cell] of cells) {
					const value = cell.#read(data, key) as Field.Input.Cell;
					// a hidden cell, such as a row's ID, is sent with an empty row too
					if (cell.type !== "hidden" && filled(value)) any = true;
					Validation.own(row, key, value);
				}
				if (any) (items as Record<string, Field.Input.Cell>[]).push(row);
			}

			return items.length ? items : undefined;
		};
	}

	/**
	 * Stream this field as a multipart request `Part`.
	 *
	 * @returns Part field
	 */
	stream(): Field.Instance<Output, Tag, Type, Values, true, Item> {
		return this.#copy({ stream: true });
	}

	/**
	 * Name the field. People read it as the control's label, or a group's
	 * legend, and agents as the field's `title`. Without one it is the field's
	 * name.
	 *
	 * ```ts
	 * Field.email().label("Email address");
	 * ```
	 *
	 * @param text Label
	 * @returns Field with the label
	 */
	label(text: string): Field.Instance<Output, Tag, Type, Values, Stream, Item> {
		return this.#with({ label: text });
	}

	/**
	 * What people read under the control, in place of the field's
	 * description. Use it when what `describe()` says is written for an agent
	 * to be complete, and a person needs fewer words. Agents still read the
	 * description. An empty hint shows people nothing.
	 *
	 * ```ts
	 * Field.number()
	 * 	.describe("Weight in grams for cups and spoons. Empty for counts and liquids.")
	 * 	.hint("For cups and spoons");
	 * ```
	 *
	 * @param text Hint
	 * @returns Field with the hint
	 */
	hint(text: string): Field.Instance<Output, Tag, Type, Values, Stream, Item> {
		return this.#with({ hint: text });
	}

	/**
	 * @returns What people read under the control: the field's hint, or its
	 * description
	 */
	#shown() {
		return this.#config.hint ?? this.description;
	}

	/**
	 * What to say when a user already has the value, for a value no two users
	 * share and anyone may see, such as a username. Registration checks it
	 * before the passkey prompt and shows `message` on the field. Leave it off
	 * a private value, such as an email, so a conflict does not reveal who has
	 * an account. The unique constraint itself is the table's, in a migration.
	 *
	 * ```ts
	 * Field.text().taken("Someone already has this username");
	 * ```
	 *
	 * @template U Input type, one people read: not a password or file
	 * @param message What to show when a user already has the value
	 * @returns Field with the message
	 */
	taken<
		U extends (Tag extends "input" ? Exclude<Type, "password" | "file"> : Type),
	>(
		this: Field.Instance<Output, Tag, U, Values, Stream, Item>,
		message: string,
	): Field.Instance<Output, Tag, U, Values, Stream, Item>;
	taken(message: string) {
		return this.#with({ taken: message });
	}

	/** @internal The message `taken()` set */
	get [FormState.taken]() {
		return this.#config.taken;
	}

	/**
	 * Attributes for the field's control wherever it renders, such as a
	 * placeholder. Those for one form are passed when it renders.
	 *
	 * ```ts
	 * Field.email().control({ placeholder: "name@example.com" });
	 * ```
	 *
	 * @param attributes Attributes of the control's element
	 * @returns Field with the attributes
	 */
	control(
		attributes: Tag extends "select"
			? Field.Props.Select
			: Tag extends "textarea"
				? Field.Props.Textarea
				: Tag extends "fieldset"
					? // a list has no control of its own, each of its fields has one
						Field.Props.List
					: // the field is its type, and what it checks is the schema's:
						// `accept()` and `pattern()` are also checked on the server
						Field.Props.Input & {
							readonly type?: never;
							readonly accept?: never;
							readonly pattern?: never;
						} & (Type extends "number" | "range"
								? // `step()` is also checked on the server
									{ readonly step?: never }
								: unknown),
	): Field.Instance<Output, Tag, Type, Values, Stream, Item> {
		return this.#with({ props: { ...this.#config.props, ...attributes } });
	}

	/**
	 * @param types Media types
	 * @returns The types as a person reads a choice of them
	 */
	static #any(types: readonly string[]) {
		return new Intl.ListFormat("en", { type: "disjunction" }).format(types);
	}

	/**
	 * The types of file the field takes: media types, where `image/*` is any
	 * image. The picker offers them, the server refuses any other, also a file
	 * that does not say its type, and agents read them in the tool's
	 * description.
	 *
	 * The type is the one the sender gives, so serve a file back with the type
	 * that was checked. `image/*` includes SVG, a document that can run
	 * scripts: name the types instead when people open each other's files.
	 *
	 * ```ts
	 * Field.file().accept(["image/jpeg", "image/png", "image/webp"]);
	 * ```
	 *
	 * @param types Media types the field takes
	 * @param message Issue message for a file of another type
	 * @returns Field that takes only those types
	 */
	accept(
		this: Field.Instance<File, "input", "file", Values, Stream>,
		types: readonly [Field.Accept, ...Field.Accept[]],
		message?: string,
	): Field.Instance<File, "input", "file", Values, Stream>;
	// the overload above is its type
	accept(types: readonly string[], message?: string): any {
		const accepted = types.map((type) => type.toLowerCase());
		const refined = (this as FieldSchema<any, any, any, any, any, any>).refine(
			(file: File) => {
				// without any parameters, such as a charset
				const type = file.type.split(";", 1)[0]!.trim().toLowerCase();

				return accepted.some((one) =>
					one.endsWith("/*") ? type.startsWith(one.slice(0, -1)) : type === one,
				);
			},
			message ?? `Expected a file of type ${FieldSchema.#any(accepted)}`,
		) as FieldSchema<any, any, any, any, any, any>;

		return refined.#with({
			props: { ...refined.#config.props, accept: accepted.join(",") },
		});
	}

	/**
	 * @param changes What to change
	 * @returns The same field with them
	 */
	#with(changes: Pick<Field.Config, "label" | "hint" | "taken" | "props">) {
		return this.#copy({ config: { ...this.#config, ...changes } });
	}

	/**
	 * @template O Output type of the copy
	 * @template S If the copy streams as a part
	 * @param changes What the copy changes, the rest is this field's
	 * @returns A copy of this field
	 */
	#copy<O = Output, S extends boolean | undefined = Stream>({
		config = this.#config,
		def = this.def,
		stream = this.streaming as S,
	}: {
		config?: Field.Config<Values, Tag>;
		def?: Schema.Def;
		stream?: S;
	}) {
		return new FieldSchema<O, Tag, Type, Values, S, Item>(
			config,
			def,
			this.#read,
			this.parts,
			stream,
		);
	}

	/**
	 * Take more than one value: files, or options of a select. The value is
	 * an array, required to have one unless the field is made optional after.
	 *
	 * ```ts
	 * Field.file().multiple();
	 * Field.select(["red", "green", "blue"]).multiple();
	 * ```
	 *
	 * @returns Field whose value is an array
	 */
	multiple(
		this: Field.Instance<File, "input", "file", Values, Stream>,
	): Field.Instance<File[], "input", "file", Values, Stream>;
	multiple<V extends string>(
		this: Field.Instance<V, "select", Type, readonly [V, ...V[]], Stream>,
	): Field.Instance<V[], "select", Type, readonly [V, ...V[]], Stream>;
	// the overloads above are its types
	multiple(): any {
		const file = this.type === "file";
		const { description, ...def } = this.def;
		// each value is checked as this field checks one, and a description
		// given before describes the field, not each value
		const array = Schema.array(
			description === undefined ? this : this.#copy({ def }),
			file ? Input.required : Input.choose,
		);

		return new FieldSchema(
			{ ...this.#config, props: { ...this.#config.props, multiple: true } },
			description === undefined ? array : { ...array.def, description },
			file
				? (data, name) => {
						const files = data.getAll(name).filter(Input.chosenFile);
						return files.length ? files : undefined;
					}
				: Input.readMany,
			file ? FieldSchema.rows : this.options!.length || FieldSchema.rows,
			this.streaming,
		);
	}

	/**
	 * Take a textarea's lines as a list of text, such as steps or tags. People
	 * write one on each line, and agents send an array. Empty lines are left
	 * out, each line is checked as this field checks its text, and the list
	 * needs one line unless the field is made optional after.
	 *
	 * ```ts
	 * Field.textarea().lines(); // "Chop\nFry" and ["Chop", "Fry"] are ["Chop", "Fry"]
	 * Field.textarea().max(80).lines(); // each line at most 80 characters
	 * ```
	 *
	 * @returns Textarea field whose value is its lines
	 */
	lines(
		this: Field.Instance<string, "textarea", Type, Values, Stream>,
	): Field.Instance<string[], "textarea", Type, Values, Stream>;
	// the overload above is its type
	lines(): any {
		const { description, ...def } = this.def;
		// a description given before describes the field, not each line
		const array = Schema.array(
			description === undefined ? this : this.#copy({ def }),
			Input.required,
		);

		return new FieldSchema(
			this.#config,
			description === undefined ? array : { ...array.def, description },
			(data, name) => {
				// a person's one value is split, an agent's array has one each
				const lines = data
					.getAll(name)
					.flatMap((value) =>
						typeof value === "string" ? value.split(/\r?\n/) : [],
					)
					.map((line) => line.trim())
					.filter(Boolean);

				return lines.length ? lines : undefined;
			},
			FieldSchema.rows,
			this.streaming,
		);
	}

	/**
	 * Derive a new Field from the current instance type.
	 *
	 * @template O Output type of the new Field
	 * @param def Definition of the new Field
	 * @returns New `Field` instance
	 */
	protected override derive<O>(
		def: Schema.Def,
	): Field.Instance<O, Tag, Type, Values, Stream, Item> {
		return this.#copy<O>({ def });
	}

	/**
	 * @param given Options given as the form renders
	 * @returns The field's own choices, those given for a field made from a
	 * schema, or `undefined` for a field without choices
	 */
	#options(given: Field.Component.Props<Field.Shape>["options"]) {
		const { options } = this;
		return (
			options &&
			(options.length
				? options
				: Array.isArray(given)
					? (given as readonly string[])
					: Object.keys(given ?? {}))
		);
	}

	/**
	 * @param given Options given as the form renders
	 * @returns What people call each choice: the field's own labels, or those
	 * given with the options of a field made from a schema
	 */
	#labels(given: Field.Component.Props<Field.Shape>["options"]) {
		const labels =
			this.#config.labels ??
			(this.options?.length || Array.isArray(given)
				? undefined
				: (given as Readonly<Record<string, JSX.Element>> | undefined));

		// own labels only, so a value such as "constructor" is itself
		return (value: string): JSX.Element =>
			labels && Object.hasOwn(labels, value) ? labels[value] : value;
	}

	/**
	 * @template S Form shape type
	 * @param props Field control props
	 * @param named What people know the field as, its name by default, such as
	 * a list's column for one of its cells
	 * @param described ID that describes the control: `true` for its own
	 * description, a string for another's, such as a table's for its column
	 * @returns Field component with sub-components
	 */
	[FormState.component]<S extends Field.Shape>(
		props: Field.Component.Props<S, false>,
		named?: string,
		described?: boolean | string,
	): Field.Component<this>;
	[FormState.component]<S extends Field.Shape>(
		{ state, options: given, ...props }: Field.Component.Props<S, false>,
		// what a list calls its cell, which is named by its place
		named: string = props.name,
		// if the control is read with its description. A row laid out by
		// hand, such as in a table, seldom renders each cell's, and the
		// default table has one for the column, whose ID this is
		described: boolean | string = true,
	): unknown {
		const options = this.#options(given);
		const text = this.#labels(given);
		const value = state?.values?.[props.name];
		const issue = state?.issues?.find(
			(i) =>
				i.path[0] === props.name &&
				// a list's own, each of its cells shows its own
				(!this.item || i.path.length === 1),
		);
		// what its elements' IDs start with: the field's name, after the
		// form's scope when a page has more than one form
		const dom = (state?.scope ?? "") + props.name;
		const issueId = issue && `${dom}-issue`;
		const hidden = this.type === "hidden";
		const { label = named } = this.#config;
		const description = this.#shown();
		const descriptionId =
			description && !hidden ? `${dom}-description` : undefined;
		// what an agent in the browser reads the argument as. It reads a
		// control's label by itself, so this is for what a label does not
		// say: the field's description, never its hint, and a list's cell,
		// which is named by its column's heading and has no label
		const titled =
			this.#config.label ??
			// its key in a list, not a row's number or the field's own name
			(named === props.name || /^\d+$/.test(named) ? undefined : named);
		const told =
			typeof titled === "string"
				? this.description
					? `${titled}: ${this.description}`
					: titled
				: this.description;
		const control = {
			id: hidden ? undefined : dom,
			required: this.#required(),
			// a hidden control takes no focus and is read by nobody: what is
			// wrong with it is shown by its issue alone
			autofocus: !hidden && issue && state?.issues?.[0] === issue,
			"aria-invalid": !hidden && issue && "true",
			// a control with a label and nothing more to say needs none
			toolparamdescription:
				!hidden && (this.description || named !== props.name)
					? told
					: undefined,
			// read with the control: its description, then what is wrong with it
			"aria-describedby":
				(!hidden &&
					[described === true ? descriptionId : described, issueId]
						.filter(Boolean)
						.join(" ")) ||
				undefined,
			...this.#constrain(),
			...this.#config.props,
			...props,
		};

		/**
		 * @param option Option value
		 * @returns `true` when the value has the option
		 */
		const chosen = (option: string) =>
			Array.isArray(value)
				? (value as readonly unknown[]).includes(option) // checkboxes and multiselect
				: value === option; // radio and select

		const Description = (data: Field.Component.Description = {}) =>
			descriptionId && // render nothing without a description
			jsx("p", {
				id: descriptionId,
				children: description,
				"data-description": true,
				...data,
			});

		const Issue = (data: Field.Component.Issue = {}) =>
			issue && // render nothing if no issue
			jsx("p", {
				id: issueId,
				children: issue.message,
				"data-issue": state!.issues!.indexOf(issue), // issue index starting from 0
				...data,
			});

		if (this.item) {
			const cells = () => this.#cells({ state, options: given, ...props });
			let built: unknown[] | undefined;
			// a list has no control of its own, so what is passed to it, such
			// as a class, is its fieldset's
			const { name: _, rows: __, ...attributes } = props;

			return {
				Description,
				Issue,
				Root: (data: Field.Component.Root.Group = {}) =>
					jsx("fieldset", { ...attributes, ...data }),
				Legend: (data: Field.Component.Legend = {}) =>
					jsx("legend", { children: label, ...data }),
				// built when read, the default layout renders each cell itself
				get rows() {
					return (built ??= cells().map((row) =>
						Array.isArray(row)
							? row[0][FormState.component](row[1], row[2], false)
							: Object.fromEntries(
									Object.entries(row).map(([key, cell]) => [
										key,
										cell[0][FormState.component](cell[1], cell[2], false),
									]),
								),
					));
				},
			};
		}

		if (options && this.tag !== "select") {
			// radio/checkboxes
			// make multiple ids for the group so all don't have the same id
			const groupId = (value: string) => `${dom}-${value}`.toLowerCase();

			// a group's own attributes, such as a class, are its fieldset's,
			// as a list's are. Each box has those `control()` set, and if it
			// is required
			const {
				name,
				required = this.#required(),
				placeholder: _,
				...attributes
			} = props;
			const box = {
				id: undefined as string | undefined,
				required,
				autofocus: control.autofocus,
				"aria-invalid": control["aria-invalid"],
				"aria-describedby": control["aria-describedby"],
				...this.#config.props,
				name,
			};

			const Control = (
				data: Field.Component.Control.Group<"input", Field.Options>,
			) =>
				jsx(this.tag, {
					...box,
					id: groupId(data.value),
					// autofocus only the first input in the group
					autofocus: control.autofocus && data.value === options[0],
					checked: chosen(data.value),
					...data,
				});

			const Label = ({
				value,
				...rest
			}: Field.Component.Label.Group<Field.Options>) =>
				jsx("label", { for: groupId(value), children: text(value), ...rest });

			return {
				Description,
				Issue,
				Label,
				Control,
				Root: (data: Field.Component.Root = {}) =>
					jsx("fieldset", {
						// an agent in the browser reads a group's description from
						// its fieldset, not from its legend or its boxes
						toolparamdescription: told,
						...attributes,
						...data,
					}),
				Option: ({
					value,
					...rest
				}: Field.Component.Option.Input<Field.Options>) =>
					jsx("div", {
						children: [Control({ value }), Label({ value })],
						...rest,
					}),
				Legend: (data: Field.Component.Legend = {}) =>
					jsx("legend", { children: label, ...data }),
				options,
			};
		}

		return {
			Description,
			Issue,
			props: {
				id: control.id,
				name: control.name,
				required: control.required,
				autofocus: control.autofocus || undefined,
				"aria-invalid": control["aria-invalid"] || undefined,
				"aria-describedby": control["aria-describedby"],
				toolparamdescription: control.toolparamdescription,
			},
			Root: (data: Field.Component.Root = {}) =>
				hidden ? Fragment(data) : jsx("div", data),
			Label: (data: Field.Component.Label = {}) =>
				!hidden && jsx("label", { for: control.id, children: label, ...data }),
			Control: (data?: Field.Component.Control<Tag>) => {
				const attrs = { ...control, ...data };
				// a select has none: it is the text of its empty choice
				if (this.tag === "select")
					delete (attrs as { placeholder?: unknown }).placeholder;

				if (value !== undefined) {
					if (this.tag === "textarea") {
						// each of its `lines()` on its own line
						attrs.children = Array.isArray(value) ? value.join("\n") : value;
					} else if (this.tag === "input") {
						if (this.type === "checkbox") {
							attrs.checked = value;
						} else {
							attrs.value = value;
						}
					}
				}

				return jsx(this.tag, attrs);
			},
			Option:
				// select
				options &&
				((data: Field.Component.Option<Field.Options>) =>
					jsx("option", {
						children: text(data.value),
						selected: chosen(data.value),
						...data,
					})),
			options,
		};
	}

	/**
	 * @template S Form shape type
	 * @param props Field control props including `name` of the field to render
	 * @param named What people know the field as, its name by default
	 * @returns Component that renders the HTML field with default structure
	 */
	[FormState.render]<S extends Field.Shape>(
		props: Field.Component.Props<S, false>,
		named?: string,
	): JSX.Element {
		const { item } = this;
		// a list of several fields is a table, a column for each
		if (item && !(item instanceof FieldSchema)) return this.#table(props, item);

		const c = this[FormState.component](props, named) as unknown as Parts;

		return c.Root({
			children: [
				item
					? // a list of one field, a group with a legend, a row for each.
						// its description is before the rows it explains, which
						// may be many
						[
							c.Legend(),
							c.Description(),
							this.#cells(props).map((row) => {
								const [field, cell, named] = row as Placed;
								return field[FormState.render](cell, named);
							}),
						]
					: this.#grouped(props)
						? // before the options it explains, as a list's is
							[c.Legend(), c.Description(), this.#body(c, props)]
						: [c.Label(), this.#body(c, props), c.Description()],
				c.Issue(),
			],
		});
	}

	/**
	 * @template S Form shape type
	 * @param props Field control props
	 * @returns `true` for a radio or checkbox group
	 */
	#grouped<S extends Field.Shape>(props: Field.Component.Props<S, false>) {
		return Boolean(this.#options(props.options)) && this.tag !== "select";
	}

	/**
	 * @template S Form shape type
	 * @param c The field's parts
	 * @param props Field control props
	 * @returns The field's control: a group's boxes each with its label, or
	 * one control, a select with its options
	 */
	#body<S extends Field.Shape>(
		c: Parts,
		props: Field.Component.Props<S, false>,
	) {
		const options = this.#options(props.options);
		if (!options) return c.Control();

		if (this.tag !== "select")
			return options.map((value) =>
				jsx("div", { children: [c.Control({ value }), c.Label({ value })] }),
			);

		const placeholder = props.placeholder ?? this.#config.props?.placeholder;

		return c.Control({
			children: [
				// a browser chooses a select's first option, so one that may be
				// left empty, or that says what to choose, starts with an empty
				// choice
				(placeholder !== undefined || !(props.required ?? this.#required())) &&
					!this.#config.props?.multiple &&
					jsx("option", { value: "", children: placeholder }),
				options.map((value) => c.Option({ value })),
			],
		});
	}

	/**
	 * @template S Form shape type
	 * @param props The list's props
	 * @param item The fields of each item, by name
	 * @returns A list of several fields: a table with a column for each
	 * field, named in its heading and described once under the table, and a
	 * row for each item
	 */
	#table<S extends Field.Shape>(
		props: Field.Component.Props<S, false>,
		item: Readonly<Record<string, Field.Cell>>,
	) {
		const c = this[FormState.component](props) as unknown as Parts;
		const fields = Object.entries(item);
		const columns = fields.filter(([, field]) => field.type !== "hidden");
		const id = (key: string, part: string) =>
			`${props.state?.scope ?? ""}${props.name}.${key}-${part}`;

		return c.Root({
			children: [
				c.Legend(),
				c.Description(),
				// an element of its own, so a wide table can scroll alone and the
				// text around it keeps the fieldset's width
				jsx("div", {
					children: jsx("table", {
						children: [
							jsx("thead", {
								children: jsx("tr", {
									children: columns.map(([key, field]) =>
										// only the label, which names each cell of the column
										jsx("th", {
											id: id(key, "label"),
											scope: "col",
											children: field.#config.label ?? key,
										}),
									),
								}),
							}),
							jsx("tbody", {
								children: this.#cells(props).map((cells) => {
									const row = cells as Readonly<Record<string, Placed>>;

									return jsx("tr", {
										children: columns.map(([key, field], column) => {
											const [, cell, named] = row[key]!;
											const group = field.#grouped(cell);
											const labelled = { "aria-labelledby": id(key, "label") };
											const parts = field[FormState.component](
												group ? cell : { ...cell, ...labelled },
												named,
												Boolean(field.#shown()) && id(key, "description"),
											) as unknown as Parts;
											const body = field.#body(parts, cell);

											return jsx("td", {
												children: [
													// a row's hidden values, such as its ID
													!column &&
														fields.map(
															([key, field]) =>
																field.type === "hidden" &&
																field[FormState.render](
																	row[key]![1],
																	row[key]![2],
																),
														),
													// a group is a fieldset here too, named by its
													// column's heading in place of a legend
													group
														? parts.Root({ ...labelled, children: body })
														: body,
													parts.Issue(),
												],
											});
										}),
									});
								}),
							}),
						],
					}),
				}),
				// what each column is, once under the table: a heading has no
				// room for it. Each cell of the column is read with its text
				columns.map(
					([key, field]) =>
						field.#shown() &&
						jsx("p", {
							"data-description": true,
							children: [
								jsx("span", { children: field.#config.label ?? key }),
								": ",
								jsx("span", {
									id: id(key, "description"),
									children: field.#shown(),
								}),
							],
						}),
				),
				c.Issue(),
			],
		});
	}

	/**
	 * The most values or rows a field without a `max()` takes in one request,
	 * so a request of many small parts is refused before they are read
	 */
	static readonly rows = 1000;

	/**
	 * @param field List field
	 * @returns The most items it shows from kept state: its `max()`, or
	 * the most any list takes
	 */
	static most(field: Field.Any) {
		return Math.min(field.#most(), FieldSchema.rows);
	}

	/**
	 * @returns The most items a list takes, set with `max()`
	 */
	#most() {
		let most = Infinity;

		for (let def: Schema.Def = this.def; "inner" in def; def = def.inner.def) {
			if (def.type === "check" && def.check.name === "max")
				most = Math.min(most, Math.floor(Number(def.check.value)));
		}

		return most;
	}

	/**
	 * @template S Form shape type
	 * @param props The list's props
	 * @returns Each row of the list: its filled items, then empty ones. A row is
	 * its cell, or its cells by name, each as the field, the props that render
	 * it, and what it is called.
	 */
	#cells<S extends Field.Shape>({
		state,
		rows,
		...props
	}: Field.Component.Props<S, false>) {
		const item = this.item as Field.Item;
		const { name } = props;
		// for this form, or wherever the list renders, set with `control()`
		const shown =
			rows ?? (this.#config.props as Field.Props.List | undefined)?.rows;
		const value = state?.values?.[name];
		const filled: unknown[] = Array.isArray(value) ? value : [];
		const values: Record<string, unknown> = {};

		filled.forEach((row, place) => {
			if (item instanceof FieldSchema) values[`${name}.${place}`] = row;
			else if (row && typeof row === "object")
				for (const key of Object.keys(item))
					values[`${name}.${place}.${key}`] = (row as Record<string, unknown>)[
						key
					];
		});

		// each cell finds its value and its issue by its own name
		const depth = item instanceof FieldSchema ? 2 : 3;
		const cells = {
			id: state?.id ?? "",
			// the form's own, so a row's controls are named as its other fields are
			...(state?.scope && { scope: state.scope }),
			values,
			issues: state?.issues?.map((issue) =>
				issue.path[0] === name && issue.path.length > 1
					? new Schema.Issue(
							issue.expected,
							[
								issue.path.slice(0, depth).join("."),
								...issue.path.slice(depth),
							],
							issue.message,
						)
					: issue,
			),
		} as unknown as Field.State;

		const cell = (field: Field.Cell, name: string, named: string) =>
			[
				field,
				// never required: a row left empty is left out. The list's own
				// attributes are its fieldset's, not each control's
				{ name, state: cells, options: props.options, required: false },
				named,
			] as const;

		return Array.from(
			{
				// every filled row, and one more unless told how many to show,
				// but no more empty rows than the list takes
				length: Math.max(
					filled.length,
					Math.min(
						shown === undefined ? filled.length + 1 : shown,
						this.#most(),
					),
				),
			},
			(_, place) =>
				item instanceof FieldSchema
					? cell(item, `${name}.${place}`, String(place + 1))
					: Object.fromEntries(
							Object.entries(item).map(([key, field]) => [
								key,
								cell(field, `${name}.${place}.${key}`, key),
							]),
						),
		);
	}

	/**
	 * @param field Field definition
	 * @param name The field's name
	 * @returns What people call the field: its label, or its name
	 */
	static named(field: Field.Any, name: string) {
		return field.#config.label ?? name;
	}
}

/** The parts of any kind of field, as its default layout uses them */
type Parts = {
	Root: (props?: Field.Component.Root) => JSX.Element;
	Legend: (props?: Field.Component.Legend) => JSX.Element;
	Label: (props?: { value?: string }) => JSX.Element;
	Control: (props?: { value?: string; children?: unknown }) => JSX.Element;
	Option: (props: Field.Component.Option<Field.Options>) => JSX.Element;
	Description: (props?: Field.Component.Description) => JSX.Element;
	Issue: (props?: Field.Component.Issue) => JSX.Element;
};

/** A cell of a list's row: its field, the props that render it, and its name */
type Placed = readonly [
	field: Field.Cell,
	props: Field.Component.Props<Field.Shape, false>,
	named: string,
];

/** Inspect a field and how it accepts its value. */
export class Fields {
	/**
	 * @param value Schema
	 * @returns `true` for a form field, such as a table column made with `Field`
	 */
	static is(value: unknown): value is Field.Any {
		return value instanceof FieldSchema;
	}

	/**
	 * @param field Form field
	 * @returns `true` for a field that parses its one value as JSON, such as
	 * `Field.textarea().json(schema)`, also when made optional
	 */
	static whole(field: Field.Any) {
		let def: Schema.Def | undefined = field.def;
		while (def && def.type !== "json")
			def = "inner" in def ? def.inner.def : undefined;
		return Boolean(def);
	}
}

/** Submit form values without a browser. */
export class Submission {
	/**
	 * A value as the field's controls send it: one entry for each control that
	 * sends something, a list's cells named by their row, as `ingredients.0.name`.
	 * Internal to ovr, for what sends a form without a browser.
	 *
	 * @param target The field the value is for, if there is one
	 * @param name Form data name
	 * @param value The value: an array for a list or a field of many values
	 * @yields Each entry's name and value, with the field it is for. A value is
	 * as given: text is the caller's to write, as a file is
	 */
	static *entries(
		target: Field.Any | undefined,
		name: string,
		value: unknown,
	): Generator<[name: string, value: unknown, field: Field.Any | undefined]> {
		const item = target?.item;

		if (item) {
			// each item's fields are named by its place, as a row's are
			let place = 0;
			for (const row of Array.isArray(value) ? value : []) {
				const at = `${name}.${place++}`;
				if (Fields.is(item)) yield* Submission.entries(item, at, row);
				else if (row && typeof row === "object")
					for (const key of Object.keys(item))
						yield* Submission.entries(
							item[key],
							`${at}.${key}`,
							(row as Record<string, unknown>)[key],
						);
			}
			return;
		}

		// a JSON field reads one value, so an array is sent whole, as its input
		// schema describes it
		if (target && Fields.whole(target) && value != null) {
			yield [name, JSON.stringify(value), target];
			return;
		}

		for (const one of Array.isArray(value) ? value : [value])
			// a control left empty, or a box left clear, sends nothing
			if (one != null && one !== false) yield [name, one, target];
	}

	/**
	 * @param value An entry's value that is not a file
	 * @returns The text a control sends for it: `on` for a ticked box
	 */
	static sent(value: unknown) {
		return value === true
			? "on"
			: typeof value === "object"
				? JSON.stringify(value)
				: String(value);
	}
}

export namespace Field {
	/** Fields by name, as a route's `fields` takes them. */
	export type Shape = Record<string, Field.Any>;

	/**
	 * A form's parts, as its `Form` gives them to a function child: the type
	 * of a prop that takes them to lay the fields out, whichever route's they
	 * are.
	 *
	 * @template S Form shape type
	 */
	export type Bound<S extends Shape> = Form.Bound<S>;

	/** A media type a file field takes, `image/*` for any of a kind */
	export type Accept = `${string}/${string}`;

	/**
	 * How each picker writes its value, which is how `min()` and `max()` take
	 * the earliest and latest one.
	 */
	export type Picked = {
		date: Schema.Day;
		"datetime-local": `${Schema.Day}T${number}:${number}`;
		month: `${number}-${number}`;
		week: `${number}-W${number}`;
		time: `${number}:${number}`;
	};

	/** Persisted form value, a list's is its items */
	export type Value = Value.Cell | Value.Cell[] | Record<string, Value.Cell>[];

	export namespace Value {
		/** Value of one control, or of a cell of a list */
		export type Cell = string | number | boolean | string[];

		/**
		 * Value map by field name.
		 *
		 * @template S Shape type
		 */
		export type Map<S extends Shape = Shape> = Partial<
			Record<ShapeUtil.Name<S>, Value>
		>;

		/**
		 * Initial values by field name, for example a record being edited.
		 * Values a field cannot render, such as dates and `null`, are skipped.
		 *
		 * @template S Shape type
		 */
		export type Initial<S extends Shape = Shape> = {
			readonly [K in ShapeUtil.Name<S>]?: unknown;
		};
	}

	/**
	 * Encoded form state.
	 *
	 * @template S Shape type to infer value keys from
	 */
	export interface State<S extends Shape = Shape> {
		/** Form id generated using the field names */
		readonly id: string;

		/** Non-empty list of validation issues */
		readonly issues?: Schema.Issue.List;

		/** Map of field names to possible values */
		readonly values?: Value.Map<S>;

		/**
		 * What the IDs of the form's elements start with, for a form that is
		 * not the first on its page, so two forms with a field of one name do
		 * not share an ID
		 */
		readonly scope?: string;
	}

	export namespace Parse {
		/**
		 * Field names that are not marked to stream as multipart parts.
		 *
		 * @template S Form shape
		 */
		type NonStreamNames<S extends Shape> = {
			[K in keyof S]-?: S[K] extends Field.Instance<
				any,
				any,
				any,
				any,
				infer P,
				any
			>
				? P extends true
					? never
					: K
				: never;
		}[keyof S];

		/**
		 * Parsed data shape with streamed `stream()` fields removed.
		 *
		 * @template S Form shape
		 */
		type NonStreamShape<S extends Shape> = Pick<S, NonStreamNames<S>>;

		/**
		 * Parsed form data output.
		 *
		 * @template S Form shape
		 */
		export type Data<S extends Shape> = Schema.Infer<NonStreamShape<S>>;

		/**
		 * The fields a request sets, `null` for one it clears.
		 *
		 * @template S Form shape
		 */
		export type Updates<S extends Shape> = {
			readonly [K in keyof Data<S>]?: Exclude<Data<S>[K], undefined> | null;
		};

		/**
		 * Form parse result.
		 *
		 * @template S Form shape
		 * @template M Extra invalid result metadata
		 * @template V Extra valid result metadata
		 */
		export type Result<
			S extends Shape,
			M extends object = {},
			V extends object = {},
		> = Schema.Parse.Result<
			Data<S>,
			Result.Invalid<M>,
			{
				/**
				 * What the request sets, to update a record with: each field
				 * it sent, `null` for one sent empty, and nothing for one it
				 * left out, which keeps its value. A form sends every field it
				 * has, and an agent only the ones to change.
				 */
				readonly updates: Updates<S>;

				/** Rest of the multipart parts to stream */
				readonly stream?: AsyncGenerator<Multipart.Part> | undefined;
			} & V
		>;

		/**
		 * Issue messages by field name.
		 *
		 * @template S Form shape
		 */
		export type Messages<S extends Shape> = {
			readonly [K in ShapeUtil.Name<S>]?: string;
		};

		export namespace Result {
			/**
			 * Invalid result metadata.
			 *
			 * @template M Extra invalid result metadata
			 */
			export type Invalid<M extends object = {}> = {
				/** Invalid parses do not expose remaining multipart parts */
				readonly stream?: never;
			} & M;
		}
	}

	/**
	 * Base options to create a Field.
	 *
	 * @template V Choices of a select, radio, or checkbox group
	 * @template T Tag name
	 */
	export interface Config<
		V extends Options | undefined = undefined,
		T extends Tag = Tag,
	> {
		/**
		 * Tag name.
		 *
		 * @default "input"
		 */
		readonly tag?: T;

		/** Choices of a select, radio, or checkbox group */
		readonly options?: V;

		/** What people call each choice, by its value */
		readonly labels?: Readonly<Record<string, string>> | undefined;

		/** What people call the field, set with `label()` */
		readonly label?: string;

		/** What people read in place of the description, set with `hint()` */
		readonly hint?: string;

		/** What registration says when a user already has the value, set with `taken()` */
		readonly taken?: string;

		/** What each item of a list is */
		readonly item?: Item;

		/** Field props */
		readonly props?: Props | undefined;
	}

	/**
	 * Raw field value before schema parsing.
	 *
	 * Single-value fields read one entry, multi-value fields read all entries,
	 * checkboxes read presence, and lists read each item's cells.
	 */
	export type Input = Input.Cell | Input.Cell[] | Record<string, Input.Cell>[];

	export namespace Input {
		/** Raw value of one field, or of a cell of a list */
		export type Cell =
			FormDataEntryValue | FormDataEntryValue[] | boolean | undefined;
	}

	/**
	 * @param data What the form was sent
	 * @param name HTML name attribute, or the key of a list's cell in its row
	 * @returns Resolved value read from the form data
	 */
	export type Read = (data: Entries, name: string) => Input;

	/** Form field tag name, a list is a `fieldset` of its items */
	export type Tag = "input" | "textarea" | "select" | "fieldset";

	/** A field of a list's item: any but another list or a streamed field */
	export type Cell = Instance<
		any,
		Exclude<Tag, "fieldset">,
		Type,
		Options | undefined
	>;

	/** What each item of a list is: a field, or fields by name */
	export type Item = Cell | Readonly<Record<string, Cell>>;

	export namespace Item {
		/**
		 * Parsed value of an item.
		 *
		 * @template I Item
		 */
		export type Output<I extends Item> =
			I extends Schema<infer O>
				? O
				: I extends Schema.Object.Shape
					? Util.Prettify<Schema.Infer<I>>
					: never;
	}

	/** `<input type=...>` */
	export type Type = JSX.IntrinsicElements["input"]["type"];

	/** Value type for select and radio options */
	export type Options = readonly [string, ...string[]];

	/**
	 * Fixed choices of a select, radio, or checkbox group: the values, or what
	 * people call each one by its value, such as `{ crockpot: "Slow cooker" }`.
	 *
	 * @template V Value type
	 */
	export type Choices<V extends string> =
		readonly [V, ...V[]] | Readonly<Record<V, string>>;

	/**
	 * Field instance type
	 *
	 * @template Output Parsed value
	 * @template Tag Element tag
	 * @template Type Input type
	 * @template Values Options of a select, radio, or checkbox group
	 * @template Stream Whether the field streams as a multipart part
	 * @template Item What each item of a list is
	 */
	export type Instance<
		Output = unknown,
		Tag extends Field.Tag = "input",
		Type extends Field.Type = Field.Type,
		Values extends Field.Options | undefined = undefined,
		Stream extends boolean | undefined = undefined,
		Item extends Field.Item | undefined = undefined,
	> = FieldSchema<Output, Tag, Type, Values, Stream, Item>;

	/** Any field - `<input type=...>` / `<select>` / `<textarea>` / a list */
	export type Any = Instance<
		any,
		Tag,
		Type,
		Options | undefined,
		boolean | undefined,
		Item | undefined
	>;

	/**
	 * Obtain the tag name of a field.
	 *
	 * @template F Field
	 */
	export type TagOf<F extends Any> =
		F extends Instance<any, infer T, Field.Type, Field.Options | undefined>
			? T
			: Tag;

	export namespace Component {
		/**
		 * Component props available to users to pass into the
		 * constructed `<Field />` component.
		 *
		 * @template S Form shape type
		 * @template I `false` within ovr, where the form's state is passed too
		 */
		export type Props<S extends Field.Shape, I extends boolean = true> = {
			/** Field name attribute */
			readonly name: ShapeUtil.Name<S>;

			/**
			 * Choices of a checkbox group, radio group, or select made from a
			 * schema, such as `Field.checkboxes(Schema.string().uuid())`, known
			 * as the form renders: the values, each shown as it is, or what
			 * people call each one by its value, such as `{ [recipe.id]:
			 * recipe.title }`. A label may be an element, such as an image
			 * with its `alt`.
			 */
			readonly options?:
				readonly string[] | Readonly<Record<string, JSX.Element>> | undefined;

			/**
			 * How many rows a list shows on this form, over what its
			 * `control({ rows })` set. Without either, a list shows its items and
			 * one empty row to add another. Every item is always shown, and no
			 * more rows than its `max()`.
			 */
			readonly rows?: number | undefined;
		} & Field.Props &
			(I extends true
				? unknown
				: {
						/** Form state */
						readonly state?: Field.State<S> | undefined;
					});

		/**
		 * What a field gives its control: spread on a control of your own,
		 * such as a `<select>` for a number, so the field's label,
		 * description, and issue name it.
		 */
		export type Attributes = {
			readonly id: string | undefined;
			readonly name: string;
			readonly required: boolean | undefined;
			readonly autofocus: boolean | undefined;
			readonly "aria-invalid": "true" | undefined;
			readonly "aria-describedby": string | undefined;
			readonly toolparamdescription: string | undefined;
		};

		/** Root element for the Field component */
		export type Root = JSX.IntrinsicElements["div"];

		export namespace Root {
			/** Root for input groups */
			export type Group = JSX.IntrinsicElements["fieldset"];
		}

		/** `<Field.Legend />` component props */
		export type Legend = JSX.IntrinsicElements["legend"];

		/** `<Field.Description />` component props */
		export type Description = JSX.IntrinsicElements["p"];

		/** `<Field.Issue />` component props */
		export type Issue = JSX.IntrinsicElements["p"];

		/**
		 * `<Field.Control />` component props
		 *
		 * @template T Tag name
		 */
		export type Control<T extends Tag> = T extends "textarea"
			? JSX.IntrinsicElements["textarea"]
			: T extends "select"
				? JSX.IntrinsicElements["select"]
				: JSX.IntrinsicElements["input"];

		export namespace Control {
			/**
			 * `<Field.Control />` component props for group input element.
			 *
			 * @template T Tag name
			 * @template V Option values
			 */
			export type Group<T extends Tag, V extends Options> = Control<T> & {
				readonly value: V[number];
			};
		}

		/** `<Field.Label />` component props */
		export type Label = JSX.IntrinsicElements["label"];

		export namespace Label {
			/**
			 * `<Field.Label />` component props for group input element.
			 *
			 * @template V Option values
			 */
			export type Group<V extends Options> = Label & {
				readonly value: V[number];
			};
		}

		/**
		 * `<Field.Option />` select component props
		 *
		 * @template V Options
		 */
		export type Option<V extends Options> = JSX.IntrinsicElements["option"] & {
			/** Option value */
			readonly value: V[number];
		};

		export namespace Option {
			/**
			 * `<Field.Option />` input group component props
			 *
			 * Wrapper for both the `<Label />` and `<Input />` components.
			 *
			 * @template V Options
			 */
			export type Input<V extends Options> = JSX.IntrinsicElements["div"] & {
				/** Option value */
				readonly value: V[number];
			};
		}
	}

	/**
	 * Base Field component object that contains sub-components,
	 * use for fine grained rendering control.
	 *
	 * @template F Field
	 */
	export type Component<F extends Any> = Readonly<
		{
			/**
			 * @param props Description props
			 * @returns Description paragraph, nothing when the field has no description
			 */
			Description: (props?: Component.Description) => JSX.Element;

			/**
			 * @param props Issue props
			 * @returns Issue container paragraph
			 */
			Issue: (props?: Component.Issue) => JSX.Element;
		} & (F extends { readonly tag: "fieldset"; readonly item: infer I }
			? // list
				{
					/**
					 * @param props Root props
					 * @returns Root container fieldset
					 */
					Root: (props?: Component.Root.Group) => JSX.Element;

					/**
					 * @param props Legend element props
					 * @returns Legend element
					 */
					Legend: (props?: Component.Legend) => JSX.Element;

					/**
					 * The list's rows, its items and then the empty ones: each is
					 * its field's component, or its fields' components by name
					 */
					rows: readonly (I extends Cell
						? Component<I>
						: { readonly [K in keyof I]: Component<Extract<I[K], Cell>> })[];
				}
			: F extends Instance<any, "select", Field.Type, infer V>
				? V extends Options
					? // select
						{
							/** The select's options */
							options: V;

							/** What the select gives its control, for a control of your own */
							props: Component.Attributes;

							/**
							 * @param props Root props
							 * @returns Root container div
							 */
							Root: (props?: Component.Root) => JSX.Element;

							/**
							 * @param props Label props
							 * @returns Label element
							 */
							Label: (props?: Component.Label) => JSX.Element;

							/**
							 * @param props Control props
							 * @returns Control select element
							 */
							Control: (props?: Component.Control<"select">) => JSX.Element;

							/**
							 * @param props Option props
							 * @returns Select option element
							 */
							Option: (props: Component.Option<V>) => JSX.Element;
						}
					: never
				: F extends Instance<any, "input", Field.Type, infer V>
					? V extends Options
						? // radio/checkboxes
							{
								/** The group's options */
								options: V;

								/**
								 * @param props Root props
								 * @returns Root container fieldset
								 */
								Root: (props?: Component.Root.Group) => JSX.Element;

								/**
								 * @param props Legend element props
								 * @returns Legend element
								 */
								Legend: (props?: Component.Legend) => JSX.Element;

								/**
								 * @param props Label props including `value`
								 * @returns Label element
								 */
								Label: (props: Component.Label.Group<V>) => JSX.Element;

								/**
								 * @param props Control props
								 * @returns Control input element
								 */
								Control: (
									props?: Component.Control.Group<"input", V>,
								) => JSX.Element;

								/**
								 * @param props Option props
								 * @returns Both label and input elements together
								 */
								Option: (props: Component.Option.Input<V>) => JSX.Element;
							}
						: // regular input
							{
								/** What the input gives its control, for a control of your own */
								props: Component.Attributes;

								/**
								 * @param props Root props
								 * @returns Root container div
								 */
								Root: (props?: Component.Root) => JSX.Element;

								/**
								 * @param props Label props
								 * @returns Label element
								 */
								Label: (props?: Component.Label) => JSX.Element;

								/**
								 * @param props Control props
								 * @returns Control input element
								 */
								Control: (props?: Component.Control<"input">) => JSX.Element;
							}
					: // textarea
						{
							/** What the textarea gives its control, for a control of your own */
							props: Component.Attributes;

							/**
							 * @param props Root props
							 * @returns Root container div
							 */
							Root: (props?: Component.Root) => JSX.Element;

							/**
							 * @param props Label props
							 * @returns Label element
							 */
							Label: (props?: Component.Label) => JSX.Element;

							/**
							 * @param props Control props
							 * @returns Control textarea element
							 */
							Control: (props?: Component.Control<"textarea">) => JSX.Element;
						})
	>;

	/** Any field props */
	export type Props = Props.Input | Props.Select | Props.Textarea;

	export namespace Props {
		/**
		 * A field's label and description are what it means, for people and
		 * agents, and not attributes of its control: set them with `label()` and
		 * `describe()`, and the control's attributes with `control()`.
		 */
		interface Chained {
			/** Use `field.label(text)` */
			readonly label?: never;

			/** Use `field.describe(text)` */
			readonly description?: never;
		}

		/** Attributes of an `<input>` field's control */
		export type Input = JSX.IntrinsicElements["input"] & Chained;

		/** Attributes of a `<select>` field's control */
		export type Select = JSX.IntrinsicElements["select"] &
			Chained & {
				/**
				 * Text of the select's empty first choice, such as "Any meal". A
				 * select that must be chosen has the choice too when this is
				 * set, and the browser asks for another.
				 */
				readonly placeholder?: string | undefined;
			};

		/** Attributes of a `<textarea>` field's control */
		export type Textarea = JSX.IntrinsicElements["textarea"] & Chained;

		/** What a list takes in place of a control's attributes */
		export type List = {
			/**
			 * How many rows the list shows. Without it, a list shows its items
			 * and one empty row to add another. Every item is always shown, and
			 * no more rows than its `max()`.
			 */
			readonly rows?: number | undefined;
		};
	}
}

/** Field factory functions */
export class Field {
	// this is used instead of the defaults for example "Expected string"
	// since "string" doesn't make sense to end users

	/**
	 * @template T Input type
	 * @param props Input props
	 * @returns Generic input field
	 */
	static #input<T extends Field.Type>(
		props: Field.Props.Input & { type: T },
	): Field.Instance<string, "input", T> {
		return new FieldSchema({ props }, Schema.string(Input.required));
	}

	/** A time as a browser's picker sends it, with seconds when it has them */
	static readonly #clock = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?$/;

	/**
	 * @param value Text
	 * @returns `true` for a day of the calendar as YYYY-MM-DD
	 */
	static #day(value: string) {
		const [, month, day] = /^\d{4}-(\d{2})-(\d{2})$/.exec(value) ?? [];
		if (!day) return false;

		const date = new Date(`${value}T00:00:00Z`);
		// a day that is not one, such as the 31st of June, becomes another
		return (
			date.getUTCMonth() === Number(month) - 1 &&
			date.getUTCDate() === Number(day)
		);
	}

	/**
	 * A browser's picker only sends its own format, but an agent, or any
	 * other client, sends what it likes, so the value is checked.
	 *
	 * @template T Input type
	 * @param type Input type of the picker
	 * @param message Issue message for a value in another format
	 * @param valid Checks the value
	 * @returns Input field for a picker's value
	 */
	static #picked<T extends NonNullable<Field.Type>>(
		type: T,
		message: string,
		valid: (value: string) => boolean,
	): Field.Instance<string, "input", T> {
		return Field.#input({ type }).refine(valid, message);
	}

	/**
	 * @returns Text input field
	 */
	static text(): Field.Instance<string, "input", "text"> {
		return Field.#input({ type: "text" });
	}

	/**
	 * @returns Password input field
	 */
	static password(): Field.Instance<string, "input", "password"> {
		return Field.#input({ type: "password" });
	}

	/**
	 * @returns Search input field
	 */
	static search(): Field.Instance<string, "input", "search"> {
		return Field.#input({ type: "search" });
	}

	/**
	 * @returns Telephone input field
	 */
	static tel(): Field.Instance<string, "input", "tel"> {
		return Field.#input({ type: "tel" });
	}

	/**
	 * @returns Color input field
	 */
	static color(): Field.Instance<string, "input", "color"> {
		return Field.#picked("color", "Enter a color as #rrggbb", (value) =>
			/^#[0-9a-f]{6}$/i.test(value),
		);
	}

	/**
	 * @returns Hidden input field
	 */
	static hidden(): Field.Instance<string, "input", "hidden"> {
		return Field.#input({ type: "hidden" });
	}

	/**
	 * @returns Date input field
	 */
	static date(): Field.Instance<string, "input", "date"> {
		return Field.#picked("date", "Enter a date as YYYY-MM-DD", (value) =>
			Field.#day(value),
		);
	}

	/**
	 * @returns Datetime input field
	 */
	static datetime(): Field.Instance<string, "input", "datetime-local"> {
		return Field.#picked(
			"datetime-local",
			"Enter a date and time as YYYY-MM-DDTHH:mm",
			(value) => {
				const [day, time, more] = value.split("T");
				return (
					more === undefined &&
					Field.#day(day!) &&
					Field.#clock.test(time ?? "")
				);
			},
		);
	}

	/**
	 * @returns Month input field
	 */
	static month(): Field.Instance<string, "input", "month"> {
		return Field.#picked("month", "Enter a month as YYYY-MM", (value) =>
			/^\d{4}-(0[1-9]|1[0-2])$/.test(value),
		);
	}

	/**
	 * @returns Week input field
	 */
	static week(): Field.Instance<string, "input", "week"> {
		return Field.#picked("week", "Enter a week as YYYY-Www", (value) =>
			/^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(value),
		);
	}

	/**
	 * @returns Time input field
	 */
	static time(): Field.Instance<string, "input", "time"> {
		return Field.#picked("time", "Enter a time as HH:mm", (value) =>
			Field.#clock.test(value),
		);
	}

	/**
	 * Validates email string.
	 *
	 * @param message Issue message when invalid
	 * @returns Email input field
	 */
	static email(message?: string): Field.Instance<string, "input", "email"> {
		return Field.#input({ type: "email" }).email(message);
	}

	/**
	 * Validates parsable URL.
	 *
	 * @param message Issue message when invalid
	 * @returns URL input field
	 */
	static url(message?: string): Field.Instance<string, "input", "url"> {
		return Field.#input({ type: "url" }).url(message);
	}

	/** Default message for a number field sent a value that is not a number */
	static readonly #numeric = "Enter a number";

	/**
	 * @template T Input type, `number` or `range`
	 * @param props Input props
	 * @returns Input field
	 */
	static #number<T extends "number" | "range">(
		props: Field.Props.Input & { type: T },
	): Field.Instance<number, "input", T> {
		// registered here rather than as the class loads, which is a side effect
		// that would keep `Field` in bundles that only use `Form`
		Validation.normalizers.add(Field.#toNumber);

		return new FieldSchema<number, "input", T>(
			{ props },
			// text, such as an agent's, is not a field left empty
			{ type: "number", message: Field.#numeric, missing: Input.required },
		).preprocess(Field.#toNumber);
	}

	/**
	 * @param value Form entry or stored number
	 * @returns The number to validate
	 */
	static #toNumber(value: unknown) {
		// form submissions read numeric controls as strings
		if (typeof value === "string") {
			const text = value.trim();
			if (!text) return;
			// decimal only, as a browser sends, so "0x10" is not 16. Digits are
			// matched one way, two would try every split of a long run of them
			if (!/^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(text)) return text;
			value = text;
		}
		if (value == null) return;

		return Validation.exact(value);
	}

	/**
	 * Coerces to number.
	 *
	 * @returns Number input field
	 */
	static number(): Field.Instance<number, "input", "number"> {
		return Field.#number({ type: "number" });
	}

	/**
	 * Coerces to number.
	 *
	 * @returns Range input field
	 */
	static range(): Field.Instance<number, "input", "range"> {
		return Field.#number({ type: "range" });
	}

	/**
	 * - unchecked => key missing => `false`
	 * - checked => key present => `true`
	 *
	 * @returns Checkbox input field
	 */
	static checkbox(): Field.Instance<boolean, "input", "checkbox"> {
		return new FieldSchema(
			{ props: { type: "checkbox" } },
			Schema.boolean(),
			(formData, name) => formData.has(name),
		);
	}

	/**
	 * @returns File input field
	 */
	static file(): Field.Instance<File, "input", "file"> {
		return new FieldSchema(
			{ props: { type: "file" } },
			Schema.instance(File, Input.required),
			(data, name) => {
				const value = data.get(name);

				return (Input.chosenFile(value) && value) || undefined;
			},
		);
	}

	/**
	 * @template V Value of a choice
	 * @param options The choices, or a schema that checks each one when they
	 * are only known as the form renders, such as a record's own IDs
	 * @returns Fixed choices, and the schema that checks one, when given a list
	 */
	static #choices<V extends string>(
		options: Field.Choices<V> | Schema<V>,
	): Pick<Field.Config<readonly [V, ...V[]]>, "options" | "labels"> & {
		choice: Schema<V>;
	} {
		// given to `Field` or `component` as the form renders
		if (options instanceof Schema)
			return {
				options: [] as unknown as readonly [V, ...V[]],
				choice: options,
			};

		const labels = Array.isArray(options)
			? undefined
			: (options as Readonly<Record<V, string>>);
		const values = (labels ? Object.keys(labels) : options) as unknown as [
			V,
			...V[],
		];

		return {
			options: values,
			labels,
			choice: Schema.enum(values, Input.choose),
		};
	}

	/**
	 * A group of checkboxes, of fixed choices or of choices a schema checks,
	 * which are given as the form renders:
	 *
	 * ```tsx
	 * Field.checkboxes(["fall", "winter"]);
	 * Field.checkboxes(Schema.string().uuid()); // <form.Field name="photos" options={ids} />
	 * ```
	 *
	 * @template V Value type
	 * @param options Checkbox options, an object of each one's label by its
	 * value, or a schema for each one
	 * @returns Checkbox group input field
	 */
	static checkboxes<const V extends string>(
		options: Field.Choices<V> | Schema<V>,
	): Field.Instance<V[], "input", "checkbox", readonly [V, ...V[]]> {
		const { choice, ...config } = Field.#choices(options);

		return new FieldSchema(
			{ ...config, props: { type: "checkbox" } },
			Schema.array(choice, Input.choose),
			Input.readMany,
			config.options!.length || FieldSchema.rows,
		);
	}

	/**
	 * @template V Value type
	 * @param options Radio button options, an object of each one's label by
	 * its value, or a schema for the one chosen
	 * @returns Radio group input field
	 */
	static radio<const V extends string>(
		options: Field.Choices<V> | Schema<V>,
	): Field.Instance<V, "input", "radio", readonly [V, ...V[]]> {
		const { choice, ...config } = Field.#choices(options);

		return new FieldSchema({ ...config, props: { type: "radio" } }, choice);
	}

	/**
	 * @returns Textarea field
	 */
	static textarea(): Field.Instance<string, "textarea"> {
		return new FieldSchema({ tag: "textarea" }, Schema.string(Input.required));
	}

	/**
	 * A list of items in order, where an item may repeat: each is one field,
	 * or several by name. People fill a row for each item, and agents send an
	 * array. A row left empty is left out, and the list needs one item unless
	 * the field is made optional after. `min()` and `max()` count its items.
	 *
	 * ```tsx
	 * Field.list(Field.select(Schema.string().uuid())); // string[]
	 * Field.list({ amount: Field.number(), name: Field.text() }); // { amount, name }[]
	 * Field.list(Field.select(id)).max(7).control({ rows: 7 }); // a week's dinners
	 * ```
	 *
	 * @template I Item type
	 * @param item What each item is: a field, or fields by name
	 * @returns List field whose value is an array of its items
	 */
	static list<I extends Field.Item>(
		item: I,
	): Field.Instance<
		Field.Item.Output<I>[],
		"fieldset",
		Field.Type,
		undefined,
		undefined,
		I
	> {
		return new FieldSchema(
			{ tag: "fieldset", item },
			Schema.array(
				Fields.is(item) ? item : Schema.object(item),
				Input.required,
			),
			FieldSchema.items(item),
			Infinity,
		);
	}

	/**
	 * @template V Value type
	 * @param options Select options, an object of each one's label by its
	 * value, or a schema for the one chosen. One that may be left empty
	 * starts with an empty choice, whose text is its `placeholder`.
	 * @returns Select field
	 */
	static select<const V extends string>(
		options: Field.Choices<V> | Schema<V>,
	): Field.Instance<V, "select", Field.Type, readonly [V, ...V[]]> {
		const { choice, ...config } = Field.#choices(options);

		return new FieldSchema({ ...config, tag: "select" }, choice);
	}
}
