import { modelContext } from '../model-context'
import { isPotentiallyTrustworthyOrigin } from '../origin'
import { parseJson, resultText } from '../result'
import { readInputSchema } from '../schema'

/**
 * An in-memory `document.modelContext` that reproduces Chrome's real
 * behaviour — including its divergences from the W3C draft — with the draft's
 * `toolManager`, `ToolSource` and `Tool.execute()` beside it.
 *
 * Every quirk here is measured in e2e/CHROME-CONFORMANCE.md.
 * This is what lets tools run in tests and CI with no browser flag.
 */

export interface RecordedCall {
  input: unknown
  name: string
  result: string
}

interface Entry {
  annotations?: Record<string, unknown>
  description: string
  execute: (input: unknown, options?: { signal: AbortSignal }) => unknown
  inputSchema?: unknown
  name: string
  outputSchema?: unknown
  title?: string
}

type HandlerResult = Awaited<ReturnType<Entry['execute']>>

/** One `registerTool` call. Its identity stands in for Chrome's internal tool ID. */
interface Registration {
  inputSchema: string | undefined
  outputSchema: string | undefined
  tool: Entry
}

interface RegisterOptions {
  exposedTo?: Array<string>
  signal?: AbortSignal
}

const VALID_TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/

/** Chrome returns these four, and returns all four once any are sent. */
const normaliseAnnotations = (annotations: Record<string, unknown>) => ({
  consequentialHint: annotations['consequentialHint'] === true,
  debugging: annotations['debugging'] === true,
  readOnlyHint: annotations['readOnlyHint'] === true,
  untrustedContentHint: annotations['untrustedContentHint'] === true,
})

/** The enum hints a `ToolSource` returns, all three once any annotations are sent. */
const enumAnnotations = (annotations: NonNullable<Entry['annotations']>) => ({
  audienceHint: annotations['audienceHint'] ?? 'unknown',
  effectHint: annotations['effectHint'] ?? 'unknown',
  outputTrustHint: annotations['outputTrustHint'] ?? 'unknown',
})

const hasMessage = (value: unknown): value is { message: unknown } =>
  typeof value === 'object' && value !== null && 'message' in value

/** What `Tool.execute()` rejects with when the handler throws. The draft gives it no public constructor. */
class ToolExecutionError extends DOMException {
  override readonly cause: unknown

  constructor(cause: unknown) {
    super(String(hasMessage(cause) ? cause.message : cause), 'ToolExecutionError')

    try {
      this.cause = structuredClone(cause)
    } catch {
      // The draft leaves `cause` undefined for a reason it cannot clone.
      this.cause = undefined
    }
  }
}

/**
 * Chrome serialises the input through JSON, so a Date arrives as a string, NaN
 * as null, undefined properties vanish, and a cycle or BigInt throws. It takes
 * an object (or array) and rejects anything else, including the JSON string
 * 152-154 required.
 */
