---
"ovr": patch
---

Rendering takes less memory. A long list is encoded a piece at a time, so a large page is no longer held twice as it is sent, a render allocates about half as much for each element, and a table written as Markdown holds its rows as text instead of elements.
