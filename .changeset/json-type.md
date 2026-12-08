---
"ovr": patch
---

`c.json()` with a value JSON writes as nothing, such as `undefined`, a function, or a symbol, is a type error, as a `bigint` already is. It sent an empty body as JSON.
