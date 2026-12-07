---
"ovr": patch
---

Fix what a fourth review found:

- The MCP endpoint's check for DNS rebinding no longer takes a name that starts like a loopback address, such as `127.0.0.1.evil.example`, for this machine.
- A refused list's row keeps the hidden value it was sent with, such as its ID, when the page gives that value too, so rows a person moved or removed are not shown with another row's ID. One the page does not give is still replaced.
- A return address that already names a form keeps the rest of its query as written.
- The docs check an emptied required field before `sql.set`, show the button in a custom `add.Form`, and say when a column's schema can check a route parameter.
