/**
 * Gaps in webmcp-types@0.2.0.
 *
 * - `navigator.modelContextTesting` was undocumented and present in Chrome 151,
 *   and withdrawn in 152. Optional, so code must cope with its absence.
 * - `waitForToolsUntil` is in the draft and in Chrome 160.
 * - `ToolSource` and `Tool.execute()` list and run tools in the draft and in Chrome 162.
 * - `window.toolManager` registers tools in the draft and in Chrome 161. Optional,
 *   since older Chrome registers through `document.modelContext`.
 */
declare namespace WebMCP {
  interface ModelContext {
    waitForToolsUntil?(promise: Promise<unknown>): void
  }

  type JsonValue = Array<JsonValue> | boolean | number | string | { [key: string]: JsonValue } | null

  type ToolInput = Parameters<ModelContext['executeTool']>[1]

  interface Tool {
    /** In the draft and in Chrome 162. */
    execute?: (inputObject?: ToolInput, options?: ModelContextExecuteToolOptions) => Promise<JsonValue>
  }

  /** Lists the tools of one window. `tools` starts empty, and `change` fires when it fills. */
  interface ToolSource extends EventTarget {
    onchange: ((event: Event) => void) | null
    readonly source: WindowProxy
    readonly tools: ReadonlyArray<Tool>
  }

  interface ToolSourceOptions {
    fromOrigins?: Array<string>
    signal?: AbortSignal
  }

  /** The draft and Chrome 162 define the enum hints, Chrome 161 the boolean ones. */
  interface ToolManagerAnnotations extends ToolAnnotations {
    audienceHint?: 'developer' | 'unknown' | 'user'
    effectHint?: 'consequential' | 'modifies' | 'none' | 'unknown'
    outputTrustHint?: 'trusted' | 'unknown' | 'untrusted'
  }

  interface ToolManagerRegisterToolOptions {
    /** Chrome 161's name for `exposedToOrigins`. */
    exposedTo?: Array<string>
    exposedToOrigins?: Array<string>
    signal?: AbortSignal
  }

  /** Chrome 162 reads the options from the tool. The draft and Chrome 161 read the second argument. */
  interface ToolManagerTool extends ToolManagerRegisterToolOptions {
    execute: ModelContextTool['execute']
    name: string
    naturalLanguageProperties?: {
      annotations?: ToolManagerAnnotations
      description: string
      inputSchema: object
      /** Required by the draft and by Chrome 161. */
      outputSchema: object
      title?: string
    }
  }

  interface ToolManager extends EventTarget {
    registerTool(tool: ToolManagerTool, options?: ToolManagerRegisterToolOptions): Promise<void>
    waitForToolsUntil(promise: Promise<unknown>): void
  }

  interface ModelContextTesting {
    executeTool(tool: { name: string }, inputArguments: string): Promise<string>
    listTools(): Array<{ description: string; inputSchema: string; name: string; }>
  }
}

interface Window {
  readonly ToolExecutionError?: new () => DOMException & { readonly cause: unknown }
  readonly toolManager?: WebMCP.ToolManager
  readonly ToolSource?: new (source: WindowProxy, options?: WebMCP.ToolSourceOptions) => WebMCP.ToolSource
}

interface Navigator {
  readonly modelContextTesting?: WebMCP.ModelContextTesting
}
