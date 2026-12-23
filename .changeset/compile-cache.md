---
"ovr": patch
---

Fix a crash when importing ovr in Node 22 and 24 with a compile cache, such as in repeated `vite build` runs. V8 misreads a cached class with more than 73 private names, which the Markdown writer has had since 7.0.6.
