import type { Route } from "../route/index.js";

class ParamNode {
	/** Name of the parameter (without the colon ":") */
	readonly name: string;

	/** Matched route */
	route?: Route;

	/** Static child node */
	child?: Trie;

	/**
	 * Create a new parameter node.
	 *
	 * @param name Name of the parameter.
	 */
	constructor(name: string) {
		this.name = name;
	}
}

export namespace Trie {
	/** Params created from the route match */
	export type Params = Record<string, string>;
}

export class Trie {
	/** Unique segment of the pattern trie */
	#seg: string;

	/** Static child node map, key is the first character in the segment */
	#map: Map<number, Trie> | undefined;

	/** Parametric child node */
	#param: ParamNode | undefined;

	/** Matched route */
	#route: Route | undefined;

	/** Matched wildcard route */
	#wild: Route | undefined;

	/** A parameter, `split` ignores the global flag `match` needs */
	static readonly #paramPattern = /:.+?(?=\/|$)/g;

	/**
	 * Create a new trie.
	 *
	 * @param segment pattern segment
	 * @param children static children nodes to add to staticMap
	 */
	constructor(segment = "/", children?: Trie[]) {
		this.#seg = segment;

		if (children?.length) {
			this.#map = new Map();

			for (const child of children) {
				this.#map.set(child.#seg.charCodeAt(0), child);
			}
		}
	}

	/**
	 * @param segment new segment
	 * @returns a clone of the Node with a new segment
	 */
	#clone(segment: string) {
		const clone = new Trie(segment);

		clone.#map = this.#map;
		clone.#param = this.#param;
		clone.#route = this.#route;
		clone.#wild = this.#wild;

