---
"ovr": patch
---

Delete expired rate limits, sessions, and sign-in state without a query of its own for each table. The first limited request a minute, and each new instance's first, waits for one less query, and signing in for up to three less.
