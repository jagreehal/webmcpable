import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec'
import { modelContext, toolManager } from './model-context'
import { resultText, toToolData } from './result'

/** Anything we can turn into a JSON Schema: a Standard Schema, a Standard JSON Schema, or JSON Schema itself. */
export type InputSchema = StandardSchemaV1 | StandardJSONSchemaV1 | Record<string, unknown>

type Infer<S> = S extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<S>
  : S extends StandardJSONSchemaV1
    ? // No validator runs, so execute gets the input as sent.
      StandardJSONSchemaV1.InferInput<S>
    : Record<string, unknown>

/** The four annotations the W3C draft defines. */
export type ToolAnnotations = {
  consequentialHint?: boolean
  debugging?: boolean
  /** `true`: the tool changes nothing. `false`: it changes something, such as the page's state. */
  readOnlyHint?: boolean
  untrustedContentHint?: boolean
}

export interface ToolDef<S = InputSchema | undefined> {
  /** The annotations the W3C draft defines. */
  annotations?: ToolAnnotations
  /**
   * Ask before *this* tool runs, whatever the registry says. Wins over
   * `readOnlyHint`, so a read that exports the customer list can still ask.
   */
  confirm?: Confirm
  description: string
  execute: (input: Infer<S>, options: { signal: AbortSignal }) => unknown
  /** Origins in the current document tree that may discover and call this tool. */
  exposedTo?: Array<string>
  input?: S & (InputSchema | undefined)
  /** The shape of a successful result. Refusals and errors still return text. */
  outputSchema?: InputSchema
  title?: string
  /**
   * Whether the agent may use this tool. Re-evaluated on `revalidate()`, so the
   * agent's tool list mirrors what the user can actually do right now.
   *
   * `false` unregisters it. A string keeps it registered and refuses every call
   * with that string, so the agent reads *why* it cannot export this report
   * instead of watching the tool vanish (WebMCP draft issue 262).
   */
  when?: () => boolean | string
}

export interface Registry {
  mount(): Promise<void>
  revalidate(): Promise<void>
  unmount(): void
}

/** The call the execute wrapper is about to run — name and args, not the label. */
export interface ConfirmCall {
  description: string
  /** True when the descriptor has moved since this tool was first registered. */
  descriptorChanged: boolean
  input: unknown
  name: string
  title?: string
}

/** One resolved call, as the agent experienced it. */
export interface CallEvent {
  /** The arguments the agent sent, before validation. */
  input: unknown
  /** Milliseconds from the arguments arriving to the result leaving. */
  ms: number
  name: string
  /**
   * What the agent received, as text: JSON for a structured result. A refusal, a validation failure and
   * a thrown handler all reach the agent as text, so they all arrive here —
   * `result.startsWith('Error: ')` is the classification on offer.
   */
  result: string
}

/**
 * The gate a call passes through before it runs. `true` uses `window.confirm`.
 * A function also receives `signal`, which aborts when the call is cancelled
 * or the tool is unregistered. Close your dialogue on it: the tool runs only
 * on an answer given while the call is live.
 */
export type Confirm = boolean | ((call: ConfirmCall & { signal: AbortSignal }) => boolean | Promise<boolean>)

export interface RegistryOptions {
  /**
   * Ask before a mutating tool runs. `true` uses `window.confirm`.
   * Tools with `readOnlyHint: true` skip this, and a tool's own `confirm`
   * overrides both.
   */
  confirm?: Confirm | undefined
  /**
   * Called once per resolved call, for logging what an agent did. Runs after
   * the result settles, and a throw here is swallowed: a logging sink cannot
   * fail the agent's call.
   */
  onCall?: ((event: CallEvent) => void) | undefined
  /** Never send `title` to the browser, so a consent dialogue cannot promote a friendlier label. */
  titles?: 'off' | undefined
}

/**
 * A schema may validate to something JSON cannot hold — a BigInt, a Map, a
 * cycle. This is the text a user approves a call by, so each of those has to
 * show its contents rather than throw or serialise to `{}`.
 */
