---
"ovr": patch
---

Agents can connect outside Node.js and Bun with Auth's new `fetch` option, which downloads their client ID metadata documents. Pass `fetch` where the network cannot reach private addresses, such as Cloudflare Workers. Node.js and Bun keep the default, which refuses private and other special-use addresses.
