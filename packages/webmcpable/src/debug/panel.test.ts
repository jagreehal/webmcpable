import { expect, test, vi } from 'vitest'
import { installTestModelContext } from '../testing/index'
import { tools } from '../tools'
import { esc, mountDebugPanel } from './panel'

// The panel interpolates tool input into a single-quoted attribute, and that
// input comes from the agent. A bare quote there is an attribute breakout.
test('esc neutralises attribute breakout', () => {
  expect(esc(`' onfocus='alert(1)`)).toBe('&#39; onfocus=&#39;alert(1)')
  expect(esc('" onfocus="alert(1)')).toBe('&quot; onfocus=&quot;alert(1)')
  expect(esc('<script>&')).toBe('&lt;script&gt;&amp;')
})

const runFirstTool = async () => {
  await vi.waitFor(() => expect(document.querySelector('.webmcpable .name')?.textContent).toBe('count'))
  document.querySelector<HTMLButtonElement>('[data-run]')!.click()
  await vi.waitFor(() => expect(document.querySelector('.webmcpable')!.textContent).toContain('{"n":1}'))
}

test('lists and runs a tool through ToolSource', async () => {
  const mc = installTestModelContext()
  const executeTool = vi.spyOn(document.modelContext!, 'executeTool')
  const panel = mountDebugPanel()
  await tools({ count: { description: 'Count the items in the cart', execute: () => ({ n: 1 }) } }).mount()
  await runFirstTool()

  expect(mc.calls).toEqual([{ input: {}, name: 'count', result: '{"n":1}' }])
  expect(executeTool).not.toHaveBeenCalled()
  panel.destroy()
  mc.uninstall()
})

test('falls back to document.modelContext in a Chrome without ToolSource', async () => {
  const mc = installTestModelContext()
  Reflect.deleteProperty(window, 'ToolSource')

  // A Tool there has no execute().
  const tool: WebMCP.Tool = {
    annotations: null,
    description: 'Count the items in the cart',
    inputSchema: null,
    name: 'count',
    origin: location.origin,
    outputSchema: null,
    source: window,
    title: '',
  }

  vi.spyOn(document.modelContext!, 'getTools').mockResolvedValue([tool])
  const executeTool = vi.spyOn(document.modelContext!, 'executeTool').mockResolvedValue('{"n":1}')

  const panel = mountDebugPanel()
  await runFirstTool()

  expect(executeTool).toHaveBeenCalledWith(tool, {})
  panel.destroy()
  mc.uninstall()
})