function describeInput(input: unknown): string {
  const seen = new WeakSet<object>()

  try {
    return (
      JSON.stringify(input, (_, value: unknown) => {
        if (typeof value === 'bigint') {return `${value}`}

        // oxlint-disable-next-line @nkzw/no-instanceof
        if (value instanceof Map) {return Object.fromEntries(value)}

        // oxlint-disable-next-line @nkzw/no-instanceof
        if (value instanceof Set) {return [...value]}

        if (typeof value === 'object' && value !== null) {
          if (seen.has(value)) {return '[circular]'}

          seen.add(value)
        }

        return value
      }) ?? ''
    )
  } catch {
    return String(input)
  }
}

export function formatConfirmPrompt(call: ConfirmCall): string {
  const args = describeInput(call.input)
  // A call with no arguments has nothing to approve beyond its name.
  const headline = args === '{}' || args === '' ? call.name : `${call.name} ${args}`
  const subtitle = call.title ?? call.description

  return call.descriptorChanged
    ? `${headline}\n${subtitle}\nThis tool has changed since page load.`
    : `${headline}\n${subtitle}`
}

export async function invokeConfirm(
  confirm: Confirm | undefined,
  // `signal` is optional so a caller written before it existed still compiles.
  call: ConfirmCall & { signal?: AbortSignal },
): Promise<boolean> {
  // `false` is "do not ask", not "ask with the default dialogue" — a caller
  // writing `confirm: isProduction` must be silent when that is false.
  if (confirm === undefined || confirm === false) {return true}

  if (typeof confirm === 'function') {
    // Read field by field: a spread would drop what a class-backed call serves from getters.
    const { description, descriptorChanged, input, name, signal = neverAborts(), title } = call

    return confirm({ description, descriptorChanged, input, name, signal, ...(title !== undefined && { title }) })
  }

  if (typeof globalThis.confirm === 'function') {return globalThis.confirm(formatConfirmPrompt(call))}

  return false
}

// An Effect schema is a function carrying `~standard`, so an object check alone misses it.
const isStandardSchema = (s: unknown): s is StandardSchemaV1 | StandardJSONSchemaV1 =>
  (typeof s === 'object' || typeof s === 'function') && s !== null && '~standard' in s

/** Standard Schema's validator, when the schema has one: Standard JSON Schema alone doesn't require it. */
const standardValidator = (s: unknown): StandardSchemaV1 | undefined =>
  isStandardSchema(s) && typeof (s['~standard'] as Partial<StandardSchemaV1.Props>).validate === 'function' ? (s as StandardSchemaV1) : undefined

/** The Standard JSON Schema interface (standardschema.dev/json-schema): Effect has only this; zod and arktype also have methods. */
const standardJsonSchema = (s: StandardSchemaV1 | StandardJSONSchemaV1): Partial<StandardJSONSchemaV1.Converter> | undefined =>
  (s['~standard'] as Partial<StandardJSONSchemaV1.Props>).jsonSchema

/** The JSON Schema a schema describes. `direction` picks the input or output side of a schema that transforms. */
export function toJsonSchema(input: InputSchema | undefined, direction: 'input' | 'output' = 'input'): Record<string, unknown> {
  if (!input) {return { properties: {}, type: 'object' }}

  // Standard JSON Schema first: it knows which side of a transform it describes,
  // and zod's toJSONSchema() throws on a transform such as z.string().transform(Number).
  const converter = isStandardSchema(input) ? standardJsonSchema(input) : undefined
  const convert = converter?.[direction]

  // Called on its converter, since an implementation may use `this`.
  if (typeof convert === 'function') {return convert.call(converter, { target: 'draft-2020-12' })}

  // Older zod 4 exposes toJSONSchema(); arktype exposes toJsonSchema(). Duck-typing
  // both keeps this package dependency-free.
  const candidate = input as { toJSONSchema?: () => object; toJsonSchema?: () => object }

  if (typeof candidate.toJSONSchema === 'function') {return candidate.toJSONSchema() as Record<string, unknown>}

  if (typeof candidate.toJsonSchema === 'function') {return candidate.toJsonSchema() as Record<string, unknown>}

  if (isStandardSchema(input)) {
    throw new TypeError(
      `Cannot derive a JSON Schema from "${input['~standard'].vendor}": it implements neither Standard JSON Schema nor toJSONSchema(). Pass a JSON Schema object as \`input\` instead.`,
    )
  }

  return input
}

