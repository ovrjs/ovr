---
"ovr": patch
---

A request nothing answers, such as one for a path no route matches, is an empty 404, where it was an empty 200. Give it a page with a not found middleware, which checks `c.res.body === undefined && (c.res.status ?? 404) === 404` after `next()`, so a route's own empty answer, such as a 204, is kept.
