---
"ovr": patch
---

Render a component that nests itself without end, such as replies to replies, instead of overflowing the stack. In Markdown, elements more than 128 deep in a block are written one after another, and a form that deep is left out. Markdown also renders faster.
