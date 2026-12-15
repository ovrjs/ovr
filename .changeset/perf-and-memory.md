---
"ovr": patch
---

Faster rendering, database rows, and smaller memory footprint:

- Array children that are primitives, void tags, or already-validated leaf elements render directly without allocating a child `Renderer`, and `Parallel` clears finished children as they stream so GC can reclaim them mid-stream.
- `Tag.toString()` skips URL attribute checks when a value has no `:`, and the shared end-tag map is bounded.
- `Database` skips per-row path array allocation on valid rows and hoists table write schema lookup out of bulk insert loops.
- `Multipart` allocates its scratch buffer lazily (4 KiB for small forms instead of 65 KiB upfront).
- `Context` avoids lowercasing `Accept` on browser HTML requests and skips the `attachment` regex when `Content-Disposition` is absent, and trailing-slash middleware returns `next()` directly on matched routes.
- `Token.#keys` is bounded and evicts rejected promises, and `Codec.read` and `Metadata.fetch` always cancel and release stream readers in `finally`.
