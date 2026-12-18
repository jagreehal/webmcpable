import { describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import { localTools } from './local'

const byName = (tools: ReturnType<typeof localTools>, name: string) =>
  tools.find((t) => t.name === name)!

describe('localTools()', () => {
  it('is the shape LanguageModel.create({ tools }) takes', () => {
    const [tool] = localTools({
      get_weather: {
        description: 'Get the weather in a location.',
        input: z.object({ location: z.string() }),
        execute: () => 'sunny',
      },
    })

    expect(tool).toMatchObject({
      description: 'Get the weather in a location.',
      name: 'get_weather',
      inputSchema: expect.objectContaining({ type: 'object' }),
    })
    expect(typeof tool!.execute).toBe('function')
  })

  it('serialises to the definition a server needs, without the handler', () => {
    const list = localTools({ view_cart: { description: 'Show the cart.', execute: () => 'empty' } })

    // oxlint-disable-next-line unicorn/prefer-structured-clone -- the JSON a chat loop posts is the subject
    expect(JSON.parse(JSON.stringify(list))).toEqual([
      { description: 'Show the cart.', inputSchema: expect.objectContaining({ type: 'object' }), name: 'view_cart' },
    ])
  })

  it('returns a string, whatever the handler returns', async () => {
    const tools = localTools({
      json: { description: 'j', execute: () => ({ a: 1 }) },
      nothing: { description: 'n', execute: () => undefined },
      throws: {
        description: 't',
        execute: () => {
          throw new Error('out of stock')
        },
      },
    })

    await expect(byName(tools, 'json').execute({})).resolves.toBe('{"a":1}')
    await expect(byName(tools, 'nothing').execute({})).resolves.toBe('')
    await expect(byName(tools, 'throws').execute({})).resolves.toBe('Error: out of stock')
  })

  it('validates input before the handler runs', async () => {
    const execute = vi.fn(() => 'ran')

    const [tool] = localTools({
      book: { description: 'b', input: z.object({ seats: z.number() }), execute },
    })

    await expect(tool!.execute({ seats: 'two' })).resolves.toMatch(/^Invalid input —/)
    expect(execute).not.toHaveBeenCalled()
  })

  it('omits a tool `when` denies, and keeps one that gives a reason', async () => {
    const execute = vi.fn(() => 'ran')

    const tools = localTools({
      checkout: { description: 'c', execute, when: () => false },
      export_report: {
        description: 'e',
        execute,
        when: () => 'Exports are not included in this workspace plan.',
      },
    })

    expect(tools.map((t) => t.name)).toEqual(['export_report'])
    await expect(byName(tools, 'export_report').execute({})).resolves.toBe(
      'Exports are not included in this workspace plan.',
    )
    expect(execute).not.toHaveBeenCalled()
  })

  it('refuses a tool whose `when` became false after the session was created', async () => {
    // A session holds the array it was created with. The page state moves
    // underneath it; the call must not still run.
    let allowed = true
    const execute = vi.fn(() => 'ran')

    const [tool] = localTools({
      checkout: { description: 'Place the order', execute, when: () => allowed },
    })

    allowed = false

    await expect(tool!.execute({})).resolves.toBe('checkout is not available right now.')
    expect(execute).not.toHaveBeenCalled()
  })

  it('asks before a mutating tool runs, and not for a read-only one', async () => {
    const confirm = vi.fn(() => false)
    const execute = vi.fn(() => 'ran')

    const tools = localTools(
      {
        read: { annotations: { readOnlyHint: true }, description: 'r', execute },
        write: { description: 'w', execute },
      },
      { confirm },
    )

    await expect(byName(tools, 'read').execute({})).resolves.toBe('ran')
    expect(confirm).not.toHaveBeenCalled()

    await expect(byName(tools, 'write').execute({})).resolves.toBe('write was not confirmed.')
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ name: 'write' }))
  })

  it('cancels a running call from the signal a chat loop passes', async () => {
    const stop = new AbortController()
    let running = false

    const [tool] = localTools({
      search: {
        description: 's',
        execute: (_input, { signal }) => {
          running = true

          return new Promise<string>((resolve) => {
            signal.addEventListener('abort', () => resolve('stopped'))
          })
        },
      },
    })

    const result = tool?.execute({}, { signal: stop.signal })

    await vi.waitFor(() => expect(running).toBe(true))
    stop.abort()

    await expect(result).resolves.toBe('stopped')

    // The Prompt API passes no signal.
    const [plain] = localTools({ read: { description: 'r', execute: () => 'ok' } })

    await expect(plain?.execute({}, {})).resolves.toBe('ok')
  })

  it('does not start a handler for a call that has already been cancelled', async () => {
    const execute = vi.fn(() => 'ran')
    const [tool] = localTools({ write: { description: 'Write an item', execute } })
    const stop = new AbortController()
    stop.abort()

    await tool!.execute({}, { signal: stop.signal })

    expect(execute).not.toHaveBeenCalled()
  })

  it('skips validation for a call that has already been cancelled', async () => {
    const check = vi.fn(async () => true)

    const [tool] = localTools({
      book: { description: 'Book seats', execute: () => 'ran', input: z.object({ seats: z.number() }).refine(check) },
    })

    const stop = new AbortController()

    stop.abort()

    await expect(tool?.execute({ seats: 2 }, { signal: stop.signal })).resolves.toBe('book was cancelled.')
    expect(check).not.toHaveBeenCalled()
  })

  it('settles a cancelled call before its async validator finishes', async () => {
    let finishValidation!: (valid: boolean) => void
    const validation = new Promise<boolean>((resolve) => {finishValidation = resolve})
    const check = vi.fn(() => validation)
    const execute = vi.fn(() => 'ran')
    const stop = new AbortController()
    const settled = vi.fn()

    const [tool] = localTools({
      book: { description: 'Book seats', execute, input: z.object({ seats: z.number() }).refine(check) },
    })

    const result = tool?.execute({ seats: 2 }, { signal: stop.signal })

    void result?.then(settled)
    await vi.waitFor(() => expect(check).toHaveBeenCalled())
    stop.abort()

    try {
      await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('book was cancelled.'))
    } finally {
      finishValidation(false)
      await result
    }

    expect(execute).not.toHaveBeenCalled()
  })

  it('cancels a running call in a browser without AbortSignal.any()', async () => {
    // A browser from before AbortSignal.any(): the constructor is there, the method is not.
    vi.stubGlobal('AbortSignal', {})

    try {
      const stop = new AbortController()
      let running = false

      const [tool] = localTools({
        search: {
          description: 's',
          execute: (_input, { signal }) => {
            running = true

            return new Promise<string>((resolve) => {
              signal.addEventListener('abort', () => resolve('stopped'))
            })
          },
        },
      })

      const result = tool?.execute({}, { signal: stop.signal })

      await vi.waitFor(() => expect(running).toBe(true))
      stop.abort()

      await expect(result).resolves.toBe('stopped')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('cancels a call whose abort event another listener swallowed', async () => {
    const stop = new AbortController()
    const execute = vi.fn(() => 'ran')
    const [tool] = localTools({ write: { description: 'Write an item', execute } })

    stop.signal.addEventListener('abort', (event) => event.stopImmediatePropagation())
    stop.abort()

    await expect(tool?.execute({}, { signal: stop.signal })).resolves.toBe('write was cancelled.')
    expect(execute).not.toHaveBeenCalled()
  })

  it.each(['with', 'without'])('runs a call whose signal only had an abort event dispatched, %s AbortSignal.any()', async (mode) => {
    if (mode === 'without') {vi.stubGlobal('AbortSignal', {})}

    try {
      const stop = new AbortController()

      const [tool] = localTools(
        { write: { description: 'Write an item', execute: () => 'ran' } },
        {
          // The event fires while the approval is open; the signal never aborts.
          confirm: () => {
            stop.signal.dispatchEvent(new Event('abort'))

            return true
          },
        },
      )

      await expect(tool?.execute({}, { signal: stop.signal })).resolves.toBe('ran')
      expect(stop.signal.aborted).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('leaves no listener on the chat\'s signal after 25 calls, without AbortSignal.any()', async () => {
    vi.stubGlobal('AbortSignal', {})

    try {
      const stop = new AbortController()
      const added = vi.spyOn(stop.signal, 'addEventListener')
      const removed = vi.spyOn(stop.signal, 'removeEventListener')
      const [tool] = localTools({ read: { description: 'Read an item', execute: () => 'ok' } })

      for (let call = 0; call < 25; call++) {
        await tool?.execute({}, { signal: stop.signal })
      }

      expect(added).toHaveBeenCalledTimes(25)
      expect(removed.mock.calls).toEqual(added.mock.calls.map(([type, listener]) => [type, listener]))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('honours a signal from another window, which is no AbortSignal of this one', async () => {
    // What a same-origin iframe's signal looks like from here: the right shape,
    // and not an instance of this window's AbortSignal.
    class ForeignSignal extends EventTarget implements AbortSignal {
      aborted = false
      onabort = null
      reason = 'stopped'

      throwIfAborted(): void {
        if (this.aborted) {throw new Error(this.reason)}
      }
    }

    let running = false

    const [tool] = localTools({
      write: {
        description: 'Write an item',
        execute: (_input, { signal }) => {
          running = true

          return new Promise<string>((resolve) => {
            signal.addEventListener('abort', () => resolve('stopped'))
          })
        },
      },
    })

    const stopped = new ForeignSignal()

    stopped.aborted = true

    await expect(tool?.execute({}, { signal: stopped })).resolves.toBe('write was cancelled.')
    expect(running).toBe(false)

    const later = new ForeignSignal()
    const result = tool?.execute({}, { signal: later })

    await vi.waitFor(() => expect(running).toBe(true))
    later.aborted = true
    later.dispatchEvent(new Event('abort'))

    await expect(result).resolves.toBe('stopped')
  })

  it('keeps the required fields it was built with when the exposed schema is edited', async () => {
    const [tool] = localTools({ search: { description: 'Search', input: { type: 'object', required: ['q'] }, execute: () => 'ok' } })

    ;(tool!.inputSchema.required as Array<string>).push('page')
    await expect(tool!.execute({ q: 'hi' })).resolves.toBe('ok')
  })
})
