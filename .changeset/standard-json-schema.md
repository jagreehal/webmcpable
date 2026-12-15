---
"webmcpable": patch
---

Support Standard JSON Schema for `input` and `outputSchema`, so Effect schemas and transforming Zod schemas such as `z.string().transform(Number)` register in Chrome.

- `outputSchema` uses the output side of a schema that transforms.
- A schema with Standard Schema validation types `execute` from its output and passes it the decoded value. A schema with only Standard JSON Schema types `execute` from its input and checks top-level `required` fields, like raw JSON Schema.
- Each schema serializes once per sync, and registration, the descriptor key and the required check all use that result.
- A schema that fails to convert or serialize fails its own tool, and the registry still registers the others.
- The test model context refuses a schema that serializes to nothing, as Chrome does.
