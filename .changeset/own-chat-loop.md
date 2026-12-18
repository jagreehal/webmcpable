---
"webmcpable": minor
---

Run the same tools from a chat inside your page, in any browser.

- `defineTools()` declares definitions once, with handler inference, for `tools()`, `useTools()` and `localTools()`.
- A `localTools()` tool takes `execute(input, { signal })`, so a chat's stop button cancels the call.
- `confirm` receives the call's `signal`, so a dialogue closes when the call is cancelled or the tool is unregistered.
- A cancelled call returns `<name> was cancelled.` at once, and a confirmed call runs only while its `when` holds.
- A call's signal works in browsers with or without `AbortSignal.any()`.
