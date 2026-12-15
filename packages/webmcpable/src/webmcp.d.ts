/**
 * Gaps in webmcp-types@0.2.0.
 *
 * - `navigator.modelContextTesting` was undocumented and present in Chrome 151,
 *   and withdrawn in 152. Optional, so code must cope with its absence.
 * - `waitForToolsUntil` is in the draft and in Chrome 160.
 * - `window.toolManager` registers tools in the draft and in Chrome 161. Optional,
 *   since older Chrome registers through `document.modelContext`.
 */
declare namespace WebMCP {
  interface ModelContext {
    waitForToolsUntil?(promise: Promise<unknown>): void
  }

  interface ToolManagerTool {
    execute: ModelContextTool['execute']
    name: string
    naturalLanguageProperties?: {
      annotations?: ToolAnnotations
      description: string
      inputSchema: object
      /** Required by the draft and by Chrome 161. */
      outputSchema: object
      title?: string
    }
  }

  interface ToolManager extends EventTarget {
    registerTool(tool: ToolManagerTool, options?: { exposedTo?: Array<string>; signal?: AbortSignal }): Promise<void>
    waitForToolsUntil(promise: Promise<unknown>): void
  }

  interface ModelContextTesting {
    executeTool(tool: { name: string }, inputArguments: string): Promise<string>
    listTools(): Array<{ description: string; inputSchema: string; name: string; }>
  }
}

interface Window {
  readonly toolManager?: WebMCP.ToolManager
}

interface Navigator {
  readonly modelContextTesting?: WebMCP.ModelContextTesting
}
