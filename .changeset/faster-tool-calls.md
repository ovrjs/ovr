---
"ovr": patch
---

Read a small MCP or OAuth request's body at once instead of as a stream, which takes about a third off the CPU time of a small tool call behind a server.
