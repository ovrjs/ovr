---
"ovr": patch
---

- In a paragraph, `Render.raw` Markdown source of only spaces no longer lets the text after it start a line unescaped, an emphasis around source keeps its spaces outside, and a line of source keeps its end, such as a line break's two spaces.
- `c.reject()` keeps a return address's query name that starts with `?`, and its empty parts.
- A refused row keeps a numeric hidden value, such as an ID of `7`, which the page writes as `"7"`.
- A list of hidden values, `Field.list(Field.hidden())`, reads each value sent. It read none.
- `c.reject()` keeps nothing when a later middleware gives its redirect a body.
