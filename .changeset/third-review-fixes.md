---
"ovr": patch
---

Fix what a third review found:

- An agent's tool call can send a streamed file before the form's other fields.
- `c.reject()` keeps nothing when middleware answers in its place, keeps its return address's query as it was written, and a refused list keeps each row's hidden value from the page.
- `c.redirect()` encodes a route written in Unicode, so the `Location` header is valid.
- Markdown keeps a link to another site as written, and escapes a heading marker of any length.
- A Postgres `numeric` too large for a number no longer matches a bigint literal it rounds to.