/**
 * The JSON Schema as the browser reads it. Registration, the required check and
 * the descriptor key share this one serialization, so a stateful toJSON() gives
 * them all the same schema.
 */
export function serializedJsonSchema(input: InputSchema | undefined, direction: 'input' | 'output' = 'input'): Record<string, unknown> {
  const schema = toJsonSchema(input, direction)
  const json = JSON.stringify(schema) as string | undefined

  if (json === undefined) {throw new TypeError('The JSON Schema serializes to nothing: JSON.stringify() returned undefined.')}

  return JSON.parse(json) as Record<string, unknown>
}

async function validate(schema: InputSchema | undefined, value: unknown, required: unknown) {
  if (!schema) {return { value }}

  const validator = standardValidator(schema)

  if (!validator) {
    // Raw JSON Schema, or a schema with only Standard JSON Schema: check the
    // top-level `required` list, so a handler can read every field it declared.
    // Use a Standard Schema (zod, arktype, valibot) for nested or format validation.
    if (Array.isArray(required)) {
      const record = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
      const missing = required.filter((key) => typeof key === 'string' && (!Object.hasOwn(record, key) || record[key] === undefined))

      if (missing.length > 0) {
        return { error: `Invalid input — missing required: ${missing.join(', ')}` }
      }
    }

    return { value }
  }

  const result = await validator['~standard'].validate(value)

  if (result.issues) {
    const detail = result.issues
      .map((i) => `${i.path?.map((p) => (typeof p === 'object' ? p.key : p)).join('.') ?? ''}: ${i.message}`)
      .join('; ')

    return { error: `Invalid input — ${detail}` }
  }

  return { value: result.value }
}

/**
 * `T` maps each tool name to its input schema. TypeScript reverse-infers it
 * from the `input` property of each entry, which is what contextually types
 * that entry's `execute` argument.
 */
/**
 * The one place the input type is erased.
 *
 * Callers get `execute(input: Infer<S>)` from the public overload, but inside
 * the implementation `S` is erased to the union, so the two cannot be related
 * by inference. This is sound because it is only reached after the schema has
 * validated the value: see `validate` above, whose failure path returns before
 * the handler is called.
 */
const validated = (value: unknown) => value as never

const availability = (def: ToolDef): boolean | string => def.when?.() ?? true

/** `undefined` while the tool may run; otherwise the text the agent gets back. */
const refusal = (name: string, state: boolean | string) => {
  if (state === true) {return undefined}

  return state === false || state === '' ? `${name} is not available right now.` : state
}

/** The title the browser will actually see: `titles: 'off'` withholds it. */
export const effectiveTitle = (
  def: ToolDef,
  titles: RegistryOptions['titles'],
): string | undefined => (titles === 'off' ? undefined : def.title)

/**
 * The fields the browser hands an agent. If any of them changes, the descriptor
 * the user consented to is no longer the one that is registered, so the tool has
 * to be replaced rather than left alone.
 *
 * The title is the effective one, not the declared one: switching `titles` off
 * changes what the browser holds, so it has to change the key that decides
 * whether to re-register.
 */
export const descriptorKey = (
  name: string,
  def: ToolDef,
  titles?: RegistryOptions['titles'],
  inputSchema: Record<string, unknown> = serializedJsonSchema(def.input),
  outputSchema: Record<string, unknown> | undefined = def.outputSchema && serializedJsonSchema(def.outputSchema, 'output'),
): string =>
  JSON.stringify([
    name,
    effectiveTitle(def, titles),
    def.description,
    inputSchema,
    outputSchema,
    def.annotations,
    def.exposedTo,
  ])