		return clone;
	}

	/**
	 * Replace this node's segment and children, clearing its matched routes.
	 *
	 * @param segment New segment
	 * @param children Static child nodes
	 */
	#reset(segment: string, children: Trie[]) {
		this.#seg = segment;
		this.#map = new Map();
		for (const child of children) {
			this.#map.set(child.#seg.charCodeAt(0), child);
		}
		this.#param = undefined;
		this.#route = undefined;
		this.#wild = undefined;
	}

	/**
	 * If the current segment is "api/posts/"
	 * and "api/movies/" is added,
	 * the node will need to be reassigned to "api/" and create two static children.
	 *
	 * @param charIndex	where to split the node
	 * @param segment new segment to use
	 * @returns the new child produced from the new segment
	 */
	#fork(charIndex: number, segment: string) {
		const newChild = new Trie(segment.slice(charIndex)); // "movies/"

		this.#reset(
			// "api/" with the above as children
			this.#seg.slice(0, charIndex),
			[
				this.#clone(this.#seg.slice(charIndex)), // "posts/"
				newChild,
			],
		);

		return newChild;
	}

	/**
	 * node.segment = "static/static",
	 * staticSegment = "static/",
	 * then the node needs to be split to accommodate the shorter segment
	 *
	 * @param segment
	 */
	#split(segment: string) {
		this.#reset(segment, [this.#clone(this.#seg.slice(segment.length))]);
	}

	/**
	 * @param name name of the param
	 * @returns the existing child with the same name, or creates a new
	 */
	#set(name: string) {
		if (this.#param) {
			if (this.#param.name !== name) {
				throw new TypeError(
					`Conflicting param names "${this.#param.name}" and "${name}"`,
				);
			}

			return this.#param;
		}

		return (this.#param = new ParamNode(name));
	}

	/**
	 * The URL parser keeps an escape as it was sent, and `%c3` is `%C3`.
	 *
	 * @param path Path or pattern
	 * @returns It with each percent escape in upper case, as the parser writes its own
	 */
	static escapes(path: string) {
		return path.includes("%")
			? path.replace(/%[\da-f]{2}/gi, (escape) => escape.toUpperCase())
			: path;
	}

	/**
	 * A request's path is percent-encoded as the URL parser writes it, such as
	 * `/caf%C3%A9` for `/café`, so the pattern's other text is encoded the same
	 * way, and its parameters' names are kept.
	 *
	 * @param pattern Route pattern
	 * @returns The pattern as a request's path writes it
	 */
	static #encode(pattern: string) {
		const params = pattern.match(Trie.#paramPattern) ?? [];

		return Trie.escapes(pattern)
			.split(Trie.#paramPattern)
			.map((part, i) => {
				if (!part) return params[i] ?? "";
				// each part after a parameter starts at a slash, and one before a
				// parameter ends in a character, so a `.` before it is no dot
				// segment for the parser to remove
				const end = i < params.length ? "x" : "";
				return (
					new URL(part + end, "http://localhost").pathname.slice(
						0,
						-end.length || undefined,
					) + (params[i] ?? "")
				);
			})
			.join("");
	}

	/**
	 * @param route route return when pattern is matched
	 * @returns this - the Node
	 */
	add(route: Route) {
		let current: Trie = this;
		let pattern = route.method + Trie.#encode(route.pattern); // created to not modify the original

		const endsWithWildcard = pattern.endsWith("*");
		if (endsWithWildcard) pattern = pattern.slice(0, -1);

		const paramSegments = pattern.match(Trie.#paramPattern) ?? [];
		const staticSegments = pattern.split(Trie.#paramPattern);

		// if the last segment is a param without a trailing slash
		// then there will be an empty string, remove
		if (staticSegments.at(-1) === "") staticSegments.pop();

		let paramIndex = 0;
		// for each static segment, if there are no static segments, this is skipped
		for (
			let staticIndex = 0;
			staticIndex < staticSegments.length;
			staticIndex++
		) {
			let staticSegment = staticSegments[staticIndex]!;

			if (staticIndex > 0) {
				// there is only a second static segment (could just be "/")
				// if there is a param to split them, so there must be a param here

				const paramChild = current.#set(
					// param without the ":" (only increment when this is reached)
					paramSegments[paramIndex++]!.slice(1),
				);

				if (!paramChild.child) {
					// new - create node with the next static segment
					current = paramChild.child = new Trie(staticSegment);
					continue; // next segment - no need to check since it's new
				}

				// there's already a static child - need to check if it's a match
				current = paramChild.child;
			}

			// check if the staticSegment matches the current node
			for (let charIndex = 0; ;) {
				if (charIndex === staticSegment.length) {
					// finished iterating through the staticSegment
					if (charIndex < current.#seg.length) {
						// too short
						current.#split(staticSegment);
					}

					break; // next segment
				}

				if (charIndex === current.#seg.length) {
					// passed the end of the current node
					if (!current.#map) {
						// new pattern, create new leaf
						current.#map = new Map();
					} else {
						// there's already static children,
						// check to see if there's a leaf that starts with the char
						const staticChild = current.#map.get(
							staticSegment.charCodeAt(charIndex),
						);

						if (staticChild) {
							// re-run loop with existing staticChild
							current = staticChild;
							staticSegment = staticSegment.slice(charIndex);
							charIndex = 0;
							continue;
						}
					}

					// otherwise, add new staticChild
					const staticChild = new Trie(staticSegment.slice(charIndex));
					current.#map.set(staticSegment.charCodeAt(charIndex), staticChild);
					current = staticChild;

					break; // next segment
				}

				if (staticSegment[charIndex] !== current.#seg[charIndex]) {
					// different than the node - fork
					current = current.#fork(charIndex, staticSegment);

					break; // next segment
				}

				// character is the same - rerun to check next char
				charIndex++;
			}
		}

		if (paramIndex < paramSegments.length) {
			// final segment is a param
			current.#set(paramSegments[paramIndex]!.slice(1)).route = route;
		} else if (endsWithWildcard) {
			// final segment is a wildcard
			current.#wild = route;
		} else {
			// final segment is static
			current.#route = route;
		}

		return this;
	}

	/**
	 * @param pathname Path to find
	 * @param start Start of the current segment within the pathname
	 * @returns `Route` and the matched `params` if found, otherwise `null`
	 */
	find(
		pathname: string,
		start = 0,
	): { route: Route; params: Trie.Params } | null {
		const end = start + this.#seg.length;

		if (
			// too short
			pathname.length < end ||
			// segment does not match current node segment
			!pathname.startsWith(this.#seg, start)
		) {
			return null;
		}

		if (pathname.length === end) {
			// reached the end of the path
			if (this.#route) return { route: this.#route, params: {} };

			if (this.#wild) return { route: this.#wild, params: { "*": "" } };

			return null;
		}

		if (this.#map) {
			// check for a static leaf that starts with the first character
			const staticChild = this.#map.get(pathname.charCodeAt(end));

			if (staticChild) {
				const result = staticChild.find(pathname, end);
				if (result) return result;
			}
		}

		// check for param leaf
		if (this.#param) {
			const slashIndex = pathname.indexOf("/", end);

			// if there is not a slash immediately following this.segment
			if (slashIndex !== end) {
				// there is a valid parameter
				if (
					// param is the end of the pathname
					slashIndex === -1 &&
					this.#param.route
				) {
					// a computed key would take V8's slow path for literals
					const params: Record<string, string> = {};
					params[this.#param.name] = pathname.slice(end);
					return { route: this.#param.route, params };
				} else if (slashIndex !== -1 && this.#param.child) {
					// there's a static node after the param
					// this is how there can be multiple params, "/" in between
					const result = this.#param.child.find(pathname, slashIndex);

					if (result) {
						// add original params to the result
						result.params[this.#param.name] = pathname.slice(end, slashIndex);

						return result;
					}
				}
			}
		}

		// check for wildcard leaf
		if (this.#wild) {
			return { route: this.#wild, params: { "*": pathname.slice(end) } };
		}

		return null;
	}
}
