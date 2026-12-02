---
"ovr": patch
---

- A streamed file field takes one file, or with `multiple()` as many as its `max()`. More throw a `Multipart.Limit` from the stream, where every one was yielded.
- A `.` before a parameter, as in `/files/.:name`, stays in the pattern, where it was dropped.
- A passkey form on a route whose path has characters a URL encodes, such as `/café`, signs in.
- A mixed `Schema.enum()` such as `["1", 2]` keeps a value it allows as read, and a bigint `Schema.literal()` or `Schema.enum()` converts an `int8` column to a bigint.
- `Schema.enum()` with bigint values reports an issue, where it threw, and `Schema.date().min("0000-02-29")` is a date.
- An `<ol>` with a blank `start` is numbered from 1 in Markdown.
