import { describe, expect, it } from 'vitest'
import { analyzeContext, analyzeResult, analyzeTool } from './analyze'

const codes = (xs: Array<{ code: string }>) => xs.map((x) => x.code).sort()

describe('analyzeResult — what the agent actually received', () => {
  it('flags an MCP envelope, which Chrome never unwraps', () => {
    const out = analyzeResult('{"content":[{"type":"text","text":"hi"}]}')
    expect(codes(out)).toContain('mcp-envelope')
    expect(out[0]!.message).toMatch(/unwrap/i)
  })

  it('flags the literal string "undefined"', () => {
    expect(codes(analyzeResult('undefined'))).toContain('undefined-result')
  })

  it('is quiet for a plain string result', () => {
    expect(analyzeResult('Added 2 items to your cart')).toEqual([])
  })

  it('is quiet for plain JSON data', () => {
    expect(analyzeResult('{"items":[1,2]}')).toEqual([])
  })

  it('flags an empty result as invisible to the agent', () => {
    expect(codes(analyzeResult(''))).toContain('empty-result')
  })
})

describe('analyzeTool — will an agent be able to use this?', () => {
  const base = { description: 'Search the product catalogue by keyword', name: 'search' }

  it('is quiet for a well-formed tool', () => {
    expect(
      analyzeTool({
        ...base,
        inputSchema: { properties: { q: { description: 'the query', type: 'string' } }, type: 'object' },
      }),
    ).toEqual([])
  })

  it('flags a description too thin for an agent to choose on', () => {
    expect(codes(analyzeTool({ ...base, description: 'search' }))).toContain('thin-description')
  })

  it('flags schema properties with no description', () => {
    const out = analyzeTool({
      ...base,
      inputSchema: { properties: { q: { type: 'string' } }, type: 'object' },
    })
    expect(codes(out)).toContain('undescribed-parameter')
    expect(out[0]!.message).toContain('q')
  })

  it('flags names the spec forbids', () => {
    expect(codes(analyzeTool({ ...base, name: 'search products!' }))).toContain('invalid-name')
  })

  it('flags annotations the draft does not define', () => {
    const out = analyzeTool({ ...base, annotations: { destructiveHint: true } })
    expect(codes(out)).toContain('unknown-annotation')
    expect(out[0]!.message).toContain('destructiveHint')
  })

  it('accepts the enum hints Chrome 162 returns', () => {
    const annotations = { audienceHint: 'unknown', effectHint: 'none', outputTrustHint: 'untrusted' }
    expect(codes(analyzeTool({ ...base, annotations }))).not.toContain('unknown-annotation')
  })

  it('accepts the annotations that do exist', () => {
    expect(
      analyzeTool({
        ...base,
        annotations: {
          consequentialHint: true,
          debugging: true,
          readOnlyHint: true,
          untrustedContentHint: false,
        },
      }),
    ).toEqual([])
  })

  it('parses inputSchema when Chrome hands it back as a JSON string', () => {
    const out = analyzeTool({
      ...base,
      inputSchema: '{"type":"object","properties":{"q":{"type":"string"}}}',
    })
    expect(codes(out)).toContain('undescribed-parameter')
  })
})

// Character budgets recommended by the Chrome team in "Build secure WebMCP
// tools" — guidance about agent guardrails, not limits the browser enforces.
describe('character budgets', () => {
  const base = { description: 'Search the product catalogue', name: 'search' }

  it('flags a description over 500 characters', () => {
    expect(codes(analyzeTool({ ...base, description: 'x'.repeat(501) }))).toContain(
      'over-budget-description',
    )
    expect(codes(analyzeTool({ ...base, description: 'x'.repeat(500) }))).not.toContain(
      'over-budget-description',
    )
  })

  it('flags a tool name over 30 characters', () => {
    const out = analyzeTool({ ...base, name: 'a'.repeat(31) })
    expect(codes(out)).toContain('over-budget-name')
  })

  it('flags a parameter name and a parameter description over budget', () => {
    const long = analyzeTool({
      ...base,
      inputSchema: {
        properties: { [`q${'x'.repeat(30)}`]: { description: 'y'.repeat(151), type: 'string' } },
        type: 'object',
      },
    })
    expect(codes(long)).toContain('over-budget-name')
    expect(codes(long)).toContain('over-budget-description')
  })

  it('flags a result over 1.5K, which an agent may not read whole', () => {
    expect(codes(analyzeResult('x'.repeat(1501)))).toContain('over-budget-result')
    expect(codes(analyzeResult('x'.repeat(1500)))).not.toContain('over-budget-result')
  })
})

describe('analyzeContext', () => {
  it('says nothing when the page owns the top frame', () => {
    expect(analyzeContext({ isTopFrame: true })).toEqual([])
  })

  // Measured in Chrome 152 (e2e/cdp.conformance.ts): a same-origin child
  // frame's registrations appear in the page's own getTools() and never reach
  // a client. Nothing throws, so the panel is the only place to learn it.
  it('warns that a child frame’s tools may never reach an agent', () => {
    const [finding] = analyzeContext({ isTopFrame: false })
    expect(finding?.code).toBe('child-frame-tools')
    expect(finding?.severity).toBe('warning')
  })
})
