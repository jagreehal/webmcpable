import { describe, expect, it } from 'vitest'
import { toToolData, toToolResult } from './result'

// Every expectation here is measured Chrome behaviour, re-confirmed on 155.
// Re-run the conformance lane before changing one (`pnpm --filter webmcpable test:conformance`).
describe('toToolResult', () => {
  it('passes strings through untouched', async () => {
    expect(await toToolResult(() => 'hello')).toBe('hello')
  })

  it('does not wrap in an MCP envelope (Chrome never unwraps it)', async () => {
    const out = await toToolResult(() => 'hello')
    expect(out).not.toContain('content')
  })

  it('maps undefined to empty string, not the literal "undefined"', async () => {
    expect(await toToolResult(() => undefined)).toBe('')
  })

  it('serialises objects as JSON', async () => {
    expect(await toToolResult(() => ({ a: 1 }))).toBe('{"a":1}')
  })

  it('serialises null and numbers', async () => {
    expect(await toToolResult(() => null)).toBe('null')
    expect(await toToolResult(() => 42)).toBe('42')
  })

  it('returns thrown errors as readable text (Chrome erases thrown messages)', async () => {
    const out = await toToolResult(() => {
      throw new Error('boom')
    })
    expect(out).toContain('boom')
  })

  it('awaits async handlers', async () => {
    expect(await toToolResult(async () => 'later')).toBe('later')
  })
})

describe('toToolData', () => {
  it('returns objects as plain JSON data', async () => {
    expect(await toToolData(() => ({ a: 1, at: new Date(0), gone: undefined }))).toEqual({ a: 1, at: '1970-01-01T00:00:00.000Z' })
  })

  it('leaves a string that holds JSON as a string', async () => {
    expect(await toToolData(() => '{"a":1}')).toBe('{"a":1}')
  })

  it('keeps null and numbers', async () => {
    expect(await toToolData(() => null)).toBeNull()
    expect(await toToolData(() => 42)).toBe(42)
  })

  it.each([undefined, () => 'x'])('maps %s, which JSON drops, to an empty string', async (value) => {
    expect(await toToolData(() => value)).toBe('')
  })
})
