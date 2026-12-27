import { expect, test } from '@playwright/test'
import { story } from 'executable-stories-playwright'

/** The draft's way to list and run tools, which the fake reproduces beside `document.modelContext`. */

interface Seen {
  count: unknown
  empty: unknown
  error: string
  initial: number
  names: Array<string>
  nothing: unknown
  string: string
}

test.beforeEach(async ({ page }) => {
  await page.goto('/e2e/fixtures/harness.html')
  await expect(page).toHaveTitle('ready')
})

test('ToolSource lists tools and Tool.execute() returns JSON values', async ({ page }, testInfo) => {
  test.skip(!(await page.evaluate(() => 'ToolSource' in window)), 'Chrome 162 adds ToolSource')

  story.init({ page }, testInfo)

  story.given('tools registered through window.toolManager')

  const seen = await page.evaluate<Seen>(`(async () => {
    const handlers = {
      count: () => ({ n: 1 }),
      empty: () => '',
      nothing: () => {},
      thrower: () => { throw new RangeError('boom') },
    }
    for (const [name, execute] of Object.entries(handlers)) {
      await window.toolManager.registerTool({
        execute,
        name,
        naturalLanguageProperties: { description: name, inputSchema: { type: 'object' }, outputSchema: {} },
      })
    }

    const source = new ToolSource(window)
    const initial = source.tools.length
    await new Promise((resolve) => source.addEventListener('change', resolve, { once: true }))
    const [count, empty, nothing, thrower] = source.tools

    return {
      count: await count.execute({}),
      empty: await empty.execute({}),
      error: await thrower.execute({}).catch(String),
      initial,
      names: source.tools.map(({ name }) => name),
      nothing: await nothing.execute({}),
      string: await count.execute('{}').catch(String),
    }
  })()`)

  story.then('the list starts empty and fills in name order')
  expect(seen.initial).toBe(0)
  expect(seen.names).toEqual(['count', 'empty', 'nothing', 'thrower'])

  story.then('results arrive as JSON values')
  expect([seen.count, seen.empty, seen.nothing]).toEqual([{ n: 1 }, '', null])

  story.then('a thrown error keeps its message')
  expect(seen.error).toBe('ToolExecutionError: boom')

  story.then('a JSON string is refused as input')
  expect(seen.string).toBe("TypeError: Failed to execute 'execute' on 'Tool': parameter 1 is not of type 'object'.")
})
