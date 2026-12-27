import { analyzeChange, analyzeContext, analyzeResult, analyzeTool, type Finding, type InspectedTool } from './analyze'
import { resultText } from '../result'
import { exampleInput } from './example'
import { buildReport, type CallRecord, type ReportRow } from './report'

/**
 * A floating panel that shows what an agent sees, lets you invoke tools with
 * real arguments, and copies a Markdown report you can paste anywhere.
 *
 * Zero dependencies, no build step. `mountDebugPanel()` and reload.
 */

export interface DebugPanelOptions {
  /** Where to attach. Defaults to document.body. */
  container?: HTMLElement
  /** Start expanded. Defaults to true. */
  open?: boolean
}

type Row = ReportRow

const css = `
.webmcpable { position: fixed; right: 16px; bottom: 16px; width: 420px; max-height: 70vh;
  display: flex; flex-direction: column; z-index: 2147483647; background: #fff; color: #111;
  border: 1px solid #d0d0d0; border-radius: 10px; box-shadow: 0 8px 32px rgb(0 0 0 / .18);
  font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace }
.webmcpable header { display: flex; align-items: center; gap: 8px; padding: 8px 10px;
  border-bottom: 1px solid #eee; cursor: pointer; user-select: none }
.webmcpable header b { font-size: 12px; letter-spacing: .02em }
.webmcpable .grow { flex: 1 }
.webmcpable button { font: inherit; padding: 3px 8px; border: 1px solid #ccc; background: #fafafa;
  border-radius: 5px; cursor: pointer }
.webmcpable button:hover { background: #f0f0f0 }
.webmcpable .body { overflow-y: auto; padding: 6px 10px 10px }
.webmcpable .tool { border-top: 1px solid #f0f0f0; padding: 8px 0 }
.webmcpable .tool:first-child { border-top: 0 }
.webmcpable .name { font-weight: 600 }
.webmcpable .desc { color: #666 }
.webmcpable .f { margin: 4px 0; padding: 4px 6px; border-radius: 4px; border-left: 3px solid }
.webmcpable .fix { opacity: 0.75 }
.webmcpable .error { background: #fdf0f0; border-color: #d33 }
.webmcpable .warning { background: #fdf8e8; border-color: #d90 }
.webmcpable .ok { color: #070 }
.webmcpable input { font: inherit; width: 100%; padding: 3px 5px; border: 1px solid #ccc;
  border-radius: 4px; margin: 3px 0 }
.webmcpable pre { background: #f6f6f6; padding: 6px; border-radius: 4px; overflow-x: auto;
  white-space: pre-wrap; word-break: break-all; margin: 4px 0 }
.webmcpable .muted { color: #888 }
`

