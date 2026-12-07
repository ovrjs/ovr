---
"ovr": minor
---

`c.mcp` is `true` when an agent calls a route as a tool, so middleware can tell those calls apart, such as to trace each one by `c.route.tool.name()`.
