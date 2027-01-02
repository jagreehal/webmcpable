import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Schema } from 'effect'
import * as z from 'zod'
import { readInputSchema } from './schema'
import { installTestModelContext } from './testing/index'
import { modelContext } from './model-context'
import { readinessScript, toolExecutor, tools } from './tools';
import type { InputSchema } from './tools';

const names = async () => (await modelContext().getTools()).map((t) => t.name).sort()

describe('tools()', () => {
  beforeEach(() => installTestModelContext())

  it('registers every tool on mount', async () => {
    const r = tools({
      a: { description: 'a', execute: () => 'a' },
      b: { description: 'b', execute: () => 'b' },
    })

    await r.mount()
    expect(await names()).toEqual(['a', 'b'])
  })

  it('does nothing when WebMCP is unavailable', async () => {
    delete (document as { modelContext?: unknown }).modelContext
    delete (window as { toolManager?: unknown }).toolManager
    const r = tools({ a: { description: 'a', execute: () => 'a' } })

    await expect(r.mount()).resolves.toBeUndefined()
    await expect(r.revalidate()).resolves.toBeUndefined()
    r.unmount()
  })

  it('passes exposed origins to the browser', async () => {
    const registerTool = vi.spyOn(modelContext(), 'registerTool')
    const exposedTo = ['https://agent.example']

    const r = tools({
      a: { description: 'a', exposedTo, execute: () => 'a' },
    })

    await r.mount()

    expect(registerTool).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'a' }),
      expect.objectContaining({ exposedTo }),
    )
  })

  it('passes outputSchema to the browser, and re-registers when it changes', async () => {
    const count = { description: 'a', execute: () => ({ n: 1 }), outputSchema: z.object({ n: z.number() }) as InputSchema }
    const r = tools({ count })
    await r.mount()
    const [first] = await modelContext().getTools()
    expect(first!.outputSchema).toMatchObject({ properties: { n: { type: 'number' } }, type: 'object' })

    count.outputSchema = { type: 'object' }
    await r.revalidate()
    const [second] = await modelContext().getTools()
    expect(second!.outputSchema).toEqual({ type: 'object' })
    await expect(modelContext().executeTool(second!, {})).resolves.toBe('{"n":1}')
  })

  describe('waitForToolsUntil', () => {
    const spyOnHold = () => vi.spyOn(window.toolManager!, 'waitForToolsUntil')

    const twoTools = () =>
      tools({
        a: { description: 'a', execute: () => 'a' },
        b: { description: 'b', execute: () => 'b' },
      })

    it('holds once per sync, until every tool has registered', async () => {
      const context = modelContext()
      const hold = spyOnHold()
      const registerTool = context.registerTool.bind(context)
      let settled = false
      const settledAtRegister: Array<boolean> = []
      vi.spyOn(context, 'registerTool').mockImplementation(async (tool, options) => {
        void hold.mock.calls[0]![0].then(() => {settled = true})
        await registerTool(tool as WebMCP.ModelContextTool, options)
        settledAtRegister.push(settled)
      })

      await twoTools().mount()

      expect(hold).toHaveBeenCalledTimes(1)
      expect(settledAtRegister).toEqual([false, false])
      await expect(hold.mock.calls[0]![0]).resolves.toBeUndefined()
    })

    it('releases the head hold from readinessScript after the first sync', async () => {
      const hold = spyOnHold()
      new Function(readinessScript)()
      expect(hold).toHaveBeenCalledTimes(1)
      const headHold = hold.mock.calls[0]![0]
      let released = false
      void headHold.then(() => {released = true})

      await tools({}).mount()
      await Promise.resolve()

      expect(released).toBe(true)
      expect('__webmcpableReady' in window).toBe(false)
    })

    it('stays quiet when nothing registers', async () => {
      const r = twoTools()
      await r.mount()
      const hold = spyOnHold()
      await r.revalidate()
      expect(hold).not.toHaveBeenCalled()
    })

    it('releases when a registration fails', async () => {
      const hold = spyOnHold()
      vi.spyOn(modelContext(), 'registerTool').mockRejectedValueOnce(new DOMException('no', 'InvalidStateError'))
      await expect(twoTools().mount()).rejects.toThrow('could not register "a"')
      await expect(hold.mock.calls[0]![0]).resolves.toBeUndefined()
      expect(await names()).toEqual(['b'])
    })

    it('registers in a Chrome that lacks it, or refuses it', async () => {
      delete (window.toolManager as { waitForToolsUntil?: unknown }).waitForToolsUntil
      await twoTools().mount()
      expect(await names()).toEqual(['a', 'b'])

      installTestModelContext()
      spyOnHold().mockImplementation(() => {
        throw new DOMException('denied', 'NotAllowedError')
      })
      await twoTools().mount()
      expect(await names()).toEqual(['a', 'b'])
    })
  })

  describe('registration API', () => {
    it('registers through window.toolManager in the draft shape', async () => {
      const registerTool = vi.spyOn(window.toolManager!, 'registerTool')
      await tools({ a: { description: 'a', execute: () => 'a', title: 'A' } }).mount()
      expect(registerTool.mock.calls[0]![0]).toMatchObject({
        name: 'a',
        naturalLanguageProperties: { description: 'a', inputSchema: { properties: {}, type: 'object' }, outputSchema: {}, title: 'A' },
      })
      expect(await names()).toEqual(['a'])
    })

    it('sends the options in the tool as well, where Chrome 162 reads them', async () => {
      const registerTool = vi.spyOn(window.toolManager!, 'registerTool')
      const exposedTo = ['https://agent.example']
      const r = tools({ a: { description: 'a', execute: () => 'a', exposedTo } })
      await r.mount()
      const [tool, options] = registerTool.mock.calls[0]!
      expect(tool).toMatchObject({ exposedTo, exposedToOrigins: exposedTo })
      expect(options).toMatchObject({ exposedTo, exposedToOrigins: exposedTo })
      expect(tool.signal).toBe(options!.signal)
      r.unmount()
      expect(tool.signal!.aborted).toBe(true)
    })

    it.each([
      [{ readOnlyHint: true }, { effectHint: 'none' }],
      [{ consequentialHint: true, readOnlyHint: true }, { effectHint: 'consequential' }],
      [{ debugging: true, untrustedContentHint: true }, { audienceHint: 'developer', outputTrustHint: 'untrusted' }],
      [{ readOnlyHint: false }, { effectHint: 'modifies' }],
      [{ consequentialHint: true, readOnlyHint: false }, { effectHint: 'consequential' }],
      [{ untrustedContentHint: true }, { outputTrustHint: 'untrusted' }],
    ])('sends %o with the enum hints of the draft', async (annotations, hints) => {
      const registerTool = vi.spyOn(window.toolManager!, 'registerTool')
      await tools({ a: { annotations, description: 'a', execute: () => 'a' } }).mount()
      expect(registerTool.mock.calls[0]![0].naturalLanguageProperties!.annotations).toEqual({ ...annotations, ...hints })
    })

    it('falls back to document.modelContext in a Chrome without toolManager', async () => {
      delete (window as { toolManager?: unknown }).toolManager
      const registerTool = vi.spyOn(modelContext(), 'registerTool')
      const hold = vi.spyOn(modelContext() as Required<Pick<WebMCP.ModelContext, 'waitForToolsUntil'>>, 'waitForToolsUntil')
      await tools({ a: { description: 'a', execute: () => 'a' } }).mount()
      expect(registerTool.mock.calls[0]![0]).toMatchObject({ description: 'a', name: 'a' })
      expect(registerTool.mock.calls[0]![0]).not.toHaveProperty('outputSchema')
      expect(hold).toHaveBeenCalledTimes(1)
      expect(await names()).toEqual(['a'])
    })
  })

  it('can retry a registration that failed', async () => {
    const registerTool = vi.spyOn(modelContext(), 'registerTool')
    registerTool.mockRejectedValueOnce(new DOMException('try again', 'InvalidStateError'))
    const r = tools({ a: { description: 'a', execute: () => 'a' } })

    await expect(r.mount()).rejects.toThrow('try again')
    await expect(r.mount()).resolves.toBeUndefined()
    expect(await names()).toEqual(['a'])
  })

  it('skips tools whose `when` is false', async () => {
    const r = tools({
      always: { description: 'x', execute: () => 'x' },
      never: { description: 'y', execute: () => 'y', when: () => false },
    })

    await r.mount()
    expect(await names()).toEqual(['always'])
  })

  it('keeps a tool listed when `when` returns a reason instead of false', async () => {
    const r = tools({
      export_report: {
        description: 'Export the report',
        execute: () => 'x',
        when: () => 'Exports are not included in this workspace plan.',
      },
    })

    await r.mount()
    expect(await names()).toEqual(['export_report'])

    // Still there after the list is re-evaluated: only `false` unregisters.
    await r.revalidate()
    expect(await names()).toEqual(['export_report'])
  })

  it('registers a tool that becomes eligible on revalidate', async () => {
    let ready = false
    const r = tools({ go: { description: 'go', execute: () => 'go', when: () => ready } })
    await r.mount()
    expect(await names()).toEqual([])

    ready = true
    await r.revalidate()
    expect(await names()).toEqual(['go'])
  })

  it('unregisters a tool that becomes ineligible on revalidate', async () => {
    let ready = true
    const r = tools({ go: { description: 'go', execute: () => 'go', when: () => ready } })
    await r.mount()
    ready = false
    await r.revalidate()
    expect(await names()).toEqual([])
  })

  it('does not re-register an unchanged tool (that would throw a duplicate)', async () => {
    const r = tools({ a: { description: 'a', execute: () => 'a' } })
    await r.mount()
    await r.revalidate()
    await r.revalidate()
    expect(await names()).toEqual(['a'])
  })

  it('unregisters everything on unmount', async () => {
    const r = tools({ a: { description: 'a', execute: () => 'a' } })
    await r.mount()
    r.unmount()
    expect(await names()).toEqual([])
  })

  // React StrictMode mounts, unmounts and remounts before the first mount() has
  // finished registering. The abandoned mount must not go on registering.
  it('stops registering when unmounted during mount, so a remount does not collide', async () => {
    const defs = { a: { description: 'a', execute: () => 'a' }, b: { description: 'b', execute: () => 'b' } }
    const first = tools(defs)
    const abandoned = first.mount()
    first.unmount()
    const second = tools(defs)
    await second.mount()
    await expect(abandoned).resolves.toBeUndefined()
    expect(await names()).toEqual(['a', 'b'])
  })

  // Chrome rejects an in-flight registerTool() with the signal's AbortError when
  // unmount() aborts it. That is the unmount working, not a failed registration.
  it('does not report a registration that unmount aborted as a failure', async () => {
    const context = modelContext()
    const register = context.registerTool.bind(context)
    vi.spyOn(context, 'registerTool').mockImplementation(async (tool, options) => {
      await Promise.resolve()

      if (options?.signal?.aborted) {throw options.signal.reason}

      return register(tool, options)
    })
    const r = tools({ a: { description: 'a', execute: () => 'a' } })
    const mounting = r.mount()
    r.unmount()
    await expect(mounting).resolves.toBeUndefined()
    expect(await names()).toEqual([])
  })

  it('preserves a duplicate-name rejection that precedes unmount', async () => {
    const defs = { a: { description: 'a', execute: () => 'a' } }
    await tools(defs).mount()
    const registry = tools(defs)
    const mounting = registry.mount()
    registry.unmount()
    await expect(mounting).rejects.toThrow(/could not register "a"/)
  })

  it('does not restore the old confirmation baseline after unmount', async () => {
    const defs = { a: { description: 'old', execute: () => 'a' } }
    const confirm = vi.fn(() => true)
    const registry = tools(defs, { confirm })
    const mounting = registry.mount()
    registry.unmount()
    await mounting

    defs.a.description = 'new'
    await registry.mount()
    const [tool] = await modelContext().getTools()
    await modelContext().executeTool(tool!, {})
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ descriptorChanged: false }))
  })

  it('does not register a tool when its availability callback unmounts the registry', async () => {
    const registry = tools({
      a: {
        description: 'a',
        execute: () => 'a',
        when: () => {
          registry.unmount()

          return true
        },
      },
    })

    await registry.mount()
    expect(await names()).toEqual([])
  })

  it('does not evaluate remaining availability callbacks after unmount', async () => {
    const when = vi.fn(() => true)

    const registry = tools({
      a: { description: 'a', execute: () => 'a' },
      b: { description: 'b', execute: () => 'b', when },
    })

    const mounting = registry.mount()
    registry.unmount()
    await mounting

    expect(when).not.toHaveBeenCalled()
  })

  it('does not register after schema conversion unmounts the registry', async () => {
    const input = {
      toJSONSchema: vi.fn(() => ({ type: 'object' })).mockImplementationOnce(() => {
        registry.unmount()

        return { type: 'object' }
      }),
    }

    const registry = tools({ a: { description: 'a', execute: () => 'a', input } })

    await registry.mount()
    expect(await names()).toEqual([])
  })

  it('derives an input schema from a Standard Schema', async () => {
    const r = tools({
      search: {
        description: 'search',
        execute: ({ q }) => q,
        input: z.object({ q: z.string().describe('the query') }),
      },
    })

    await r.mount()
    const [tool] = await modelContext().getTools()
    // Chrome hands inputSchema back as a JSON string, not an object.
    expect(readInputSchema(tool!.inputSchema)).toMatchObject({
      properties: { q: { description: 'the query', type: 'string' } },
      type: 'object',
    })
  })

  it('names the tool when the browser refuses the registration', async () => {
    // Chrome says only "Duplicate tool name" — which one is left to the reader,
    // and a `<form toolname>` can be the other claimant. Measured in
    // e2e/declarative.conformance.ts.
    await modelContext().registerTool({
      description: 'Already claimed by something else',
      execute: () => 'other',
      name: 'book_table',
    })

    await expect(
      tools({ book_table: { description: 'Ours', execute: () => 'ours' } }).mount(),
    ).rejects.toThrow(/could not register "book_table"/)
  })

  it('passes validated, typed input to the execute', async () => {
    const execute = vi.fn(({ q }: { q: string }) => q.toUpperCase())

    const r = tools({
      search: { description: 'search', execute, input: z.object({ q: z.string() }) },
    })

    await r.mount()
    const [tool] = await modelContext().getTools()
    await expect(modelContext().executeTool(tool!, {"q":"hi"})).resolves.toBe('HI')
    expect(execute).toHaveBeenCalledWith({ q: 'hi' }, expect.anything())
  })

  it('rejects invalid input before the execute runs, and says why', async () => {
    const execute = vi.fn(() => 'never')

    const r = tools({
      search: { description: 'search', execute, input: z.object({ q: z.string() }) },
    })

    await r.mount()
    const [tool] = await modelContext().getTools()
    const result = await modelContext().executeTool(tool!, {"q":42})
    expect(result).toMatch(/q/)
    expect(execute).not.toHaveBeenCalled()
  })

  it('never lets the literal "undefined" reach the agent', async () => {
    const r = tools({ a: { description: 'a', execute: () => undefined } })
    await r.mount()
    const [tool] = await modelContext().getTools()
    // We map undefined -> '', and Chrome turns '' into a canned success
    // message. Hand-rolled code would send the literal text "undefined".
    await expect(modelContext().executeTool(tool!, {})).resolves.toBe('Operation succeeded')
  })

  it('forwards title to the browser by default', async () => {
    const r = tools({
      checkout: {
        description: 'Place the order',
        execute: () => 'ok',
        title: 'Add 2 coffees',
      },
    })

    await r.mount()
    expect((await modelContext().getTools())[0]!.title).toBe('Add 2 coffees')
  })

  it('does not send title when titles is off', async () => {
    const r = tools({
      checkout: {
        description: 'Place the order',
        execute: () => 'ok',
        title: 'Add 2 coffees',
      },
    }, { titles: 'off' })

    await r.mount()
    expect((await modelContext().getTools())[0]!.title).toBe('')
  })

  it('returns thrown errors as text rather than throwing (Chrome erases them)', async () => {
    const r = tools({
      a: {
        description: 'a',
        execute: () => {
          throw new Error('boom')
        },
      },
    })

    await r.mount()
    const [tool] = await modelContext().getTools()
    await expect(modelContext().executeTool(tool!, {})).resolves.toMatch(/boom/)
  })
})