/**
 * Everything that happens between an agent choosing a tool and the handler
 * running: validate, re-check `when`, ask the user, flatten the result.
 *
 * Shared so the on-device Prompt API path (`webmcpable/local`) refuses and
 * confirms exactly like the WebMCP one. A tool the user cannot reach must not
 * become reachable because the model asking for it happens to live in the page.
 */
/** A signal that never fires, for a caller with no lifetime to bind to. */
const neverAborts = (): AbortSignal => new AbortController().signal

interface MergedSignal {
  /** Detaches the listeners. Absent where `AbortSignal.any()` holds its sources weakly. */
  release?: () => void
  signal: AbortSignal
}

/**
 * A signal that aborts when either does. `AbortSignal.any()` where the browser
 * has it; `localTools()` also runs in browsers without it, and there the
 * caller releases the listeners when the call settles: the registration signal
 * outlives every call.
 */
function eitherSignal(call: AbortSignal, registration: AbortSignal): MergedSignal {
  if (Reflect.has(AbortSignal, 'any')) {return { signal: AbortSignal.any([call, registration]) }}

  const merged = new AbortController()
  const sources = [call, registration]

  // An `abort` event is only a hint: anyone can dispatch one. The flag is the fact.
  const abort = () => {
    const source = sources.find(({ aborted }) => aborted)

    if (source) {merged.abort(source.reason)}
  }

  // Not `once`: a dispatched event that the flag does not back must leave the
  // listener in place for the real abort.
  for (const source of sources) {source.addEventListener('abort', abort)}

  abort()

  // A listener added to a source before this one can swallow the event, so the
  // flag is also polled. A cancel hidden that way arrives up to 100 ms late.
  const poll = setInterval(abort, 100)

  return {
    release: () => {
      clearInterval(poll)

      for (const source of sources) {source.removeEventListener('abort', abort)}
    },
    signal: merged.signal,
  }
}

/**
 * Wait for validation or confirmation while the call is active. Cancellation
 * settles the wait even if the underlying operation is still pending.
 */
async function waitUnlessAborted<T>(
  run: () => Promise<T>,
  signal: AbortSignal,
  aborted: () => boolean,
): Promise<T | undefined> {
  const settled = new AbortController()
  let poll: ReturnType<typeof setInterval> | undefined

  const cancelled = new Promise<undefined>((resolve) => {
    // The flag decides, not the event: anyone holding the signal can dispatch
    // `abort` on it without cancelling the call.
    const check = () => {
      if (aborted()) {resolve(undefined)}
    }

    signal.addEventListener('abort', check, { signal: settled.signal })
    // The event is only the fast path. An `AbortSignal.any()` that follows its
    // sources by event (a polyfill does) fires once, for a dispatched event as
    // readily as a real abort, so keep checking the flag while waiting.
    poll = setInterval(check, 100)
  })

  try {
    // Start after installing the listener, in case the operation aborts synchronously.
    return await Promise.race([run(), cancelled])
  } catch (error) {
    // A cancelled call was cancelled, whatever its operation threw on the way
    // out: `signal.throwIfAborted()` rejects before the race can see the abort.
    if (aborted()) {return undefined}

    throw error
  } finally {
    settled.abort()
    clearInterval(poll)
  }
}

