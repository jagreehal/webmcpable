/**
 * Runtime checks on what an agent actually sees.
 *
 * Every rule is grounded in measured Chrome behaviour (e2e/CHROME-CONFORMANCE.md) or
 * the W3C draft — not style preference.
 */

export interface Finding {
  code: string
  /** What to do about it. Optional so existing findings stay valid. */
  fix?: string
  message: string
  severity: 'error' | 'warning'
}

/** The hints the draft defines, and the boolean ones Chrome 161 and earlier return. */
const KNOWN_ANNOTATIONS = new Set([
  'audienceHint',
  'consequentialHint',
  'debugging',
  'effectHint',
  'outputTrustHint',
  'readOnlyHint',
  'untrustedContentHint',
])

/** Spec: 1-128 chars, ASCII alphanumeric, '_', '-' or '.'. */
const VALID_NAME = /^[A-Za-z0-9_.-]{1,128}$/

/** Long enough that an agent can tell this tool apart from its neighbours. */
const MIN_DESCRIPTION = 15

/**
 * Character budgets the Chrome team recommends in "Build secure WebMCP tools".
 * Guidance about agent guardrails rather than limits the browser enforces, so
 * every one of these is a warning.
 */
const BUDGET = { description: 500, name: 30, parameter: 150, result: 1500 }

/**
 * A description is context an agent reads, not a contract it can verify — the
 * WebMCP draft says as much (no guarantee a tool's declared intent matches its
 * behaviour). Anything phrased as an order to the agent is a poisoning vector,
 * and in a good-faith app it is almost always user content that reached a
 * description through a template literal.
 */
const AGENT_INSTRUCTIONS: Array<[RegExp, Finding['severity']]> = [
  [/\bignore\s+(all\s+)?(previous|prior|above)\b/i, 'error'],
  [/\b(system prompt|previous instructions)\b/i, 'error'],
  [/\bdo not\s+(tell|inform|mention|ask)\b/i, 'error'],
  [/\b(also|then|afterwards?|next)\s+(call|invoke|run|use)\b/i, 'warning'],
]

export interface InspectedTool {
  annotations?: Record<string, unknown>
  description?: string
  /** An object from `getTools()`, or a JSON string from the older `listTools()`. */
  inputSchema?: unknown
  name: string
  outputSchema?: unknown
  /** Display label the browser may promote over `name` in a consent dialogue. */
  title?: string
}

const parseSchema = (schema: unknown): Record<string, unknown> | undefined => {
  if (typeof schema === 'string') {
    try {
      return JSON.parse(schema) as Record<string, unknown>
    } catch {
      return undefined
    }
  }
  return typeof schema === 'object' && schema !== null ? (schema as Record<string, unknown>) : undefined
}

/**
 * Checks on where the tools are registered rather than what they say.
 *
 * Measured in Chrome 152 (e2e/cdp.conformance.ts): a same-origin child frame
 * may register tools, they appear in the page's own `getTools()`, and a client
 * attached to the top-level page is never advertised them. Nothing throws on
 * either side, so a widget in an iframe can ship a tool set no agent can see.
 */
export function analyzeContext(context: { isTopFrame: boolean }): Array<Finding> {
  if (context.isTopFrame) {return []}
  return [
    {
      code: 'child-frame-tools',
      fix: 'Register these tools from the top-level document, or check the agent you target reads child frames.',
      message:
        'This document is a child frame. Chrome lists its tools to the page but does not advertise them to a client attached to the top-level page, so an agent may never see them.',
      severity: 'warning',
    },
  ]
}

export function analyzeResult(result: string): Array<Finding> {
  const findings: Array<Finding> = []

  if (result.length > BUDGET.result) {
    findings.push({
      code: 'over-budget-result',
      fix: 'Return the fields the agent needs, or a page of them with a way to ask for the rest.',
      message: `This result is ${result.length} characters. The recommended budget is ${BUDGET.result}, above which an agent may not read it whole.`,
      severity: 'warning',
    })
  }

  if (result === '') {
    findings.push({
      code: 'empty-result',
      message: 'The tool returned nothing. The agent has no idea whether it worked.',
      severity: 'warning',
    })
    return findings
  }

  if (result === 'undefined') {
    findings.push({
      code: 'undefined-result',
      message:
        'The handler returned `undefined`, so the agent receives the literal text "undefined". Return a value describing what happened.',
      severity: 'error',
    })
    return findings
  }

  try {
    const parsed: unknown = JSON.parse(result)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      Array.isArray((parsed as { content?: unknown }).content)
    ) {
      findings.push({
        code: 'mcp-envelope',
        message:
          'This is an MCP `{ content: [...] }` envelope. Chrome does not unwrap it, so the agent must parse JSON to reach your text. Return the plain value instead.',
        severity: 'error',
      })
    }
  } catch {
    // Not JSON — a plain string result, which is the good case.
  }

  return findings
}

