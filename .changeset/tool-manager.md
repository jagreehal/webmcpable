---
"webmcpable": minor
---

Register tools through `window.toolManager`, the registration API in the WebMCP draft and Chrome 161. Older Chrome registers through `document.modelContext`.

- Tools send their title, description, schemas and annotations as `naturalLanguageProperties`. A tool without `outputSchema` sends `{}`.
- `readinessScript` and the registry hold readiness on `toolManager` when present.
- `installTestModelContext()` installs `window.toolManager` too.
