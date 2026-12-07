---
"ovr": patch
---

Faster in a few places a performance review found:

- A form refused with a streamed file stops its upload instead of reading the rest of it.
- A page read as Markdown is no longer rendered after `</main>`, and what a skipped element such as an `<svg>` holds is not read.
- A schema no longer makes its Standard Schema object until another library reads it, so each route keeps less memory, and parsing does not wrap each value it checks.
- `route.url()` without a search, checking `Accept` for Markdown, a valid form's values, and a request's cookies and memos do less work.