export const esc = (s: string) =>
  s.replaceAll(
    /[&<>"']/g,
    (c) => ({ "'": '&#39;', '"': '&quot;', '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!,
  )

const callTool = async (tool: WebMCP.Tool, input: WebMCP.ToolInput) =>
  tool.execute
    ? resultText(await tool.execute(input))
    : document.modelContext!.executeTool(tool, input) // webmcpable-ignore

export function mountDebugPanel(options: DebugPanelOptions = {}): { destroy(): void } {
  const host = document.createElement('div')
  host.className = 'webmcpable'
  const style = document.createElement('style')
  style.textContent = css

  let open = options.open ?? true
  let rows: Array<Row> = []
  const calls: Array<CallRecord> = []

  const mounted = new AbortController()
  // The draft and Chrome 162 list tools through ToolSource, older Chrome through modelContext.
  const source = window.ToolSource && new window.ToolSource(window, { signal: mounted.signal })
  const supported = Boolean(source ?? document.modelContext)
  const listTools = async () => source?.tools ?? document.modelContext!.getTools()

  async function refresh() {
    if (!supported) {return render()}
    // getTools() returns Tool, which carries `annotations`. Its members are
    // getters, which a spread does not copy, so pick fields explicitly.
    // listTools() fills in an inputSchema when getTools() does not expose one.
    // Chrome 152 removed modelContextTesting and getTools() carries the schema,
    // so this only fills a gap on 151 and earlier.
    const listed = navigator.modelContextTesting?.listTools() ?? []
    const schemaByName = new Map(listed.map((t) => [t.name, t.inputSchema]))

    const tools: Array<InspectedTool> = (await listTools()).map((t) => {
      const registered = t as typeof t & { annotations?: Record<string, unknown>; title?: string }
      return {
        description: t.description,
        inputSchema: t.inputSchema ?? schemaByName.get(t.name),
        name: t.name,
        ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
        ...(registered.title ? { title: registered.title } : {}),
        ...(registered.annotations ? { annotations: registered.annotations } : {}),
      }
    })

    const previous = new Map(rows.map((r) => [r.tool.name, r]))
    rows = tools.map((tool) => {
      const before = previous.get(tool.name)
      return {
        ...before,
        // The browser reports a change without saying what moved, so the
        // previous descriptor is the only way to tell a swap from an update.
        findings: [
          ...analyzeTool(tool),
          ...(before ? analyzeChange(before.tool, tool) : []),
        ],
        tool,
        // Seed from the schema so the first Run is a real call, not a
        // validation error. An edit by hand survives a refresh.
        lastInput: before?.lastInput ?? exampleInput(tool.inputSchema),
      }
    })
    render()
  }

  async function run(row: Row, raw: string) {
    row.lastInput = raw
    row.lastError = undefined
    row.lastResult = undefined

    try {
      const target = (await listTools()).find((t) => t.name === row.tool.name)
      
      if (!target) {throw new Error('tool is no longer registered')}

      const result = await callTool(target, JSON.parse(raw || '{}'))
      row.lastResult = result
      row.resultFindings = analyzeResult(result)
    } catch (error) {
      row.lastError = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    }
    calls.push({
      input: raw,
      name: row.tool.name,
      ...(row.lastResult !== undefined && { result: row.lastResult }),
      ...(row.lastError !== undefined && { error: row.lastError }),
    })
    render()
  }

  const report = () =>
    buildReport({ calls, supported, userAgent: navigator.userAgent }, rows)

  function render() {
    const findingHtml = (f: Finding) =>
      `<div class="f ${f.severity}">${esc(f.message)}${
        f.fix ? `<br><span class="fix">${esc(f.fix)}</span>` : ''
      }</div>`

    const journal = calls.length === 0
      ? ''
      : `<div class="tool"><div class="muted">calls this session</div>${calls
          .map((call) => `<pre>${esc(call.name)} ${esc(call.input)} → ${esc(call.result ?? call.error ?? '')}</pre>`)
          .join('')}</div>`

    const body = !supported
      ? `<div class="f error">WebMCP is missing. Enable it in this browser, or use webmcpable/testing in tests.</div>`
      : rows.length === 0
        ? `<div class="muted">No tools registered yet.</div>`
        : journal + rows
            .map(
              (row, i) => `
      <div class="tool">
        <div class="name">${esc(row.tool.name)}</div>
        ${row.tool.title && row.tool.title !== row.tool.name ? `<div class="muted">title: ${esc(row.tool.title)}</div>` : ''}
        <div class="desc">${esc(row.tool.description ?? '')}</div>
        <div class="muted">annotations the browser kept: ${
          row.tool.annotations && Object.keys(row.tool.annotations).length
            ? esc(JSON.stringify(row.tool.annotations))
            : 'none'
        }</div>
        ${row.findings.map(findingHtml).join('')}
        ${row.findings.length === 0 ? '<div class="ok">✓ looks usable by an agent</div>' : ''}
        <input data-input="${i}" placeholder='{"arg":"value"}' value='${esc(row.lastInput ?? exampleInput(row.tool.inputSchema))}'>
        <button data-run="${i}">Run</button>
        ${row.lastError ? `<div class="f error">${esc(row.lastError)}</div>` : ''}
        ${
          row.lastResult !== undefined
            ? `<div class="muted">the agent receives:</div><pre>${esc(row.lastResult)}</pre>
               ${(row.resultFindings ?? []).map(findingHtml).join('')}
               ${(row.resultFindings ?? []).length === 0 ? '<div class="ok">✓ clean result</div>' : ''}`
            : ''
        }
      </div>`,
            )
            .join('')

    const errors = rows.flatMap((r) => [...r.findings, ...(r.resultFindings ?? [])])
      .filter((f) => f.severity === 'error').length

    // A finding about the document rather than any one tool: tools registered
    // from a child frame are never advertised to a client.
    const context = analyzeContext({ isTopFrame: window.top === window }).map(findingHtml).join('')

    host.innerHTML = `
      <header data-toggle>
        <b>webmcpable</b>
        <span class="muted">${rows.length} tool${rows.length === 1 ? '' : 's'}${errors ? ` · ${errors} error${errors === 1 ? '' : 's'}` : ''}</span>
        <span class="grow"></span>
        <button data-copy>Copy report</button>
        <button data-refresh>↻</button>
        <span>${open ? '▾' : '▸'}</span>
      </header>
      ${open ? `<div class="body">${context}${body}</div>` : ''}`
    host.prepend(style)
  }

  host.addEventListener('click', (event) => {
    const el = event.target as HTMLElement
    if (el.closest('[data-toggle]') && !el.matches('button')) {
      open = !open
      return render()
    }
    if (el.matches('[data-refresh]')) {return void refresh()}
    if (el.matches('[data-copy]')) {
      void navigator.clipboard.writeText(report())
      el.textContent = 'Copied'
      setTimeout(() => (el.textContent = 'Copy report'), 1200)
      return
    }
    const runIndex = el.getAttribute('data-run')
    if (runIndex !== null) {
      const row = rows[Number(runIndex)]
      const input = host.querySelector<HTMLInputElement>(`[data-input="${runIndex}"]`)
      if (row) {void run(row, input?.value ?? '{}')}
    }
  })

  ;(options.container ?? document.body).append(host)
  const refreshOn = { signal: mounted.signal }
  source?.addEventListener('change', () => void refresh(), refreshOn)

  if (!source) {document.modelContext?.addEventListener('toolchange', () => void refresh(), refreshOn)}

  void refresh()

  return {
    destroy() {
      mounted.abort()
      host.remove()
    },
  }
}
