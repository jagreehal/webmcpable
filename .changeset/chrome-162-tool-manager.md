---
"webmcpable": minor
---

Support Chrome 162 and the current WebMCP draft.

- `unmount()`, `revalidate()` and `when` remove and update tools in Chrome 162, which reads `signal` from the tool.
- Annotations also go out as `effectHint`, `outputTrustHint` and `audienceHint`, and `exposedTo` also goes out as `exposedToOrigins`.
- Tools return JSON results as data, so agents receive them structured in Chrome 162 as in earlier versions. `localTools()` and `onCall` keep giving text.
- `installTestModelContext()` installs `ToolSource`, `Tool.execute()` and `ToolExecutionError` beside `document.modelContext`.
- The debug panel lists and runs tools through `ToolSource` where the browser has it, accepts the new hints, and stops listening after `destroy()`.
- The pinned WebIDL matches the draft of 24 December 2026.
