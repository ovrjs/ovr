---
"ovr": patch
---

- `Mcp`'s `instructions` can be a function, called when an agent asks, so it can name a route's tool with `route.tool.name()` from a module in an import cycle.
- `route.url()` names the route and the parameter when a value is empty, `.`, or `..`, such as `Route "/@:username": parameter "username" is empty`.