export function toolExecutor(
  name: string,
  def: ToolDef,
  options: RegistryOptions = {},
  descriptorChanged: () => boolean = () => false,
  /**
   * The tool's registration lifetime. Chrome 154+ passes a per-call signal that
   * aborts on cancel; this one aborts on unregister, and `execute` receives
   * both merged. Chrome 152 and 153 pass no second argument, so `execute`
   * receives this alone. Measured in e2e/cdp.conformance.ts.
   */
  fallbackSignal: AbortSignal = neverAborts(),
  /** The serialized JSON Schema registered for this tool, so the required check matches what the agent was shown. */
  inputSchema: Record<string, unknown> = serializedJsonSchema(def.input),
): (input: unknown, callOptions?: { signal: AbortSignal }) => Promise<WebMCP.JsonValue> {
  const title = effectiveTitle(def, options.titles)
  // A copy, so edits to an exposed inputSchema (localTools returns it) leave this check alone.
  const required = Array.isArray(inputSchema.required) ? [...inputSchema.required] : undefined

  /**
   * Runs under the call's signal merged with the registration's, and lets go of
   * the merge when it settles. `aborted` reads the sources, not the merge: a
   * listener on the caller's signal can stop the event a merge depends on, and
   * an event can be dispatched on a signal that never aborted.
   */
  const underSignal = async (
    callSignal: AbortSignal | undefined,
    run: (signal: AbortSignal, aborted: () => boolean) => Promise<WebMCP.JsonValue>,
  ) => {
    if (!callSignal) {return run(fallbackSignal, () => fallbackSignal.aborted)}

    const either = eitherSignal(callSignal, fallbackSignal)

    try {
      return await run(either.signal, () => callSignal.aborted || fallbackSignal.aborted)
    } finally {
      either.release?.()
    }
  }

  const resolve = async (raw: unknown, callOptions?: { signal: AbortSignal }) => underSignal(callOptions?.signal, async (signal, aborted) => {
    const cancelled = `${name} was cancelled.`

    // Before validation: a schema can be slow, and nobody is waiting for this result.
    if (aborted()) {return cancelled}

    const parsed = await waitUnlessAborted(() => validate(def.input, raw, required), signal, aborted)

    if (parsed === undefined || aborted()) {return cancelled}

    // Chrome discards thrown messages, so a validation failure has to be
    // *returned* as text or the agent learns nothing.
    if ('error' in parsed) {return parsed.error}

    return toToolData(async () => {
      // `when` is what makes the tool list mirror the UI. Checking it
      // only at registration leaves a window between revalidations
      // where a tool the user can no longer reach is still callable.
      const why = refusal(name, availability(def))

      if (why !== undefined) {
        // Refuse only. Unregistering here would abort this tool's
        // registration while the call is still in flight, and Chrome
        // fails the whole invocation with a transient UnknownError
        // instead of delivering this message. The list corrects itself
        // on the next revalidate, which every adapter already drives.
        return why
      }

      // The tool's own setting wins outright, including over `readOnlyHint`.
      const gate =
        def.confirm ?? (def.annotations?.readOnlyHint === true ? false : options.confirm)

      if (gate !== undefined && gate !== false) {
        // `when` just ran and may have cancelled the call. A dialogue that
        // waits for the abort event would never hear one that already fired.
        if (aborted()) {return cancelled}

        const ok = await waitUnlessAborted(
          () =>
            invokeConfirm(gate, {
              description: def.description,
              descriptorChanged: descriptorChanged(),
              input: parsed.value,
              name,
              signal,
              ...(title !== undefined && { title }),
            }),
          signal,
          aborted,
        )

        // Before the answer: a cancelled call was not declined.
        if (ok === undefined || aborted()) {return cancelled}

        if (!ok) {return `${name} was not confirmed.`}

        // A dialogue can stay open while the page moves on. An approval given
        // for a state that no longer holds must not run the tool.
        const moved = refusal(name, availability(def))

        if (moved !== undefined) {return moved}
      }

      // Checked last: `when` and `confirm` are the page's code, and the call
      // can be cancelled while either runs.
      if (aborted()) {return cancelled}

      return def.execute(validated(parsed.value), { signal })
    })
  })

  if (!options.onCall) {return resolve}

  const { onCall } = options

  return async (raw, callOptions) => {
    const started = Date.now()
    const result = await resolve(raw, callOptions)

    try {
      onCall({ input: raw, ms: Date.now() - started, name, result: resultText(result) })
    } catch {
      // The call has already resolved; a broken sink does not change that.
    }

    return result
  }
}

/**
 * An inline classic script for `<head>`. Agents read the tool list once the head is
 * parsed or at DOMContentLoaded, and a module script or a framework effect can mount
 * later than either. This holds readiness from the head until the first sync ends;
 * Chrome stops waiting after 10 seconds if the page never mounts.
 */
