import { resultText } from './result';
import { serializedJsonSchema, toolExecutor } from './tools';
import type { RegistryOptions, ToolDef } from './tools';

/**
 * A tool in the shape Chrome's Prompt API takes:
 * `LanguageModel.create({ tools })`. The same four fields the WebMCP draft
 * uses, with `inputSchema` already a JSON Schema object and `execute` already
 * returning the JSON string the explainer asks for.
 */
export interface LocalTool {
  description: string
  /** `signal` cancels the call: pass your chat's stop signal. The Prompt API passes none. */
  execute: (input: unknown, options?: { signal?: AbortSignal }) => Promise<string>
  inputSchema: Record<string, unknown>
  name: string
}

/**
 * The same tool definitions `tools()` registers with `document.modelContext`,
 * in the shape the on-device Prompt API wants.
 *
 * One declaration, both directions: a remote agent calling in through WebMCP,
 * and Gemini Nano running inside the page. `when`, input validation and the
 * `confirm` gate behave identically on both paths.
 *
 * ```ts
 * const session = await LanguageModel.create({ tools: localTools(defs) })
 * ```
 *
 * Unlike a `Registry` there is nothing to revalidate: the array is a snapshot
 * of what `when` allowed when it was built, and a session holds the tools it
 * was created with. Build it again per `create()` — or per `clone()` — to pick
 * up a change. A tool whose `when` turns false afterwards still refuses at call
 * time, so a stale array cannot run something the user can no longer do.
 */
export function localTools<T extends Record<string, unknown>>(
  defs: { [K in keyof T]: ToolDef<T[K]> },
  options?: RegistryOptions,
): Array<LocalTool>
export function localTools(
  defs: Record<string, ToolDef>,
  options: RegistryOptions = {},
): Array<LocalTool> {
  return Object.entries(defs).flatMap(([name, def]) => {
    // `false` takes the tool away; a reason string keeps it listed so the model
    // is told why, exactly as on the WebMCP path.
    if (def.when?.() === false) {return []}

    // The Prompt API hands `execute` the arguments and nothing else, and a
    // session has no registration to bind a lifetime to, so `toolExecutor`'s
    // own never-aborting fallback is exactly right here.
    const inputSchema = serializedJsonSchema(def.input)
    const execute = toolExecutor(name, def, options, undefined, undefined, inputSchema)

    return [
      {
        description: def.description,
        // The caller's own signal goes through untouched: the executor reads its
        // `aborted` flag, which no listener can suppress and no event can fake.
        execute: async (input, call) =>
          resultText(await execute(input, call?.signal ? { signal: call.signal } : undefined)),
        inputSchema,
        name,
      },
    ]
  })
}
