---
"ovr": patch
---

- Group internal state and helpers on classes so stack traces identify the owning class. The public API is unchanged.
- Validate invalid query results and bulk inserts once per row, preserving the row index in each issue.
