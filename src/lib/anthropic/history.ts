/**
 * History repair for the chat agent loop.
 *
 * Pure functions, deliberately free of `server-only` so they can be exercised
 * directly by `scripts/check-sanitize-history.ts` — the shapes handled here are
 * exactly the ones that produced a fatal, self-perpetuating 400 in production.
 */

import type Anthropic from '@anthropic-ai/sdk'

type AnyBlock = {
  type?: string
  id?: string
  tool_use_id?: string
  [key: string]: unknown
}

const PLACEHOLDER_RESULT = '(result delivered in an earlier turn of this session)'

function blocksOf(message: Anthropic.MessageParam | undefined): AnyBlock[] | null {
  if (!message) return null
  return Array.isArray(message.content) ? (message.content as AnyBlock[]) : null
}

/**
 * Make a client-supplied history legal before it reaches the API.
 *
 * The rule: an assistant message containing `tool_use` blocks must be followed
 * immediately by a user message carrying a `tool_result` for **every** one of
 * those ids, all in a single user turn. Violate it and the API 400s — fatally,
 * because the bad history is resent on every subsequent turn.
 *
 * This walks tool rounds as units rather than message-by-message. That is what
 * makes the *partial* case work: a round whose results were split across
 * messages, or cut short by a disconnect mid-round, is collapsed into one user
 * turn holding every id in `tool_use` order, real results where they exist and
 * placeholders where they do not. An earlier version backfilled a separate
 * synthetic message, which then shadowed the real partial results behind it and
 * reproduced the very 400 it was meant to prevent.
 *
 * A backstop, not the fix — the client is responsible for sending a history
 * that replays verbatim.
 */
export function sanitizeHistory(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = []
  let index = 0

  while (index < messages.length) {
    const message = messages[index]
    const content = blocksOf(message)

    if (message.role !== 'assistant' || !content) {
      // A tool_result out here answers no open round — it would 400 on its own.
      if (message.role === 'user' && content) {
        const kept = content.filter((block) => block.type !== 'tool_result')
        index += 1
        if (kept.length > 0) out.push({ ...message, content: kept as never })
        continue
      }
      out.push(message)
      index += 1
      continue
    }

    out.push(message)
    index += 1

    const toolUseIds = content
      .filter((block) => block.type === 'tool_use' && block.id)
      .map((block) => block.id as string)

    if (toolUseIds.length === 0) continue

    // Absorb every following user message that answers this round, however the
    // client happened to split them.
    const collected = new Map<string, AnyBlock>()
    const leftovers: AnyBlock[] = []

    while (index < messages.length) {
      const next = messages[index]
      const nextBlocks = blocksOf(next)
      if (next.role !== 'user' || !nextBlocks) break

      const answers = nextBlocks.filter(
        (block) =>
          block.type === 'tool_result' &&
          block.tool_use_id &&
          toolUseIds.includes(block.tool_use_id),
      )
      if (answers.length === 0) break

      for (const answer of answers) {
        collected.set(answer.tool_use_id as string, answer)
      }
      leftovers.push(...nextBlocks.filter((block) => block.type !== 'tool_result'))
      index += 1
    }

    const missing = toolUseIds.filter((id) => !collected.has(id))
    if (missing.length > 0) {
      console.warn(
        `[chat] backfilling ${missing.length} of ${toolUseIds.length} tool_result block(s).`,
      )
    }

    out.push({
      role: 'user',
      content: toolUseIds.map(
        (id) =>
          collected.get(id) ?? {
            type: 'tool_result',
            tool_use_id: id,
            content: PLACEHOLDER_RESULT,
          },
      ) as never,
    })

    if (leftovers.length > 0) {
      out.push({ role: 'user', content: leftovers as never })
    }
  }

  return out
}

/**
 * Cache the conversation prefix, not just the system prompt.
 *
 * With a system-only breakpoint every iteration reprocesses the whole grown
 * history at full price. A second breakpoint on the last block of the latest
 * turn lets each request read everything up to the previous turn from cache.
 * Cloned rather than mutated so `cache_control` never leaks into the array we
 * hand back to the client.
 */
export function withConversationBreakpoint(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const last = messages[messages.length - 1]
  const blocks = blocksOf(last)
  if (!last || !blocks || blocks.length === 0) return messages

  const cloned = blocks.map((block) => ({ ...block }))
  cloned[cloned.length - 1] = {
    ...cloned[cloned.length - 1],
    cache_control: { type: 'ephemeral' },
  }

  return [...messages.slice(0, -1), { ...last, content: cloned as never }]
}
