# webmcpable

## 0.13.0

### Minor Changes

- 5972dc6: `readOnlyHint: false` tells an agent that a tool changes something. Chrome 162 and the draft receive it as `effectHint: 'modifies'`.

## 0.12.0

### Minor Changes

- 448b95a: Support Chrome 162 and the current WebMCP draft.
  
  - `unmount()`, `revalidate()` and `when` remove and update tools in Chrome 162, which reads `signal` from the tool.
  - Annotations also go out as `effectHint`, `outputTrustHint` and `audienceHint`, and `exposedTo` also goes out as `exposedToOrigins`.
  - Tools return JSON results as data, so agents receive them structured in Chrome 162 as in earlier versions. `localTools()` and `onCall` keep giving text.
  - `installTestModelContext()` installs `ToolSource`, `Tool.execute()` and `ToolExecutionError` beside `document.modelContext`.
  - The debug panel lists and runs tools through `ToolSource` where the browser has it, accepts the new hints, and stops listening after `destroy()`.
  - The pinned WebIDL matches the draft of 24 December 2026.

## 0.11.0

### Minor Changes

- e06444d: Run the same tools from a chat inside your page, in any browser.
  
  - `defineTools()` declares definitions once, with handler inference, for `tools()`, `useTools()` and `localTools()`.
  - A `localTools()` tool takes `execute(input, { signal })`, so a chat's stop button cancels the call.
  - `confirm` receives the call's `signal`, so a dialogue closes when the call is cancelled or the tool is unregistered.
  - A cancelled call returns `<name> was cancelled.` at once, and a confirmed call runs only while its `when` holds.
  - A call's signal works in browsers with or without `AbortSignal.any()`.

## 0.10.0

### Minor Changes

- 7a1324e: Register tools through `window.toolManager`, the registration API in the WebMCP draft and Chrome 161. Older Chrome registers through `document.modelContext`.
  
  - Tools send their title, description, schemas and annotations as `naturalLanguageProperties`. A tool without `outputSchema` sends `{}`.
  - `readinessScript` and the registry hold readiness on `toolManager` when present.
  - `installTestModelContext()` installs `window.toolManager` too.

### Patch Changes

- 2d27569: Support Standard JSON Schema for `input` and `outputSchema`, so Effect schemas and transforming Zod schemas such as `z.string().transform(Number)` register in Chrome.
  
  - `outputSchema` uses the output side of a schema that transforms.
  - A schema with Standard Schema validation types `execute` from its output and passes it the decoded value. A schema with only Standard JSON Schema types `execute` from its input and checks top-level `required` fields, like raw JSON Schema.
  - Each schema serializes once per sync, and registration, the descriptor key and the required check all use that result.
  - A schema that fails to convert or serialize fails its own tool, and the registry still registers the others.
  - The test model context refuses a schema that serializes to nothing, as Chrome does.

## 0.9.1

### Patch Changes

- eb13b9a: `unmount()` now stops a `mount()` or `revalidate()` still in progress, so React StrictMode registers each tool once and logs nothing. A registration that `unmount()` withdraws lets `mount()` resolve, and a real refusal such as a duplicate name still rejects it.

## 0.9.0

### Minor Changes

- 69cbc87: - Add `readinessScript`, an inline `<head>` script that tells agents to wait until the first `mount()` finishes. Apps that register tools from a module script or a framework effect can use it.
  - `mount()` and `revalidate()` attempt every tool when the browser refuses one, then reject with the first refusal.
  - `doctor` checks `dynamic-description` on tool objects only, so keyboard shortcuts and menu items with an interpolated `description` pass.
  - `doctor` accepts `confirm` in place of `when` for `unconditional-tool`.
  - The default `confirm` prompt for a tool with no input shows only the tool name.
  - In `webmcpable/testing`, aborting a stale registration's signal keeps the tool registered under that name since.

## 0.8.1

### Patch Changes

- 83cdf44: `tools()`, `useTools()` and `localTools()` infer each handler's argument when some tools declare no `input`.

## 0.8.0

### Minor Changes