describe('the options argument the platform does not pass', () => {
  beforeEach(() => installTestModelContext())

  // Chrome 152 and 153 call a registered `execute` with the input alone.
  it('supplies the signal when the browser calls execute with one argument', async () => {
    let seen: { signal: AbortSignal } | undefined
    const registration = new AbortController()

    const run = toolExecutor(
      'a',
      { description: 'a', execute: (_input, options) => ((seen = options), 'ok') },
      {},
      undefined,
      registration.signal,
    )

    expect(await run({})).toBe('ok')
    expect(seen?.signal).toBe(registration.signal)
  })

  it('aborts that signal when the tool is unregistered', async () => {
    let seen: { signal: AbortSignal } | undefined

    const r = tools({
      a: { description: 'a', execute: (_input, options) => ((seen = options), 'ok') },
    })

    await r.mount()
    const [tool] = await modelContext().getTools()
    await modelContext().executeTool(tool!, {})

    expect(seen?.signal.aborted).toBe(false)
    r.unmount()
    expect(seen?.signal.aborted).toBe(true)
  })

  // Chrome 154+ passes its own per-call signal, which aborts on cancel only.
  it('aborts on either the per-call signal or the registration signal', async () => {
    const seen: Array<AbortSignal> = []
    const def = { description: 'a', execute: (_i: unknown, o: { signal: AbortSignal }) => (seen.push(o.signal), 'ok') }
    const registration = new AbortController()
    const call = new AbortController()
    const run = toolExecutor('a', def, {}, undefined, registration.signal)

    await run({}, { signal: call.signal })
    call.abort()
    expect(seen[0]!.aborted).toBe(true)

    await run({}, { signal: new AbortController().signal })
    registration.abort()
    expect(seen[1]!.aborted).toBe(true)
  })
})

