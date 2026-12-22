---
"ovr": patch
---

Fix what a security review found.

**Sign-in**

- A cookie whose name only looks like a `__Host-` one, set by another subdomain, is no longer read as the session.
- An agent's metadata host that answers `101` can no longer hold a download open for good, which could stop new agents from connecting. A host whose DNS never answers no longer delays other lookups in Node.
- A passkey removed while it is signing in, or allowing an agent, starts nothing.
- The consent page shows the whole address an agent returns to when it is an app's own scheme, not a host the app made up.
- More reserved IPv6 ranges are refused when downloading agents' metadata.

**Requests that took far more time or memory than their size**

- A number field given a very long run of digits.
- An MCP call that repeats a long argument name for each value of a list. It is answered 413 past the app's `multipart.memory`.
- A form part with thousands of headers in Bun. A part may have 64.
- A list of many invalid items. A parse reports up to 1,000 issues, then stops.
- A form value with a long run of spaces, read as Markdown.

**Markdown for agents**

- User text can no longer leave its place: code beside other code, a lone carriage return in a list's code block, a code block within a link, a table written in text, or a label that starts a line.