- 0db371f: Support the Chrome 160 `Tool` interface, output schemas and `waitForToolsUntil()`.
  
  - `tools()`, `useTools()` and `effectTools()` accept `outputSchema` and pass it to the browser.
  - `useTools()` in React honours `confirm` on a single tool, and `onCall`. `effectTools()` accepts `onCall`, and `confirm` and `exposedTo` on a single tool.
  - The registry calls `waitForToolsUntil()` while it registers tools.
  - `webmcpable/testing` returns `Tool` objects with `source` in place of `window`, plus `outputSchema` and the `debugging` annotation. Schemas and annotations a tool omits are null.
  - `executeTool` in the fake takes the `Tool` that `getTools()` returned and runs that registration.
  - `doctor` accepts `outputSchema`.
  - webmcp-types 0.2.0.

## 0.7.0

### Minor Changes

- 8b393df: Support the WebMCP draft annotations and Chrome 155.
  
  - `ToolDef.annotations` accepts `readOnlyHint`, `untrustedContentHint`, `consequentialHint` and `debugging`, exported as `ToolAnnotations`.
  - A handler's `signal` aborts when a client cancels the call and when the tool unregisters.
  - `webmcpable/testing` and `webmcpable/testing/playwright` match Chrome 155. `executeTool` takes an object, `getTools()` returns `inputSchema` as an object, and both pass through JSON the way Chrome does.
  - `doctor` flags a JSON string passed to `executeTool` with the new `execute-tool-string` rule.
  - `toolSchemas()` includes each tool's `annotations` for `webmcp-evals`.
  - webmcp-types 0.1.10.

## 0.6.0

### Minor Changes

- 67d4faf: Log what an agent did, and gate a single tool.
  
  `tools(defs, { onCall })` reports every resolved call as `{ name, input, result, ms }`,
  on both the WebMCP and on-device paths. `result` is exactly the string the agent
  received, so refusals and thrown handlers arrive alongside successes, and a throw
  from the sink leaves the call untouched.
  
  `confirm` now also goes on a `ToolDef`, so the question lands on the one action that
  warrants it. A tool's own setting wins over the registry's and over `readOnlyHint`.

## 0.5.0

### Minor Changes

- 6742d3a: `execute` now always receives its documented `(input, { signal })`. Chrome calls
  a registered `execute` with one argument, so `webmcpable` supplies the options
  object itself, and `installTestModelContext()` calls `execute` the same way
  Chrome does. The signal follows the tool's registration: it aborts on
  `unmount()`, or on a `revalidate()` where `when` stopped holding.
  
  A new conformance lane, `e2e/cdp.conformance.ts`, drives the built bundle over
  Chrome's CDP `WebMCP` domain the way an external client does. Its
  measurements are now in the README: a JSON result reaches a client structured, a
  thrown message reaches it as a completed call carrying the text, and a cancelled
  invocation leaves the page's handler running.
  
  `analyzeContext()` is a new export from `webmcpable/debug`, and the panel flags a
  document that is a child frame, whose tools reach the page's own `getTools()` and
  are not advertised to a client.
- f597f4f: `webmcpable/testing/playwright` is a new export: the same fake
  `document.modelContext`, installed in the page rather than the test process, so
  end-to-end tests can drive a page's tools in Playwright's bundled Chromium.
  
  `installTestModelContext(page)` injects it through `addInitScript` and hands
  back `getTools()` with `inputSchema` already parsed, `callTool(name, input)`
  which serialises the input the way Chrome expects and resolves the tool the way
  an agent does, and `calls()` for what the agent actually did. A ready-made
  `test` is exported for suites without their own fixtures.
  
  A new lane, `e2e/bundled-chromium.fixture.ts`, runs it against Playwright's own
  Chromium in CI.

## 0.4.0

### Minor Changes

- 5abc534: Add `webmcpable/local`. `localTools()` turns the same tool definitions into the
  array Chrome's on-device Prompt API takes at `LanguageModel.create({ tools })`,
  so one declaration serves both a remote agent calling in through
  `document.modelContext` and Gemini Nano running in the page. `when` gating,
  input validation and the `confirm` gate behave identically on both paths.
  
  The package now also ships `SKILL.md`, an agent skill for writing these tools.

## 0.3.0

### Minor Changes

