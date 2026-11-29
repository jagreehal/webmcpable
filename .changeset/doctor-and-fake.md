---
'webmcpable': minor
---

- Add `readinessScript`, an inline `<head>` script that tells agents to wait until the first `mount()` finishes. Apps that register tools from a module script or a framework effect can use it.
- `mount()` and `revalidate()` attempt every tool when the browser refuses one, then reject with the first refusal.
- `doctor` checks `dynamic-description` on tool objects only, so keyboard shortcuts and menu items with an interpolated `description` pass.
- `doctor` accepts `confirm` in place of `when` for `unconditional-tool`.
- The default `confirm` prompt for a tool with no input shows only the tool name.
- In `webmcpable/testing`, aborting a stale registration's signal keeps the tool registered under that name since.
