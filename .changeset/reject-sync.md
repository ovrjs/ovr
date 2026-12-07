---
"ovr": minor
---

`c.reject()` is synchronous, like `c.redirect()`. It sets the response at once, and what it keeps for the form to show is written as the response is sent, only if a later middleware has not answered otherwise. The docs answer a GET form's issues, such as a search's, with a 422 and its page, so an agent gets an error instead of results it could take as an answer.