- 75c5305: Rename `handler` to `execute` in tool definitions, matching the WebMCP browser
  API, Angular's `declareExperimentalWebMcpTool`, and every published demo. This
  is a breaking change: rename the property in your `tools()`, `useTools()` and
  `effectTools()` definitions.
  
  Bind the page-side consent path to the call that runs. `{ titles: 'off' }`
  withholds `title` from the browser so a consent dialogue cannot promote a
  friendlier label over the name that runs, `confirm` asks before a mutating tool
  executes and tells the user when the descriptor has moved since page load, and
  two-face labels, chained `executeTool` and tools with no `when` are loud in
  `doctor` and the debug panel.
  
  New:
  
  - `webmcpable/declarative` ships the `<form toolname>` attribute types for JSX,
    for pages that mix declarative forms with `tools()`.
  - `toolSchemas()` in `webmcpable/testing` exports the registered tools in the
    shape `webmcp-evals local -t` reads, so an eval suite scores the schemas you
    actually ship rather than a JSON file that drifts from them.
  - A failed registration names the tool. Chrome refuses a duplicate with
    `InvalidStateError: Duplicate tool name` and never says which name lost — and
    a `<form toolname>` is a claimant too.
  - `doctor` flags `outputSchema` (not in the draft, dropped at registration), a
    tool that navigates before its result is delivered, and an `exposedTo` origin
    the browser will refuse. It reads the shapes tools are really written in:
    passed to `registerTool`, assigned to a variable, keyed by a quoted or numeric
    name, or with `execute` as a method.
  - `doctor` and the debug panel check the Chrome team's character budgets: 30 for
    a name, 500 for a description, 150 for a parameter description, 1.5K for a
    result.
  
  Every one of those checks is measured against Chrome 152 in the conformance
  lane rather than reasoned about — `outputSchema` is dropped at registration, a
  form and a registered tool cannot share a name, a declarative tool with no
  `toolautosubmit` parks the call until a human submits, a navigating tool keeps a
  synchronous result and loses an awaited one, and `exposedTo` takes secure
  origins only, with no wildcard and with the whole loopback range.
  
  Fixes:
  
  - `tools()` unregisters a tool that leaves the definitions, so an adapter can
    hand over a changing set without the departed one staying callable.
  - `revalidate()` re-registers when a tool's description or schema changes, and
    the registry keeps its record of the descriptor the user first consented to
    across that change.

## 0.2.0

### Minor Changes

- f5ed130: Harden the consent path, and measure it against a real browser.
  
  - `when` is now checked at execution time, not only at registration. A tool
    whose predicate has stopped holding refuses the call instead of running it.
    This is a behaviour change: a call landing in the window between revalidations
    now returns `"<name> is not available right now."`.
  - `sync()` reconciles on the tool descriptor rather than the name, so a
    description, schema or annotation built from application state is
    re-registered when it changes. Previously Vue and Svelte apps kept their
    mount-time descriptions forever.
  - Raw JSON Schema inputs are checked against their top-level `required` list.
    They previously reached the handler with no validation at all.
  - `doctor` gains `dynamic-description`, which fails on a description built by
    interpolation — the usual route for user content to become text an agent
    reads as instruction.
  - The debug panel flags descriptions phrased as instructions to the agent
    (`instruction-in-description`) and tools redefined under a name the agent
    already had (`tool-redefined`).
  - Framework adapters report registration failures again. A lint autofix had
    emptied the handler, so they were failing silently.
  - New conformance lane (`pnpm --filter webmcpable test:conformance`) drives a
    real Chrome 152+ with the WebMCP flags. It found that `navigator.modelContext`
    and `navigator.modelContextTesting` are gone in 152, and that a non-function
    `execute` rejects with `TypeError` rather than `InvalidStateError` — the test
    harness has been corrected to match.
- f5ed130: Ship the `doctor` and `spec-check` CLI inside `webmcpable` as a `webmcpable`
  binary, replacing the separate `webmcpable-cli` package.
  
  The CLI dropped its `effect` and `@effect/platform-node` dependencies for Node
  builtins, so `webmcpable` still installs with a single runtime dependency and
  browser bundles are unaffected. `webmcpable-cli` was never published, so no
  installs break.
  
  Run `npx webmcpable doctor` where you would have run `npx webmcpable-cli doctor`.
- f5ed130: `when` can return a reason string as well as a boolean. `false` still
  unregisters the tool; a string keeps it registered and refuses every call with
  that text, so an agent reads why a capability is unavailable instead of watching
  it vanish from the list.
