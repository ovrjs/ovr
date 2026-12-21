---
"ovr": patch
---

Faster rendering, multipart forms, MCP tools, Markdown and etags.

- `Render.string()` and `Render.stream()`, which responses use, write markup as text directly instead of through a chunk for each element. Iterating a render still yields each chunk.
- `c.data()` reads a text field that has already arrived without making a request and a stream for it.
- An MCP tool call sends its text arguments to the route in one piece, and `tools/list` writes the definition of each tool once.
- Importing ovr no longer asks the runtime which passkey algorithms it verifies, which is asked when a passkey is first used.
