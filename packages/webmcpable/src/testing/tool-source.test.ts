import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installTestModelContext } from './index'

// Measured against Chrome 162 in e2e/tool-source.conformance.ts.
const nextChange = (source: WebMCP.ToolSource) =>
  new Promise((resolve) => {
    source.addEventListener('change', resolve, { once: true })
  })

describe('ToolSource', () => {
  let mc: ReturnType<typeof installTestModelContext>

  beforeEach(() => {
    mc = installTestModelContext()
  })

  afterEach(() => mc.uninstall())

  const register = (name: string, execute: WebMCP.ToolExecuteCallback, signal = new AbortController().signal) =>
    window.toolManager!.registerTool(
      {
        execute,
        name,
        naturalLanguageProperties: {
          annotations: { effectHint: 'none' },
          description: name,
          inputSchema: { type: 'object' },
          outputSchema: {},
        },
      },
      { signal },
    )

  const listed = async (options?: WebMCP.ToolSourceOptions) => {
    const source = new window.ToolSource!(window, options)
    await nextChange(source)

    return source
  }

  const run = async (execute: WebMCP.ToolExecuteCallback, input?: WebMCP.ToolInput) => {
    await register('a', execute)
    const { tools } = await listed()

    return tools[0]!.execute!(input)
  }

  it('starts empty, then lists the tools by name with the enum hints', async () => {
    await register('b', () => 'b')
    await register('a', () => 'a')
    const source = new window.ToolSource!(window)
    expect(source.tools).toEqual([])
    await nextChange(source)

    expect(source.tools.map(({ name }) => name)).toEqual(['a', 'b'])
    expect(source.tools[0]!.annotations).toEqual({ audienceHint: 'unknown', effectHint: 'none', outputTrustHint: 'unknown' })
  })

  it('fires change when a tool is unregistered, and its Tool then rejects', async () => {
    const registration = new AbortController()
    await register('a', () => 'a', registration.signal)
    const source = await listed()
    const [tool] = source.tools
    const changed = nextChange(source)
    registration.abort()
    await changed

    expect(source.tools).toEqual([])
    await expect(tool!.execute!({})).rejects.toMatchObject({ name: 'NotFoundError' })
  })

  it('empties and stops when its signal aborts', async () => {
    await register('a', () => 'a')
    const stop = new AbortController()
    const source = await listed({ signal: stop.signal })
    stop.abort()
    await register('b', () => 'b')

    expect(source.tools).toEqual([])
  })

  it.each([
    [{ n: 1 }, { n: 1 }],
    ['hi', 'hi'],
    ['', ''],
    [undefined, null],
  ])('resolves a handler returning %j to %j', async (returned, expected) => {
    await expect(run(() => returned)).resolves.toEqual(expected)
  })

  it('records the call, with the result as text', async () => {
    await run(() => ({ n: 1 }), { q: 1 })

    expect(mc.calls).toEqual([{ input: { q: 1 }, name: 'a', result: '{"n":1}' }])
  })

  it('rejects with a ToolExecutionError carrying the message and cause', async () => {
    const error = await run(() => {
      throw new RangeError('boom')
    }).catch((error: unknown) => error)

    expect(error).toBeInstanceOf(window.ToolExecutionError)
    expect(error).toMatchObject({ cause: { message: 'boom' }, message: 'boom', name: 'ToolExecutionError' })
  })

  it('rejects a result JSON cannot hold with an OperationError', async () => {
    await expect(run(() => 1n)).rejects.toMatchObject({ name: 'OperationError' })
  })

  it('rejects a JSON string as input, and a copied method', async () => {
    await register('a', () => 'a')
    const { tools } = await listed()
    const { execute } = tools[0]!

    // @ts-expect-error deliberately passing a JSON string
    await expect(tools[0]!.execute!('{}')).rejects.toThrow(
      "Failed to execute 'execute' on 'Tool': parameter 1 is not of type 'object'.",
    )
    await expect(execute!({})).rejects.toThrow('Illegal invocation')
  })

  it('leaves nothing behind after uninstall', () => {
    mc.uninstall()

    expect(window.ToolSource).toBeUndefined()
    expect(window.ToolExecutionError).toBeUndefined()
  })
})
