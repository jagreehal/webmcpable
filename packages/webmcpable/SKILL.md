---
name: webmcpable
description: Write WebMCP tools with webmcpable so an AI agent can drive a web app. Covers tool definitions, `when` gating, result shapes, framework adapters, the on-device Prompt API via `webmcpable/local`, and testing without a supporting browser, in Node or end-to-end in Playwright. Use when adding, reviewing, or debugging `window.toolManager`, `document.modelContext`, `tools()`, `useTools()`, `effectTools()`, `localTools()`, or anything WebMCP in a browser app, including what an agent sees over CDP (`agent-browser webmcp list|invoke`).
---

# webmcpable

Declare a web app's actions as tools an agent can call. They run in the page, on
the existing application logic, in the user's session — no keys, no scraping.

```bash
npm install webmcpable
```

## A tool

```ts
import { tools } from 'webmcpable'
import * as z from 'zod'

const registry = tools({
  checkout: {
    description: 'Check out the current cart and place the order.',
    when: () => cart.items.length > 0,
    input: z.object({ address: z.string().describe('Delivery address') }),
    execute: ({ address }) => placeOrder(address),
  },
})

await registry.mount()
```

`mount()` registers, `revalidate()` re-evaluates every `when`, `unmount()`
aborts, including a `mount()` still in progress. All three no-op when the browser has neither `window.toolManager` nor `document.modelContext`, so this
is safe to ship to every browser.

`confirm` on a tool asks before that one runs, whatever the registry says — put
it on `delete_account` rather than on every mutation. It wins over
`readOnlyHint`. `onCall` on the registry reports every resolved call as
`{ name, input, result, ms }`, where `result` is what the agent got, as text,
refusals included, for logging an agent's traffic in production.

`input` takes Zod 4, ArkType, any Standard JSON Schema (such as Effect via
`Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(...))`), or raw JSON
Schema. A schema that also implements Standard Schema validates the input, and
`execute` gets the decoded value. Raw JSON Schema, and a schema with only
Standard JSON Schema, get a check of top-level `required` fields, and `execute`
gets the arguments as sent. Standard Schema alone cannot produce the JSON Schema
registration needs, so convert Valibot with `@valibot/to-json-schema` and pass
the result.

## What the browser does that you would not expect

Measured in Chrome 151/152. This is why the library exists; do not hand-roll
`registerTool`.

| You write | Chrome gives the agent |
| --- | --- |
| `{ content: [{ type: 'text', text: 'Added' }] }` | the MCP wrapper, unparsed, as a JSON string |
| `return undefined` | `"undefined"`, literally |
| `throw new Error('out of stock')` | `UnknownError: Tool was executed but the invocation failed` |
| `annotations: { destructiveHint: true }` | nothing — discarded at registration |
| `executeTool(tool, '{"q":"x"}')` | `TypeError` in Chrome 155, which takes an object. Chrome 152-154 took the string |

`webmcpable` normalizes all of these: return a string, a JSON-compatible value,
or `undefined`, and throw normally — the agent reads `Error: out of stock`.

Set `outputSchema` (JSON Schema or a Standard Schema) to describe a successful
result. Chrome 160 and later hand it to the agent. Refusals and errors still
return text, so say what went wrong there.

The registry calls `waitForToolsUntil()` in Chrome 160 while it registers tools.
You need to call it only for tools you register with `registerTool()`. If tools
mount from a module script, after an `await`, or in a framework effect, inline
`readinessScript` in `<head>` so agents wait for the first `mount()`.

Chrome 161 registers tools through `window.toolManager`, and the registry uses
it when present. A tool's title, description, schemas and annotations go in
`naturalLanguageProperties`, and a tool without `outputSchema` sends `{}`. Older
Chrome registers through `document.modelContext`. `getTools()` and `executeTool()`
stay on `document.modelContext` in both. Chrome 162 adds the draft's replacements,
`ToolSource` and `Tool.execute()`.

The registry translates annotations and `exposedTo` to the names Chrome 162 and
the draft use (`effectHint`, `outputTrustHint`, `audienceHint`,
`exposedToOrigins`). Write the `webmcpable` names below.

Only four annotations exist: `readOnlyHint`, `untrustedContentHint`,
`consequentialHint`, and `debugging`. Set `untrustedContentHint` on any tool
returning user content or fetched data, and `consequentialHint` on tools that
pay, book, delete, or send. Leave it off navigation tools. Set
`readOnlyHint: false` on a tool that changes the page's state: Chrome 162 tells
the agent it modifies something. Omit the other hints rather than set them to
`false`, and keep `readOnlyHint: true` and `consequentialHint` off the same tool.

