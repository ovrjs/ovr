---
"ovr": minor
---

Add the `openWorld` option to `describe`, for a route that reaches the public or systems the app does not control, such as one that publishes a page. Agents read it as the tool's `openWorldHint`, and `route.tool.openWorld` has it. GET routes take it too.

```ts
Route.post("/posts/:id/publish").describe("Publish a post", {
	openWorld: true,
});
```