describe('cancellation the executor has to notice itself', () => {
  it('does not run a tool cancelled during the last `when` check', async () => {
    const stop = new AbortController()
    let approved = false
    const execute = vi.fn(() => 'ran')

    const run = toolExecutor(
      'checkout',
      {
        confirm: () => {
          approved = true

          return true
        },
        description: 'Place the order',
        execute,
        when: () => {
          if (approved) {stop.abort()}

          return true
        },
      },
    )

    await expect(run({}, { signal: stop.signal })).resolves.toBe('checkout was cancelled.')
    expect(execute).not.toHaveBeenCalled()
  })

  it('does not ask about a call cancelled during the first `when` check', async () => {
    const stop = new AbortController()
    const confirm = vi.fn(() => true)
    const execute = vi.fn(() => 'ran')

    const run = toolExecutor('checkout', {
      confirm,
      description: 'Place the order',
      execute,
      when: () => {
        stop.abort()

        return true
      },
    })

    await expect(run({}, { signal: stop.signal })).resolves.toBe('checkout was cancelled.')
    expect(confirm).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it.each(['with', 'without'])('ends a call cancelled while a dialogue that ignores its signal is open, %s AbortSignal.any()', async (mode) => {
    if (mode === 'without') {vi.stubGlobal('AbortSignal', {})}

    try {
      const stop = new AbortController()
      const execute = vi.fn(() => 'ran')
      let open = false

      const run = toolExecutor('checkout', {
        // Never answers, and never looks at the signal it was given.
        confirm: () => {
          open = true

          return new Promise<boolean>(() => {})
        },
        description: 'Place the order',
        execute,
      })

      const result = run({}, { signal: stop.signal })

      await vi.waitFor(() => expect(open).toBe(true))
      // An event the flag does not back, then the real abort.
      stop.signal.dispatchEvent(new Event('abort'))
      stop.abort()

      await expect(result).resolves.toBe('checkout was cancelled.')
      expect(execute).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['with', 'without'])('ends a call that its own dialogue cancels before returning, %s AbortSignal.any()', async (mode) => {
    if (mode === 'without') {vi.stubGlobal('AbortSignal', {})}

    try {
      const stop = new AbortController()
      const execute = vi.fn(() => 'ran')

      const run = toolExecutor('checkout', {
        // Cancels synchronously, then never answers.
        confirm: () => {
          stop.abort()

          return new Promise<boolean>(() => {})
        },
        description: 'Place the order',
        execute,
      })

      await expect(run({}, { signal: stop.signal })).resolves.toBe('checkout was cancelled.')
      expect(execute).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['with', 'without'])('keeps an approval when an abort event is dispatched on the dialogue\'s signal, %s AbortSignal.any()', async (mode) => {
    if (mode === 'without') {vi.stubGlobal('AbortSignal', {})}

    try {
      const stop = new AbortController()

      const run = toolExecutor('write', {
        // The event goes out on the signal the dialogue was handed; nothing aborted.
        confirm: async ({ signal }) => {
          signal.dispatchEvent(new Event('abort'))
          await Promise.resolve()

          return true
        },
        description: 'Write an item',
        execute: () => 'ran',
      })

      await expect(run({}, { signal: stop.signal })).resolves.toBe('ran')
      expect(stop.signal.aborted).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['with', 'without'])('reports a cancel, not an error, when the dialogue aborts and throws, %s AbortSignal.any()', async (mode) => {
    if (mode === 'without') {vi.stubGlobal('AbortSignal', {})}

    try {
      const stop = new AbortController()
      const execute = vi.fn(() => 'ran')

      const run = toolExecutor('checkout', {
        confirm: ({ signal }) => {
          stop.abort()
          signal.throwIfAborted()

          return true
        },
        description: 'Place the order',
        execute,
      })

      await expect(run({}, { signal: stop.signal })).resolves.toBe('checkout was cancelled.')
      expect(execute).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('still reports what a dialogue threw when nothing was cancelled', async () => {
    const run = toolExecutor('checkout', {
      confirm: () => {
        throw new Error('dialogue failed to open')
      },
      description: 'Place the order',
      execute: () => 'ran',
    })

    await expect(run({}, { signal: new AbortController().signal })).resolves.toBe('Error: dialogue failed to open')
  })

  it('tells a running handler about a cancel whose event was swallowed, without AbortSignal.any()', async () => {
    vi.stubGlobal('AbortSignal', {})

    try {
      const stop = new AbortController()
      let running = false

      stop.signal.addEventListener('abort', (event) => event.stopImmediatePropagation())

      const run = toolExecutor('search', {
        description: 'Search',
        execute: (_input, { signal }) => {
          running = true

          return new Promise<string>((resolve) => {
            signal.addEventListener('abort', () => resolve('stopped'))
          })
        },
      })

      const result = run({}, { signal: stop.signal })

      await vi.waitFor(() => expect(running).toBe(true))
      stop.abort()

      await expect(result).resolves.toBe('stopped')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('leaves no listener on the registration signal without AbortSignal.any()', async () => {
    // A browser from before AbortSignal.any(): the constructor is there, the method is not.
    vi.stubGlobal('AbortSignal', {})

    try {
      const registration = new AbortController()
      const added = vi.spyOn(registration.signal, 'addEventListener')
      const removed = vi.spyOn(registration.signal, 'removeEventListener')
      const run = toolExecutor('read', { description: 'Read', execute: () => 'ok' }, {}, undefined, registration.signal)

      for (let call = 0; call < 25; call++) {
        await run({}, { signal: new AbortController().signal })
      }

      expect(added).toHaveBeenCalledTimes(25)
      expect(removed.mock.calls).toEqual(added.mock.calls.map(([type, listener]) => [type, listener]))
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('a schema with Standard JSON Schema and no toJSONSchema(), such as Effect', () => {
  beforeEach(() => installTestModelContext())

  // An Effect schema is a function: handed to the browser as it is, JSON.stringify gives nothing and Chrome refuses the tool.
  const Order = Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(Schema.Struct({ sku: Schema.String })))

  it('registers the JSON Schema it describes, and validates input with it', async () => {
    const r = tools({ order: { description: 'Order one item', input: Order, execute: ({ sku }) => `ordered ${sku}` } })
    await r.mount()

    const [tool] = await modelContext().getTools()
    expect(readInputSchema(tool?.inputSchema)).toMatchObject({ type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] })
    await expect(modelContext().executeTool(tool!, { sku: 'A1' })).resolves.toBe('ordered A1')
    await expect(modelContext().executeTool(tool!, {})).resolves.toContain('Invalid input')
  })

  it('reads the output side for outputSchema', async () => {
    const NumberFromString = Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(Schema.Struct({ n: Schema.NumberFromString })))
    const r = tools({ count: { description: 'Count', outputSchema: NumberFromString, execute: () => ({ n: 1 }) } })
    await r.mount()

    const [tool] = await modelContext().getTools()
    // The output side is the decoded number; the input side would be a string.
    expect(readInputSchema(tool?.outputSchema)).toMatchObject({ properties: { n: { anyOf: expect.arrayContaining([expect.objectContaining({ type: 'number' })]) } } })
  })
})

describe('a transforming Zod schema with Standard JSON Schema', () => {
  beforeEach(() => installTestModelContext())

  it('advertises the string input and passes the decoded number to execute', async () => {
    const input = z.object({ n: z.string().transform(Number) })
    const registry = tools({ count: { description: 'Count', input, execute: ({ n }) => String(n + 1) } })
    await registry.mount()

    const [tool] = await modelContext().getTools()
    expect(readInputSchema(tool?.inputSchema)).toMatchObject({ properties: { n: { type: 'string' } } })
    await expect(modelContext().executeTool(tool!, { n: '2' })).resolves.toBe('3')
  })
})

describe('a schema that implements only Standard JSON Schema', () => {
  beforeEach(() => installTestModelContext())

  const jsonSchema = () => ({ type: 'object', properties: { q: { type: 'string' } }, required: ['q'] })
  // No validate: that is Standard Schema, a separate interface this schema doesn't implement.
  const input = { '~standard': { version: 1, vendor: 'describe-only', jsonSchema: { input: jsonSchema, output: jsonSchema } } }

  it('registers, runs, and checks required fields as it would a raw JSON Schema', async () => {
    const registry = tools({ search: { description: 'Search', input, execute: (args) => (args as { q: string }).q.toUpperCase() } })
    await registry.mount()

    const [tool] = await modelContext().getTools()
    expect(readInputSchema(tool?.inputSchema)).toEqual(jsonSchema())
    await expect(modelContext().executeTool(tool!, { q: 'hi' })).resolves.toBe('HI')
    await expect(modelContext().executeTool(tool!, {})).resolves.toContain('missing required: q')
  })

  it('checks the required fields it registered, not ones a later conversion reports', async () => {
    let required = ['q']
    const live = () => ({ type: 'object', properties: { q: { type: 'string' } }, required })
    const schema = { '~standard': { version: 1, vendor: 'describe-only', jsonSchema: { input: live, output: live } } }
    const registry = tools({ search: { description: 'Search', input: schema, execute: () => 'ok' } })
    await registry.mount()
    required = ['q', 'page']

    const [tool] = await modelContext().getTools()
    await expect(modelContext().executeTool(tool!, { q: 'hi' })).resolves.toBe('ok')
  })

  it('keeps the registered required fields when the converter reuses a mutable array', async () => {
    const required = ['q']

    const convert = () => ({
      type: 'object',
      properties: { q: { type: 'string' }, page: { type: 'number' } },
      required,
    })

    const schema = {
      '~standard': { version: 1, vendor: 'describe-only', jsonSchema: { input: convert, output: convert } },
    }

    const registry = tools({ search: { description: 'Search', input: schema, execute: () => 'ok' } })
    await registry.mount()
    required.push('page')

    const [tool] = await modelContext().getTools()
    expect(readInputSchema(tool?.inputSchema)).toMatchObject({ required: ['q'] })
    await expect(modelContext().executeTool(tool!, { q: 'hi' })).resolves.toBe('ok')
  })

  it('checks the required fields the browser serialized, after toJSON()', async () => {
    const convert = () => ({
      type: 'object',
      properties: { q: { type: 'string' } },
      required: ['q'],
      toJSON: () => ({ type: 'object', properties: { q: { type: 'string' } } }),
    })

    const schema = { '~standard': { version: 1, vendor: 'describe-only', jsonSchema: { input: convert, output: convert } } }
    const registry = tools({ search: { description: 'Search', input: schema, execute: () => 'ok' } })
    await registry.mount()

    const [tool] = await modelContext().getTools()
    expect(readInputSchema(tool?.inputSchema)).not.toHaveProperty('required')
    await expect(modelContext().executeTool(tool!, {})).resolves.toBe('ok')
  })

  it('registers and checks one serialization when toJSON() is stateful', async () => {
    let calls = 0

    const convert = () => ({
      toJSON: () => ({ type: 'object', properties: { q: { type: 'string' } }, ...(calls++ === 0 && { required: ['q'] }) }),
    })

    const schema = { '~standard': { version: 1, vendor: 'describe-only', jsonSchema: { input: convert, output: convert } } }
    const registry = tools({ search: { description: 'Search', input: schema, execute: () => 'ok' } })
    await registry.mount()

    const [tool] = await modelContext().getTools()
    expect(readInputSchema(tool?.inputSchema)).toMatchObject({ required: ['q'] })
    await expect(modelContext().executeTool(tool!, {})).resolves.toContain('missing required: q')
  })

  it('registers the output schema used for descriptor comparison', async () => {
    let serializations = 0

    const outputSchema = {
      toJSON: () => ({
        type: 'object',
        properties: { result: { type: serializations++ === 1 ? 'number' : 'string' } },
      }),
    }

    const registry = tools({ search: { description: 'Search', outputSchema, execute: () => ({ result: 'ok' }) } })
    await registry.mount()

    const [mounted] = await modelContext().getTools()
    expect(readInputSchema(mounted?.outputSchema)).toMatchObject({ properties: { result: { type: 'string' } } })

    await registry.revalidate()

    const [revalidated] = await modelContext().getTools()
    expect(readInputSchema(revalidated?.outputSchema)).toMatchObject({ properties: { result: { type: 'number' } } })
  })

  it('registers the other tools when one converter throws, then reports it', async () => {
    const broken = { '~standard': { version: 1, vendor: 'broken', jsonSchema: { input: () => { throw new Error('cannot convert') }, output: jsonSchema } } }

    const registry = tools({
      bad: { description: 'Bad', input: broken, execute: () => 'no' },
      good: { description: 'Good', input: { '~standard': { version: 1, vendor: 'describe-only', jsonSchema: { input: jsonSchema, output: jsonSchema } } }, execute: () => 'ok' },
    })

    await expect(registry.mount()).rejects.toThrow('cannot convert')
    expect((await modelContext().getTools()).map((t) => t.name)).toEqual(['good'])
  })

  it('refuses a schema whose first serialization is empty, even if a later one is not', async () => {
    let calls = 0
    const input = { toJSON: () => (calls++ === 0 ? undefined : { type: 'object', required: ['q'] }) }
    const registry = tools({ search: { description: 'Search', input, execute: () => 'ok' } })

    await expect(registry.mount()).rejects.toThrow('serializes to nothing')
    expect(await modelContext().getTools()).toEqual([])
  })

  it('treats an inherited property as missing', async () => {
    const own = () => ({ type: 'object', required: ['constructor'] })
    const input = { '~standard': { version: 1, vendor: 'describe-only', jsonSchema: { input: own, output: own } } }
    const registry = tools({ search: { description: 'Search', input, execute: () => 'ok' } })
    await registry.mount()

    const [tool] = await modelContext().getTools()
    await expect(modelContext().executeTool(tool!, {})).resolves.toContain('missing required: constructor')
  })

  it('preserves the converter receiver when converting an input schema', async () => {
    const schema = {
      '~standard': {
        version: 1,
        vendor: 'describe-only',
        jsonSchema: {
          input() { return this.output() },
          output: jsonSchema,
        },
      },
    }

    const registry = tools({ search: { description: 'Search', input: schema, execute: () => 'ok' } })
    await registry.mount()

    const [tool] = await modelContext().getTools()
    expect(readInputSchema(tool?.inputSchema)).toEqual(jsonSchema())
  })
})