## What an agent sees, which is not what the page sees

An agent is not in the page. It drives Chrome's CDP `WebMCP` domain from
outside — `agent-browser webmcp list | invoke | result | cancel` is the
reference client. Measured in Chrome 152:

| In the page | What the client gets |
| --- | --- |
| `return { count: 3 }` | `output: { "count": 3 }`, structured — webmcpable returns data and Chrome keeps it |
| `return undefined` | `output: "Operation succeeded"`, or `""` in Chrome 162 |
| `throw new Error('out of stock')` | `status: "Completed"`, `output: "Error: out of stock"` |
| a tool registered in a same-origin child frame | nothing — never advertised, no error |

The third row is deliberate: Chrome erases a thrown message in the page, so
webmcpable returns it as text. A client watching `status` alone will not see the
failure. Say what went wrong in the returned text.

**`execute`'s second argument.** Chrome 154 and later call `execute` with
`(input, { signal })`. Chrome 152 and 153 pass the input alone, so webmcpable
supplies `{ signal }` there and the documented signature works in both.

**When the signal aborts.** It aborts on `unmount()` or on a `revalidate()` where
`when` stopped holding. From Chrome 154 it also aborts when a client cancels the
invocation. On 152 and 153 a cancel reaches the client only, so give
long-running handlers their own timeout.

**Iframes.** A child frame needs `allow="tools"` to register at all, and a
same-origin child's tools still never reach a client attached to the top-level
page. Register from the top-level document.

**Client ceilings.** agent-browser caps input at 1 MB, output at 2 MB, and 512
tools, refusing rather than truncating.

## Rules to follow when writing tools

**Gate on what the user can actually do.** A tool the agent cannot use is worse
than no tool. `when` returning `false` unregisters it; returning a **string**
keeps it listed and refuses every call with that reason, so the agent can explain
the gap instead of watching a tool vanish.

```ts
export_report: {
  description: 'Export this report as a CSV.',
  when: () => plan.exports || 'Exports are not included in this workspace plan.',
  execute: exportReport,
}
```

**Return what changed, not that something changed.** `'Filters updated'` forces a
second call that races your render. Return the new state from the tool that made
it.

**Defer navigation.** A navigating tool unloads the document that still owes the
agent a result. Resolve first, navigate from a task:

```ts
execute: ({ id }) => {
  setTimeout(() => location.assign(`/product/${id}`), 0)
  return `Opening ${id}.`
}
```

**Never interpolate user or fetched content into a `description`.** That is how
page content becomes text the agent reads as instruction. `doctor` fails the
build on it.

## Framework adapters

`useTools(defs)` from `webmcpable/react`, `/vue`, or `/svelte` registers on
mount, unregisters on unmount, and revalidates as the framework updates — no
manual `revalidate()`. React supports StrictMode; Vue tracks via `watchEffect`;
Svelte runs on `$effect` (use `$effect.root` for app-level tools).

`effectTools(defs, { watch: [ref] })` from `webmcpable/effect` accepts Effect
handlers, preserves typed failures, and revalidates when a watched ref changes.

## The same tools, on-device

Chrome's Prompt API (Gemini Nano in the page, behind
`chrome://flags#prompt-api-tool-use`) takes tools in a shape `localTools()`
produces from the identical definitions:

```ts
import { localTools } from 'webmcpable/local'

const session = await LanguageModel.create({ tools: localTools(defs) })
await session.prompt('Add two coffees to my cart and check out.')
```

`when`, input validation and `confirm` behave the same on both paths. Two
differences: there is nothing to revalidate — a session holds the tools it was
created with, so rebuild the array per `create()`/`clone()` (a stale array still
refuses at call time, so it cannot run something the user can no longer do) — and
`exposedTo`/`annotations` are WebMCP's, so the Prompt API ignores them except
`readOnlyHint`, which still decides whether `confirm` asks.

Prompt API tool use is undocumented outside the explainer and is not covered by
the conformance lane. Treat the shape as provisional.

## The same tools, in the page's own chat

An assistant inside the page reaches the same tools in any browser. Declare them
once with `defineTools()` (it returns its argument and keeps handler inference),
register them with `tools(defs)`/`useTools(defs)` for outside agents, and give
the chat loop `localTools(defs)`:

```ts
const page = () => localTools(defs)                 // rebuild per turn: follows `when`
const body = JSON.stringify({ messages, tools: page() })   // JSON drops `execute`
const tool = page().find((t) => t.name === call.toolName)
const output = tool
  ? await tool.execute(call.input, { signal: stop.signal })
  : `${call.toolName} is not available right now.`
```