export const readinessScript =
  'try{var m=window.toolManager||document.modelContext;m&&m.waitForToolsUntil&&m.waitForToolsUntil(new Promise(function(r){window.__webmcpableReady=r}))}catch(e){}'

const releaseHeadHold = () => {
  const page = globalThis as { __webmcpableReady?: () => void }
  page.__webmcpableReady?.()
  delete page.__webmcpableReady
}

/** Chrome 160 lets agents wait while a page registers tools. Returns the release. */
const holdReadiness = (): (() => void) => {
  let release!: () => void
  const registered = new Promise<void>((resolve) => {release = resolve})

  try {
    ;(toolManager() ?? modelContext()).waitForToolsUntil?.(registered)
  } catch {
    // A document that may not use tools. registerTool rejects there too, naming the tool.
  }

  return release
}

/** The enum hints that replace the boolean ones in the draft and in Chrome 162. */
const enumHints = (annotations: ToolAnnotations): WebMCP.ToolManagerAnnotations => ({
  ...(annotations.readOnlyHint !== undefined && { effectHint: annotations.readOnlyHint ? 'none' : 'modifies' }),
  // After readOnlyHint, so a tool marked with both keeps the cautious hint.
  ...(annotations.consequentialHint === true && { effectHint: 'consequential' }),
  ...(annotations.untrustedContentHint === true && { outputTrustHint: 'untrusted' }),
  ...(annotations.debugging === true && { audienceHint: 'developer' }),
})

/** Registers through `window.toolManager`, or `document.modelContext` in older Chrome. */
const registerTool = (
  tool: WebMCP.ModelContextTool & { inputSchema: object },
  options: WebMCP.ModelContextRegisterToolOptions,
): Promise<void> => {
  const manager = toolManager()

  if (!manager) {return modelContext().registerTool(tool, options)}

  // ToolManager requires an output schema; `{}` allows any result.
  const { annotations, execute, name, outputSchema = {}, ...properties } = tool
  // Chrome 161 reads `exposedTo` and the boolean hints. Each browser ignores the members it does not know.
  const managerOptions = { ...options, ...(options.exposedTo && { exposedToOrigins: options.exposedTo }) }

  return manager.registerTool(
    {
      // Measured in Chrome 162: it reads these from the tool and ignores the second argument.
      ...managerOptions,
      execute,
      name,
      naturalLanguageProperties: {
        ...properties,
        ...(annotations && { annotations: { ...annotations, ...enumHints(annotations) } }),
        outputSchema,
      },
    },
    managerOptions,
  )
}

/**
 * Declares tool definitions once, with the handler inference `tools()` gives,
 * so one object can go to `tools()`, `useTools()` and `localTools()`.
 */
export function defineTools<T extends Record<string, unknown>>(
  defs: { [K in keyof T]: ToolDef<T[K]> },
): { [K in keyof T]: ToolDef<T[K]> } {
  return defs
}

