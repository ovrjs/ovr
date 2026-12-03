---
"ovr": patch
---

- `url()` and the components add no `?` for a `search` that is empty.
- `result.back`, and a refused submission's `url`, never take a page whose path starts with `//`.