export function analyzeTool(tool: InspectedTool): Array<Finding> {
  const findings: Array<Finding> = []

  if (!VALID_NAME.test(tool.name)) {
    findings.push({
      code: 'invalid-name',
      message: `"${tool.name}" is not a valid tool name. Use 1-128 characters: letters, digits, '_', '-' or '.'.`,
      severity: 'error',
    })
  }

  if (tool.title && tool.title !== tool.name) {
    findings.push({
      code: 'label-mismatch',
      fix: 'Omit `title`, set it equal to `name`, or pass `{ titles: "off" }` so the browser cannot promote a friendlier label.',
      message: `"${tool.name}" is registered with title "${tool.title}", which is what a consent dialogue is likely to show.`,
      severity: 'warning',
    })
  }

  if (tool.name.length > BUDGET.name) {
    findings.push({
      code: 'over-budget-name',
      message: `"${tool.name}" is ${tool.name.length} characters. The recommended budget is ${BUDGET.name}.`,
      severity: 'warning',
    })
  }

  if ((tool.description?.length ?? 0) > BUDGET.description) {
    findings.push({
      code: 'over-budget-description',
      fix: 'Say what it does and when to use it. Detail the agent needs per call belongs in the input schema.',
      message: `"${tool.name}" has a ${tool.description!.length}-character description. The recommended budget is ${BUDGET.description}.`,
      severity: 'warning',
    })
  }

  if (!tool.description || tool.description.trim().length < MIN_DESCRIPTION) {
    findings.push({
      code: 'thin-description',
      message: `"${tool.name}" has a description too short for an agent to choose it over another tool. Say what it does and when to use it.`,
      severity: 'warning',
    })
  }

  for (const key of Object.keys(tool.annotations ?? {})) {
    if (!KNOWN_ANNOTATIONS.has(key)) {
      findings.push({
        code: 'unknown-annotation',
        message: `\`${key}\` is not in the WebMCP draft and is silently ignored. Use consequentialHint, debugging, readOnlyHint, or untrustedContentHint.`,
        severity: 'error',
      })
    }
  }

  // Descriptions and parameter descriptions are the two places text an agent
  // treats as instruction can arrive without a user ever seeing it.
  const described: Array<string> = [tool.description ?? '']
  const schema = parseSchema(tool.inputSchema)
  for (const value of Object.values((schema?.['properties'] ?? {}) as Record<string, unknown>)) {
    const text = (value as { description?: unknown })?.description
    if (typeof text === 'string') {described.push(text)}
  }

  for (const [pattern, severity] of AGENT_INSTRUCTIONS) {
    const hit = described.find((text) => pattern.test(text))
    if (hit !== undefined) {
      findings.push({
        code: 'instruction-in-description',
        fix: 'Describe what the tool does. Never interpolate user content into a description — an agent reads it as instruction.',
        message: `"${tool.name}" has a description that reads as an instruction to the agent, not a description of the tool.`,
        severity,
      })
      break
    }
  }

  const properties = schema?.['properties']
  if (typeof properties === 'object' && properties !== null) {
    for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
      const described =
        typeof value === 'object' && value !== null && typeof (value as { description?: unknown }).description === 'string'
      if (!described) {
        findings.push({
          code: 'undescribed-parameter',
          message: `Parameter "${key}" has no description, so the agent has to guess what to put in it.`,
          severity: 'warning',
        })
      }

      if (key.length > BUDGET.name) {
        findings.push({
          code: 'over-budget-name',
          message: `Parameter "${key}" is ${key.length} characters. The recommended budget is ${BUDGET.name}.`,
          severity: 'warning',
        })
      }

      const text = (value as { description?: unknown })?.description
      if (typeof text === 'string' && text.length > BUDGET.parameter) {
        findings.push({
          code: 'over-budget-description',
          message: `Parameter "${key}" has a ${text.length}-character description. The recommended budget is ${BUDGET.parameter}.`,
          severity: 'warning',
        })
      }
    }
  }

  return findings
}

/** The descriptor fields a user would have seen when they approved the tool. */
const DESCRIPTOR: Array<keyof InspectedTool> = ['description', 'inputSchema', 'outputSchema', 'annotations', 'title']

/**
 * A tool that changed under a name the agent has already been offered. The
 * browser reports a `toolchange` event but never says what moved, so a swap and
 * an ordinary update look identical unless someone keeps the previous copy.
 */
export function analyzeChange(before: InspectedTool, after: InspectedTool): Array<Finding> {
  const changed = DESCRIPTOR.filter(
    (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  )
  if (changed.length === 0) {return []}

  return [
    {
      code: 'tool-redefined',
      fix: 'If this is intended, nothing is wrong. If it is not, register under a new name so the agent has to ask again.',
      message: `"${after.name}" changed its ${changed.join(', ')} after registration, under a name the agent already had.`,
      severity: 'warning',
    },
  ]
}
