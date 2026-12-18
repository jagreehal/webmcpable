import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithToolCalls } from 'ai'
import { useEffect, useRef } from 'react'
import type { LocalTool } from 'webmcpable/local'

/** A small model can loop on its own tool calls, so a turn stops here. */
const MAX_STEPS = 8

/** The chat lists and runs the shop's tools through `page`, in every browser. */
export function useAssistant(page: () => Array<LocalTool>) {
  // Stop aborts this, which cancels the turn's calls and closes an open approval.
  const turn = useRef(new AbortController())
  // useChat keeps its first callbacks, so they read the latest tools from here.
  const local = useRef(page)
  useEffect(() => {
    local.current = page
  })

  const { addToolOutput, error, messages, sendMessage, status, stop } = useChat({
    async onToolCall({ toolCall }) {
      if (!toolCall.dynamic) {return}

      const { input, toolCallId, toolName: tool } = toolCall

      // addToolOutput is not awaited: it waits for this callback to finish.
      try {
        const output = await (local.current().find(({ name }) => name === tool)?.execute(input, { signal: turn.current.signal }) ??
          `${tool} is not available right now.`)

        void addToolOutput({ output, tool, toolCallId })
      } catch (error_) {
        const errorText = error_ instanceof Error ? error_.message : String(error_)
        void addToolOutput({ errorText, state: 'output-error', tool, toolCallId })
      }
    },
    sendAutomaticallyWhen: ({ messages: all }) =>
      lastAssistantMessageIsCompleteWithToolCalls({ messages: all }) &&
      (all.at(-1)?.parts.filter(({ type }) => type === 'step-start').length ?? 0) < MAX_STEPS,
    // oxlint-disable-next-line refs -- read when a message is sent, after render
    transport: new DefaultChatTransport({
      api: '/api/chat',
      // Listed per request, so the model gets the tools as they are now.
      // JSON drops a tool's `execute`, leaving the definition.
      prepareSendMessagesRequest: ({ messages: all }) => ({ body: { messages: all, tools: local.current() } }),
    }),
  })

  const stopTurn = () => {
    turn.current.abort()
    turn.current = new AbortController()

    return stop()
  }

  return { busy: status === 'submitted' || status === 'streaming', error, messages, sendMessage, stop: stopTurn }
}