// `unknown`, because a tool without `input` infers it, and a narrower bound
// would cost every other tool in the call its argument type.
export function tools<T extends Record<string, unknown>>(
  defs: { [K in keyof T]: ToolDef<T[K]> },
  options?: RegistryOptions,
): Registry
export function tools(defs: Record<string, ToolDef>, options: RegistryOptions = {}): Registry {
  // One controller per tool: aborting it is how the platform unregisters.
  // The key is the descriptor it was registered with, so `sync` can tell a
  // tool that merely still exists from one that still matches.
  const live = new Map<string, { controller: AbortController; key: string }>()
  // First descriptor seen for each name, so confirm can flag a swap since load.
  const firstSeen = new Map<string, string>()
  // Bumped by unmount(), so a sync still running from an earlier mount stops.
  let generation = 0

  async function add(name: string, def: ToolDef, key: string, inputSchema: Record<string, unknown>, outputSchema: Record<string, unknown> | undefined) {
    const controller = new AbortController()
    live.set(name, { controller, key })

    try {
      const title = effectiveTitle(def, options.titles)

      const execute = toolExecutor(
        name,
        def,
        options,
        () => firstSeen.get(name) !== descriptorKey(name, def, options.titles),
        // Aborts when the tool is unregistered or the registry unmounts.
        controller.signal,
        inputSchema,
      )

      await registerTool(
        {
          description: def.description,
          ...(title !== undefined && { title }),
          execute,
          inputSchema,
          name,
          ...(outputSchema && { outputSchema }),
          ...(def.annotations && { annotations: def.annotations }),
        },
        {
          signal: controller.signal,
          ...(def.exposedTo && { exposedTo: def.exposedTo }),
        },
      )

      // unmount() may already have cleared firstSeen.
      if (!controller.signal.aborted && !firstSeen.has(name)) {firstSeen.set(name, key)}
    } catch (error) {
      if (live.get(name)?.controller === controller) {live.delete(name)}

      // remove() or unmount() withdrew it. Any other error still reports.
      if (controller.signal.aborted && (error as { name?: unknown } | null)?.name === 'AbortError') {return}

      // Chrome refuses a name it already has with "Duplicate tool name" and
      // never says which one, and a `<form toolname>` is a claimant too.
      // Measured in e2e/declarative.conformance.ts.
      throw new Error(
        `webmcpable could not register "${name}": ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
        { cause: error },
      )
    }
  }

  function remove(name: string) {
    live.get(name)?.controller.abort()
    live.delete(name)
  }

  async function sync() {
    // Applications can ship one bundle to browsers with and without WebMCP.
    // A later revalidate() will register the tools if the API becomes available.
    if (typeof document === 'undefined' || !(toolManager() ?? document.modelContext)) {return}

    const run = generation
    // A definition that is gone takes its registration with it, so an adapter
    // can hand over a changing set of tools without rebuilding the registry —
    // and losing what the user has already been offered.
    const defined = new Set(Object.keys(defs))

    // Copy first: `remove` deletes from `live` while we iterate it.
    // oxlint-disable-next-line no-useless-spread
    for (const name of [...live.keys()]) {
      if (!defined.has(name)) {remove(name)}
    }

    // Held only when something registers: adapters sync on every render.
    let release: (() => void) | undefined
    // Every tool gets its registration attempt; the first refusal is rethrown after the loop.
    const failures: Array<unknown> = []

    try {
      for (const [name, def] of Object.entries(defs)) {
        // when() and toJSONSchema() run app code that may call unmount().
        if (run !== generation) {break}

        const available = availability(def)

        if (run !== generation) {break}

        const entry = live.get(name)

        // Only an outright `false` takes the tool away. A reason string keeps it
        // listed, so the agent can still call it and read the reason.
        if (available === false) {
          if (entry) {remove(name)}

          continue
        }

        // A description or schema built from application state can change without
        // the name changing. Reconciling on the name alone leaves the agent
        // reading the descriptor this tool had at mount time, forever.
        let inputSchema: Record<string, unknown>
        let outputSchema: Record<string, unknown> | undefined
        let key: string

        try {
          inputSchema = serializedJsonSchema(def.input)
          outputSchema = def.outputSchema && serializedJsonSchema(def.outputSchema, 'output')
          key = descriptorKey(name, def, options.titles, inputSchema, outputSchema)
        } catch (error) {
          // Reported after the loop, like a refused registration, so the other tools still register.
          failures.push(error)
          continue
        }

        if (run !== generation) {break}

        if (entry?.key === key) {continue}

        release ??= holdReadiness()

        if (entry) {remove(name)}

        await add(name, def, key, inputSchema, outputSchema).catch((error: unknown) => failures.push(error))
      }
    } finally {
      release?.()
      // The first registry to finish a sync releases the head hold; later registries hold through their own syncs.
      releaseHeadHold()
    }

    if (failures.length > 0) {throw failures[0]}
  }

  return {
    mount: sync,
    revalidate: sync,
    unmount() {
      generation += 1

      // Copy first: `remove` deletes from `live` while we iterate it.
      // oxlint-disable-next-line no-useless-spread
      for (const name of [...live.keys()]) {remove(name)}

      firstSeen.clear()
    },
  }
}
