---
"ovr": minor
---

`c.reject()` answers a form's issues: a 303 back to the form for a browser, and a 422 listing them for an agent's tool call. Give it messages for issues found after parsing, such as `c.reject({ email: "Already registered" })`.

- **Breaking:** `result.url` and `result.invalid()` are removed. Replace `c.redirect(result.url, 303)` with `c.reject()`, and `c.redirect((await result.invalid(messages)).url, 303)` with `c.reject(messages)`. Return it, as it finishes the response.
- An agent's tool call is no longer answered with something other than what the route sent. A GET form's issues are on the page the route renders, which the agent reads.
