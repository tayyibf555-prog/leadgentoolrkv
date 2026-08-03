/**
 * POST /api/chat — the co-pilot's streaming agent loop.
 *
 * The **client owns the conversation**. It sends the full prior content-block
 * history with every request and appends the `assistant_message` event we emit
 * at the end of each turn. That inversion is deliberate: this environment has
 * no service role key and no auth users, so a database read can fail and the
 * chat still has to work in front of a client. Persistence is attempted and
 * silently skipped on failure — it is a record, not the source of truth.
 *
 * Wire format is SSE over a TransformStream. EventSource cannot POST, so the
 * browser reads this with `fetch` + a ReadableStream reader.
 */

import { NextResponse } from 'next/server'
import type Anthropic from '@anthropic-ai/sdk'

import {
  CHAT_EFFORT,
  CHAT_MAX_TOKENS,
  CHAT_MODEL,
  getAnthropic,
} from '@/lib/anthropic/client'
import { SYSTEM_PROMPT } from '@/lib/anthropic/prompts'
import { TOOLS, executeTool, type ToolContext } from '@/lib/anthropic/tools'
import { createClient } from '@/lib/supabase/server'

export const maxDuration = 300

/** Runaway guard. A well-behaved plan-and-approve turn uses one or two. */
const MAX_ITERATIONS = 8

type ChatRequestBody = {
  messages?: Anthropic.MessageParam[]
  chatId?: string | null
}

type AnyBlock = { type?: string; id?: string; tool_use_id?: string }

/**
 * Make a client-supplied history legal before it reaches the API.
 *
 * The rule being enforced: an assistant message containing `tool_use` blocks
 * must be followed immediately by a user message carrying a `tool_result` for
 * every one of those ids. A client that replays only the assistant turns
 * produces `tool_use ids were found without tool_result blocks immediately
 * after` — a 400 that kills the conversation permanently, because the bad
 * history is resent on every subsequent turn.
 *
 * This is a backstop, not the fix: the client is responsible for sending a
 * history that would replay verbatim. It exists so that one malformed turn
 * degrades into a slightly lossy transcript instead of a dead chat.
 */
function sanitizeHistory(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = []

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    const content = Array.isArray(message.content) ? message.content : null

    // Drop tool_results that answer nothing — they 400 just as hard.
    if (message.role === 'user' && content) {
      const previous = out[out.length - 1]
      const openIds = new Set<string>()
      if (previous?.role === 'assistant' && Array.isArray(previous.content)) {
        for (const block of previous.content as AnyBlock[]) {
          if (block.type === 'tool_use' && block.id) openIds.add(block.id)
        }
      }

      const kept = content.filter((block) => {
        const candidate = block as AnyBlock
        if (candidate.type !== 'tool_result') return true
        return Boolean(candidate.tool_use_id && openIds.has(candidate.tool_use_id))
      })

      if (kept.length === 0) continue
      out.push({ ...message, content: kept })
      continue
    }

    out.push(message)

    if (message.role !== 'assistant' || !content) continue

    const toolUseIds = (content as AnyBlock[])
      .filter((block) => block.type === 'tool_use' && block.id)
      .map((block) => block.id as string)

    if (toolUseIds.length === 0) continue

    const next = messages[index + 1]
    const answered = new Set<string>()
    if (next?.role === 'user' && Array.isArray(next.content)) {
      for (const block of next.content as AnyBlock[]) {
        if (block.type === 'tool_result' && block.tool_use_id) {
          answered.add(block.tool_use_id)
        }
      }
    }

    const missing = toolUseIds.filter((id) => !answered.has(id))
    if (missing.length === 0) continue

    console.warn(
      `[chat] history was missing tool_result for ${missing.length} tool_use block(s); backfilling.`,
    )
    out.push({
      role: 'user',
      content: missing.map((id) => ({
        type: 'tool_result' as const,
        tool_use_id: id,
        content: '(result delivered in an earlier turn of this session)',
      })),
    })
  }

  return out
}

