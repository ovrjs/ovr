---
"ovr": patch
---

Read submitted forms in about half the time. A form of up to 64 KB without a streamed file is read at once instead of as a stream, its text fields are read without waiting between them, and a list's cells are sorted into their rows once as they arrive.
