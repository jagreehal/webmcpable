/**
 * Normalises a handler's return value into a string or plain JSON data. Every
 * rule here is measured in e2e/CHROME-CONFORMANCE.md. Data goes to the browser
 * as data: Chrome 162 delivers a JSON string to a CDP client as text.
 */
export type Handler<T> = () => T | Promise<T>

/** `JSON.parse`, typed as what it returns. */
export const parseJson: (json: string) => WebMCP.JsonValue = JSON.parse

const isText = (value: unknown): value is string => typeof value === 'string'

export async function toToolData(handler: Handler<unknown>): Promise<WebMCP.JsonValue> {
  let value: unknown
  try {
    value = await handler()
  } catch (error) {
    // Chrome replaces a thrown error with a generic UnknownError and drops the
    // message. Returning the text is the only way the agent learns what broke.
    return `Error: ${error instanceof Error ? error.message : String(error)}`
  }

  if (isText(value)) {return value}

  // Through JSON, so a `toJSON` or a later mutation resolves here. `undefined` becomes an
  // empty string: older Chrome delivers it as the literal text "undefined".
  return parseJson(JSON.stringify(value) ?? '""')
}

/** A normalised result as text, for `onCall` and the Prompt API. */
export const resultText = (result: WebMCP.JsonValue): string =>
  typeof result === 'string' ? result : JSON.stringify(result)

/** The same result as text, for tools you register with the browser API yourself. */
export const toToolResult = async (handler: Handler<unknown>): Promise<string> =>
  resultText(await toToolData(handler))
