---
"ovr": patch
---

- A page answering HEAD is not rendered, so an event stream does not hold the request open.
- `c.etag()` answers 412 to a matching `If-None-Match` on a method other than GET or HEAD, such as a PUT, where it answered 304.
- A route whose path has characters a URL encodes, such as `/café` or `/＠:username`, is found.
- Each file of a streamed `Field.file().multiple()` is checked on its own, where every one was refused.
- `Schema.date().min()` and `max()` throw for a day the calendar does not have, such as `2026-02-30`.
- An `int8` or `numeric` column read with a numeric `Schema.literal()` or `Schema.enum()` is converted to a number.