const parseInput = (input: WebMCP.ToolInput, method: string, parameter: number): WebMCP.JsonValue => {
  if (typeof input !== 'object' || input === null) {
    throw new TypeError(`${method}: parameter ${parameter} is not of type 'object'.`)
  }

  let json: string | undefined

  try {
    json = JSON.stringify(input)

    if (json === undefined) {throw new TypeError('invalid input object: toJSON() returns undefined')}
  } catch (error) {
    throw new TypeError(`${method}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }

  // Chrome's semantics are JSON's, not structuredClone's.
  return parseJson(json)
}

/** The draft resolves `undefined` to null, and refuses a result JSON cannot hold. */
const jsonResult = (value: HandlerResult): WebMCP.JsonValue => {
  if (value === undefined) {return null}

  try {
    // JSON.stringify gives undefined for a function, which JSON.parse refuses.
    const json = JSON.stringify(value)

    return parseJson(json)
  } catch {
    throw new DOMException('The tool result could not be serialized to JSON.', 'OperationError')
  }
}

/** Defines a global and returns the way to put back what was there. */
const replaceProperty = <T extends Document | Window>(object: T, key: keyof T, value: T[keyof T]): (() => void) => {
  const previous = Object.getOwnPropertyDescriptor(object, key)
  Object.defineProperty(object, key, { configurable: true, value })

  return () => {
    if (previous) {Object.defineProperty(object, key, previous)}
    else {Reflect.deleteProperty(object, key)}
  }
}

/** Chrome snapshots a schema as JSON at registration, so `toJSON` and later mutation both resolve then. */
const schemaJson = (tool: Entry, member: 'inputSchema' | 'outputSchema'): string | undefined => {
  let json: string | undefined
  try {
    json = JSON.stringify(tool[member])
  } catch {
    throw new TypeError(`Tool ${member} must be JSON-serializable`)
  }
  // Measured in Chrome: it refuses a schema that serializes to nothing, such as a function.
  if (json === undefined && tool[member] !== undefined) {
    throw new TypeError(
      `Failed to execute 'registerTool' on 'ModelContext': invalid ${member === 'inputSchema' ? 'input' : 'output'} schema: toJSON() returns undefined`,
    )
  }
  return json
}

const parseSchema = (json: string | undefined): object | null =>
  json === undefined ? null : (JSON.parse(json) as object)

/** Chrome 160's `Tool`: readable, but JSON.stringify gives `{}` and spread copies nothing. */
const createTool = (members: Omit<WebMCP.Tool, 'window'>): WebMCP.Tool => {
  const tool = {}
  for (const [key, value] of Object.entries(members)) {Object.defineProperty(tool, key, { value })}
  // structuredClone rejects a proxy, the way it rejects Chrome's Tool.
  return new Proxy(tool, {}) as WebMCP.Tool
}

export interface TestModelContext {
  /** Every tool invocation, in order — assert on what the agent actually did. */
  calls: Array<RecordedCall>
  /** Remove the fake and restore whatever was there before. */
  uninstall(): void
}

export function installTestModelContext(): TestModelContext {
  const registry = new Map<string, Registration>()
  const registrations = new WeakMap<object, Registration>()
  const calls: Array<RecordedCall> = []
  const target = new EventTarget()

  /** Runs the handler. `wrap` turns what it threw into what the caller sees. */
  const invoke = async (
    { tool }: Registration,
    { input, signal }: { input: WebMCP.JsonValue; signal: AbortSignal | undefined },
    wrap: (cause: unknown) => Error,
  ): Promise<HandlerResult> => {
    const aborted = () => signal?.aborted === true

    if (aborted()) {throw signal?.reason}

    try {
      // Chrome passes `(input, { signal })`. Aborting the caller's signal
      // rejects the call but leaves the handler's signal untouched; only
      // a CDP cancel aborts it, and the fake has no CDP.
      const running = Promise.resolve(tool.execute(input, { signal: new AbortController().signal }))

      return await (signal
        ? Promise.race([
            running,
            new Promise((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
            ),
          ])
        : running)
    } catch (error) {
      if (aborted() && error === signal?.reason) {throw error}

      throw wrap(error)
    }
  }

  const requireLive = (registration: Registration) => {
    if (registry.get(registration.tool.name) !== registration) {
      throw new DOMException('The requested tool was not found or is not accessible.', 'NotFoundError')
    }
  }

  /** The draft's `Tool.execute()`, measured in Chrome 162. */
  async function execute(this: WebMCP.Tool, inputObject: WebMCP.ToolInput = {}, options?: WebMCP.ModelContextExecuteToolOptions) {
    const method = "Failed to execute 'execute' on 'Tool'"
    const registration = registrations.get(this)

    if (!registration) {throw new TypeError(`${method}: Illegal invocation`)}

    const input = parseInput(inputObject, method, 1)
    requireLive(registration)
    const value = await invoke(registration, { input, signal: options?.signal }, (cause) => new ToolExecutionError(cause))
    const result = jsonResult(value)
    calls.push({ input, name: registration.tool.name, result: resultText(result) })

    return result
  }

  //  - schemas are parsed from the JSON taken at registration
  //  - schemas and `annotations` are null when not sent
  //  - `title` defaults to an empty string
  //  - `source` replaces the `window` of 159 and earlier
  const toTool = (registration: Registration, annotations: typeof enumAnnotations | typeof normaliseAnnotations) => {
    const { inputSchema, outputSchema, tool: t } = registration
    const tool = createTool({
      annotations: t.annotations ? (annotations(t.annotations) as WebMCP.ToolAnnotations) : null,
      description: t.description,
      execute,
      inputSchema: parseSchema(inputSchema),
      name: t.name,
      origin: location.origin,
      outputSchema: parseSchema(outputSchema),
      source: window,
      title: t.title ?? '',
    })
    registrations.set(tool, registration)

    return tool
  }

  /** Lexicographical, in both APIs. */
  const sorted = () =>
    [...registry.values()].sort(({ tool: a }, { tool: b }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  /** The draft's `ToolSource`, for this window only: the fake has one document. */
  class ToolSource extends EventTarget implements WebMCP.ToolSource {
    onchange: ((event: Event) => void) | null = null
    readonly source: WindowProxy
    tools: ReadonlyArray<WebMCP.Tool> = Object.freeze([])
    #listed: Array<Registration> = []

    constructor(source: WindowProxy, { signal }: WebMCP.ToolSourceOptions = {}) {
      super()
      this.source = source
      this.addEventListener('change', (event) => this.onchange?.(event))

      if (source !== window || signal?.aborted === true) {return}

      // The list arrives after the constructor returns, as in Chrome.
      const update = () => queueMicrotask(() => this.#list(signal?.aborted === true ? [] : sorted()))
      target.addEventListener('toolchange', update, signal ? { signal } : {})
      signal?.addEventListener('abort', () => this.#list([]), { once: true })
      update()
    }

    /** Keeps the `Tool` objects, and stays silent, when the registrations are the same. */
    #list(next: Array<Registration>) {
      if (next.length === this.#listed.length && next.every((entry, index) => entry === this.#listed[index])) {return}

      this.#listed = next
      this.tools = Object.freeze(next.map((registration) => toTool(registration, enumAnnotations)))
      this.dispatchEvent(new Event('change'))
    }
  }

  const modelContext = {
    addEventListener: target.addEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    async executeTool(
      tool: WebMCP.Tool,
      inputArguments: WebMCP.ToolInput = {},
      options?: { signal?: AbortSignal },
    ) {
      const method = "Failed to execute 'executeTool' on 'ModelContext'"
      const registration = registrations.get(tool)

      if (!registration) {throw new TypeError(`${method}: parameter 1 is not of type 'Tool'.`)}

      requireLive(registration)
      const input = parseInput(inputArguments, method, 2)
      // Chrome 161 and earlier discard the original message. Reproduce that, so
      // nobody builds an error strategy that only works in tests.
      const value = await invoke(registration, { input, signal: options?.signal }, () =>
        new DOMException(
          'Tool was executed but the invocation failed. For example, the script function threw an error',
          'UnknownError',
        ))

      const serialised = typeof value === 'string' ? value : String(JSON.stringify(value))
      // Chrome substitutes a canned message for an empty result — and only for
      // the empty string. Whitespace, 0, false and null pass through.
      const result = serialised === '' ? 'Operation succeeded' : serialised
      calls.push({ input, name: registration.tool.name, result })

      return result
    },

    async getTools() {
      return sorted().map((registration) => toTool(registration, normaliseAnnotations))
    },

    async registerTool(tool: Entry, options?: RegisterOptions) {
      if (!VALID_TOOL_NAME.test(tool.name)) {
        throw new DOMException(
          'Tool name must use 1-128 ASCII letters, digits, underscores, hyphens, or dots',
          'InvalidStateError',
        )
      }
      if (typeof tool.description !== 'string' || tool.description.length === 0) {
        throw new DOMException('Tool description must be a non-empty string', 'InvalidStateError')
      }
      if (typeof tool.execute !== 'function') {
        // Measured in Chrome 152: `execute` is a required WebIDL member, so a
        // non-function fails at the binding layer with a TypeError, not the
        // InvalidStateError the other registration checks throw.
        throw new TypeError(
          "Failed to execute 'registerTool' on 'ModelContext': Failed to read the 'execute' property from 'ModelContextTool': The given value is not a function.",
        )
      }
      if (registry.has(tool.name)) {
        throw new DOMException(`A tool named "${tool.name}" is already registered`, 'InvalidStateError')
      }
      const registration: Registration = {
        inputSchema: schemaJson(tool, 'inputSchema'),
        outputSchema: schemaJson(tool, 'outputSchema'),
        tool,
      }
      for (const origin of options?.exposedTo ?? []) {
        if (!isPotentiallyTrustworthyOrigin(origin)) {
          throw new DOMException(`exposedTo origin "${origin}" is not trustworthy`, 'SecurityError')
        }
      }
      if (options?.signal?.aborted) {throw options.signal.reason}

      registry.set(tool.name, registration)
      options?.signal?.addEventListener('abort', () => {
        // A Tool belongs to one registration: a stale signal must not remove the tool registered under its name since.
        if (registry.get(tool.name) !== registration) {return}
        registry.delete(tool.name)
        target.dispatchEvent(new Event('toolchange'))
      })
      target.dispatchEvent(new Event('toolchange'))
    },

    removeEventListener: target.removeEventListener.bind(target),

    // Chrome handles a rejection here, and getTools() in the page does not wait.
    waitForToolsUntil(promise: Promise<unknown>) {
      void Promise.resolve(promise).catch(() => {})
    },
  }

  // Chrome 161's `window.toolManager`: the draft's registration API, sharing one tool list with modelContext.
  const toolManager = {
    addEventListener: target.addEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    async registerTool(
      tool: Pick<Entry, 'execute' | 'name'> & { naturalLanguageProperties?: Omit<Entry, 'execute' | 'name'> },
      options?: RegisterOptions,
    ) {
      const properties = tool.naturalLanguageProperties
      for (const member of ['description', 'inputSchema', 'outputSchema'] as const) {
        // Measured in Chrome 161: all three are required WebIDL members.
        if (properties && properties[member] === undefined) {
          throw new TypeError(
            `Failed to execute 'registerTool' on 'ToolManager': Failed to read the 'naturalLanguageProperties' property from 'ToolManagerTool': Failed to read the '${member}' property from 'NaturalLanguageProperties': Required member is undefined.`,
          )
        }
      }
      return modelContext.registerTool(
        { description: '', ...properties, execute: tool.execute, name: tool.name },
        options,
      )
    },
    removeEventListener: target.removeEventListener.bind(target),
    waitForToolsUntil: modelContext.waitForToolsUntil,
  }

  const restore = [
    replaceProperty(document, 'modelContext', modelContext),
    replaceProperty(window, 'toolManager', toolManager),
    replaceProperty(window, 'ToolSource', ToolSource),
    replaceProperty(window, 'ToolExecutionError', ToolExecutionError),
  ]

  return {
    calls,
    uninstall() {
      for (const undo of restore) {undo()}
    },
  }
}

/**
 * The registered tools in the shape `webmcp-evals local -t schema.json` reads.
 *
 *   const mc = installTestModelContext()
 *   await registry.mount()
 *   writeFileSync('schema.json', JSON.stringify(await toolSchemas(), null, 2))
 *
 * `JSON.stringify(await getTools())` gives `{}` for each tool.
 */
export async function toolSchemas(): Promise<{
  tools: Array<{
    annotations?: WebMCP.ToolAnnotations
    description: string
    inputSchema: Record<string, unknown>
    name: string
  }>
}> {
  const listed = await modelContext().getTools()
  return {
    tools: listed.map((tool) => ({
      ...(tool.annotations && { annotations: tool.annotations }),
      description: tool.description,
      inputSchema: readInputSchema(tool.inputSchema) ?? { properties: {}, type: 'object' },
      name: tool.name,
    })),
  }
}
