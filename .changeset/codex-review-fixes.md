---
"ovr": patch
---

Fix what a second review found:

- A form given a generator as its `search` keeps the search.
- A page's search is kept as it was written in the address a form returns to.
- A percent escape in a path matches in either case, `%c3` as `%C3`.
- The passkey forms take a `search` as a route's form does.
- A `numeric` with a scale, such as `5.00`, converts to a bigint.
- An `<ol start>` is read as an integer in Markdown.