export async function POST(request: Request) {
  let body: ChatRequestBody
  try {
    body = (await request.json()) as ChatRequestBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const history = Array.isArray(body.messages) ? body.messages : []
  if (history.length === 0) {
    return NextResponse.json({ error: 'messages is required.' }, { status: 400 })
  }

  // Auth is advisory here: the app may be running with the login wall off, and
  // a missing session must not block the demo.
  let supabase: ToolContext['supabase'] = null
  try {
    supabase = await createClient()
    await supabase.auth.getUser()
  } catch (error) {
    console.warn(
      '[chat] no Supabase session available; running without persistence.',
      error instanceof Error ? error.message : error,
    )
    supabase = null
  }

  const ctx: ToolContext = { supabase, chatId: body.chatId ?? null }

  const encoder = new TextEncoder()
  const stream = new TransformStream()
  const writer = stream.writable.getWriter()

  const send = async (event: Record<string, unknown>) => {
    await writer.write(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
  }

  // Fire and forget: the response headers must go out before the model responds,
  // or the browser sits on a blank screen for the length of the first turn.
  void (async () => {
    const working: Anthropic.MessageParam[] = sanitizeHistory(history)

    try {
      const anthropic = getAnthropic()

      for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
        const modelStream = anthropic.messages.stream({
          model: CHAT_MODEL,
          max_tokens: CHAT_MAX_TOKENS,
          // No `temperature`, no `thinking`: both are removed on this model and
          // sending either returns a 400. Adaptive thinking is the default.
          output_config: { effort: CHAT_EFFORT },
          system: [
            {
              type: 'text',
              text: SYSTEM_PROMPT,
              cache_control: { type: 'ephemeral' },
            },
          ],
          tools: TOOLS,
          messages: working,
        })

        for await (const event of modelStream) {
          if (
            event.type === 'content_block_delta' &&
            event.delta.type === 'text_delta'
          ) {
            await send({ type: 'text_delta', text: event.delta.text })
          }
        }

        const message = await modelStream.finalMessage()

        // The full content array goes to the client verbatim — thinking blocks
        // and all. It is the client's history, so anything dropped here is
        // dropped from every subsequent request.
        await send({ type: 'assistant_message', content: message.content })
        working.push({ role: 'assistant', content: message.content })
        void persistMessage(ctx, 'assistant', message.content)

        if (message.stop_reason === 'refusal') {
          await send({
            type: 'error',
            message:
              'I can’t help with that request. Try describing the leads you want in different terms.',
          })
          break
        }

        if (message.stop_reason !== 'tool_use') break

        const toolUses = message.content.filter(
          (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
        )

        if (toolUses.length === 0) break

        const results: Anthropic.ToolResultBlockParam[] = []

        for (const toolUse of toolUses) {
          await send({
            type: 'tool_call',
            tool: toolUse.name,
            tool_use_id: toolUse.id,
            input: toolUse.input,
          })

          const result = await executeTool(toolUse.name, toolUse.input, ctx)

          await send({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            result,
          })

          results.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: JSON.stringify(result),
          })
        }

        // All results in ONE user turn. Splitting them across several messages
        // teaches the model to stop making parallel calls.
        working.push({ role: 'user', content: results })
        void persistMessage(ctx, 'user', results)
      }

      await send({ type: 'done' })
    } catch (error) {
      console.error('[chat] turn failed', error)
      // The user gets a calm sentence; the raw API error is a diagnostic and
      // belongs in the console, not rendered as a chat message.
      await send({
        type: 'error',
        message: 'Something went wrong — try again.',
        detail: error instanceof Error ? error.message : String(error),
      })
    } finally {
      await writer.close()
    }
  })()

  return new Response(stream.readable, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Vercel and nginx both buffer streamed responses without this.
      'X-Accel-Buffering': 'no',
    },
  })
}

/** Best-effort transcript write. Never awaited on the critical path. */
async function persistMessage(
  ctx: ToolContext,
  role: 'user' | 'assistant',
  content: unknown,
): Promise<void> {
  if (!ctx.supabase || !ctx.chatId) return
  try {
    await ctx.supabase
      .from('messages')
      .insert({ chat_id: ctx.chatId, role, content: content as never })
  } catch (error) {
    console.warn(
      '[chat] message not persisted; continuing.',
      error instanceof Error ? error.message : error,
    )
  }
}
