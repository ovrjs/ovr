/** A step of the stream, and the source lines it comes from. */
type Beat = { lines: number[]; weight: number };

/**
 * Streams the pieces rendered into it as you scroll past, each quickly once
 * you reach it, lighting the source lines it comes from. The wait for the
 * todos takes longer to scroll through. Scrolling back takes the pieces away.
 */
export class StreamDemo extends HTMLElement {
	/** The beat the pieces are revealed up to, `-1` for none */
	#target = -1;
	/** Pending reveal, a frame at a time */
	#frame = 0;
	#reduce = matchMedia("(prefers-reduced-motion: reduce)");

	connectedCallback() {
		const panes = [...this.querySelectorAll("pre")].filter((pre) =>
			pre.querySelector("[data-beat]"),
		);

		// fade the edges a pane can scroll past
		for (const pane of panes) {
			const edges = () => {
				pane.toggleAttribute("data-above", pane.scrollTop > 0);
				pane.toggleAttribute(
					"data-below",
					pane.scrollTop + pane.clientHeight < pane.scrollHeight - 1,
				);
			};
			pane.addEventListener("scroll", edges, { passive: true });
			new ResizeObserver(edges).observe(pane);
			// keep the size of the finished output, so the page doesn't move
			pane.style.minHeight = `${pane.clientHeight}px`;
		}

		const beats: Beat[] = JSON.parse(this.dataset.beats!);
		const total = beats.reduce((sum, beat) => sum + beat.weight, 0);
		const pieces = panes.map((pane) => [
			...pane.querySelectorAll<HTMLElement>("[data-beat]"),
		]);
		const carets = panes.map((pane) => {
			const caret = document.createElement("span");
			caret.className = "caret";
			pane.querySelector("code")!.prepend(caret);
			return caret;
		});
		for (const piece of pieces.flat()) piece.hidden = true;

		const story = this.closest("scroll-story");
		const code = story?.querySelectorAll<HTMLElement>(
			"[data-code] [data-line]",
		);
		const strip = this.querySelector<HTMLElement>("[data-source]");
		strip?.removeAttribute("hidden");

		/** Show the pieces up to the target, a few at a time, then follow them */
		const reveal = () => {
			let more = false;

			pieces.forEach((list, p) => {
				// back, all at once
				for (const piece of list)
					if (Number(piece.dataset.beat) > this.#target) piece.hidden = true;

				const next = list.find(
					(piece) => piece.hidden && Number(piece.dataset.beat) <= this.#target,
				);
				if (next) {
					next.hidden = false;
					more = true;
				}

				// after the last piece shown, or at the start
				const last = list.findLast((piece) => !piece.hidden);
				if (last) last.after(carets[p]!);
				else list[0]!.before(carets[p]!);

				// follow the stream, like a terminal
				panes[p]!.scrollTop = panes[p]!.scrollHeight;
			});

			if (more && !this.#reduce.matches)
				this.#frame = requestAnimationFrame(reveal);
			else if (more) reveal();
			else this.#frame = 0;
		};

		/** @param lines Source lines to light, none when the stream is not playing */
		const light = (lines: number[], waiting: boolean) => {
			story?.toggleAttribute("data-stream", lines.length > 0);
			for (const line of code ?? []) {
				const n = Number(line.dataset.line);
				line.toggleAttribute("data-streamed", lines.includes(n));
				line.toggleAttribute(
					"data-waiting",
					waiting && n === Number(this.dataset.await),
				);
			}
		};

		const update = () => {
			const track = this.parentElement!.getBoundingClientRect();
			const top = parseFloat(getComputedStyle(this).top) || 0;
			// starts a little before it sticks, ends as the track does
			const lead = innerHeight * 0.3;
			const progress =
				(top + lead - track.top) / (lead + track.height - this.offsetHeight);

			let at = -1;
			if (progress >= 1) at = beats.length;
			else if (progress > 0)
				for (let sum = 0; at < beats.length - 1;) {
					sum += beats[++at]!.weight;
					if (progress * total < sum) break;
				}

			const target = Math.min(at, beats.length - 1);
			const current = beats[target];
			light(
				at >= 0 && at < beats.length ? current!.lines : [],
				current?.weight !== 1 && at < beats.length,
			);
			// the next piece's lines, before the stream starts
			const shown = beats[Math.max(target, 0)]!;
			if (strip)
				strip.querySelector("code")!.replaceChildren(
					...shown.lines.flatMap((n, i) => {
						const line = story?.querySelector(`[data-code] [data-line="${n}"]`);
						if (!line) return [];
						// without its indent, which a narrow screen has no room for
						const clone = line.cloneNode(true);
						const walker = document.createTreeWalker(
							clone,
							NodeFilter.SHOW_TEXT,
						);
						for (let text = walker.nextNode(); text; text = walker.nextNode()) {
							text.textContent = text.textContent!.trimStart();
							if (text.textContent) break;
						}
						return [...(i ? ["\n"] : []), clone];
					}),
				);

			if (target === this.#target) return;
			this.#target = target;
			if (!this.#frame) reveal();
		};

		let scheduled = false;
		const schedule = () => {
			if (scheduled) return;
			scheduled = true;
			requestAnimationFrame(() => {
				scheduled = false;
				update();
			});
		};
		addEventListener("scroll", schedule, { passive: true });
		addEventListener("resize", schedule);
		update();
	}
}
