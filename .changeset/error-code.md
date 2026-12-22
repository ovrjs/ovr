---
"ovr": patch
---

`Database.code(error)` returns the SQLSTATE of a Postgres error from pg or Bun, such as `"55P03"` for a lock timeout, and `undefined` for any other error.