`signal` is the chat's stop button: it reaches `execute` and the `confirm`
function, and a cancelled call returns `<name> was cancelled.`. A yes runs the
tool only while the call is live and `when` holds. See `examples/ai-sdk-shop`
for the loop with the AI SDK.

## Test without a browser

```ts
import { installTestModelContext } from 'webmcpable/testing'

const mc = installTestModelContext()
await registry.mount()

const [tool] = await document.modelContext.getTools()
await document.modelContext.executeTool(tool, { address: '12 High St' })

expect(mc.calls).toEqual([
  { name: 'checkout', input: { address: '12 High St' }, result: 'Order placed' },
])
```

It reproduces Chrome 160's `Tool` objects, along with object arguments,
`(input, { signal })` calls, annotation normalization, serialization, error
handling and lexicographical ordering. Back it with a
conformance lane against real Chrome (`pnpm --filter webmcpable test:conformance`
in this repo), including one case driven over CDP the way an agent drives it —
in-page and out-of-process are not the same code path.

Chrome 158 and later return `Tool` objects from `getTools()`:

- Read each member you need. `JSON.stringify(tool)` gives `{}`, and a spread
  copies no members.
- Use `tool.source ?? tool.window`. Chrome 160 renames `window` to `source`.
- Expect null for `inputSchema`, `outputSchema` and `annotations` a tool omits
  in Chrome 160.
- Pass `executeTool()` the `Tool` you got from `getTools()`. A copy gives a
  `TypeError`, and a `Tool` you have since unregistered gives a `NotFoundError`.

The fake also installs the draft's `ToolSource` and `Tool.execute()`, as in Chrome
162. `new ToolSource(window).tools` starts empty and fills before its `change`
event. `tool.execute(input)` resolves to a JSON value and rejects with a
`ToolExecutionError` when the handler throws.

For an end-to-end test, the fake has to be in the *browser*, not the test
process — and Playwright's bundled Chromium has no WebMCP at all. Use
`webmcpable/testing/playwright`, which injects it with `addInitScript`:

```ts
import { expect, test } from 'webmcpable/testing/playwright'

test('the agent and the user share one cart', async ({ modelContext, page }) => {
  await page.goto('/cart')

  const result = await modelContext.callTool('add_to_cart', { qty: 2, sku: 'espresso' })

  expect(JSON.parse(result)).toEqual({ sku: 'espresso', total: 2 })
  await expect(page.getByTestId('cart-count')).toHaveText('2')
})
```

Always assert the UI too. A tool that reports success over a cart that never
changed has told the agent a lie, and nothing else catches it. `getTools()`
here returns `inputSchema` as an object on any Chrome, and
`calls()` is what the agent did. `installTestModelContext(page)` is the same
thing for a suite with its own fixtures — call it before the first `goto`.

`toolSchemas()` writes the registry's schemas to a file for
`webmcp-evals`;
`JSON.stringify(await getTools())` gives `{}` for each tool.

## Prove it before shipping

Deterministic tests answer "does the tool work". They do not answer "will a
model pick it". For a workflow that matters, keep an artifact next to it:

```text
artifacts/<domain>/<task>/
  manifest.json     goal, required page state, expected calls, expected UI change, excluded secrets
  evals.json        cases for webmcp-evals
  eval-report.md    results, including one contaminated-description case
```

Compare at least one task against plain accessibility-tree automation and record
success, tool calls, latency and tokens — that comparison is the reason to ship
tools at all. If no model runtime is available, record what was missing and mark
the comparison blocked rather than claiming it passed.

## Check it

```bash
npx webmcpable doctor        # browser and draft hazards in your source
npx webmcpable spec-check    # drift alarm against the live draft WebIDL
```

`mountDebugPanel()` from `webmcpable/debug` shows each tool next to the result
string an agent actually receives, flags MCP envelopes, thin descriptions,
descriptions phrased as orders, and a document that is a child frame, and
journals resolved calls. Chrome DevTools has an Application > WebMCP pane, and
Lighthouse runs "Agentic browsing" audits. To try the tools by hand, enable
`chrome://flags/#enable-webmcp-testing` in Chrome 155 or later.

## Security boundary

The user's only checkpoint is the browser's consent dialogue, which the page
cannot influence: a `Tool` carries no reference to the code behind it.
`webmcpable` keeps an honest site honest: refusal at execution time when `when`
stops holding, re-registration when a descriptor changes, `{ titles: 'off' }` to
withhold a friendlier label, and `confirm` as a second check bound to the
resolved name and arguments. None of it stops prompt injection.
