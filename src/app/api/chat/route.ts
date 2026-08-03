/**
 * POST /api/chat — the co-pilot's streaming agent loop.
 *
 * The **client owns the conversation**. It sends the full prior content-block
 * history with every request and appends the `assistant_message` event we emit
 * at the end of each turn. Persistence is attempted alongside, but the client's
 * array is the source of truth for replay.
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
import {
  sanitizeHistory,
  withConversationBreakpoint,
} from '@/lib/anthropic/history'
import { TOOLS, executeTool, type ToolContext } from '@/lib/anthropic/tools'
import { titleFromMessage, writeClient } from '@/lib/chat/persistence'
import { createClient } from '@/lib/supabase/server'

export const maxDuration = 300

/** Runaway guard. A well-behaved plan-and-approve turn uses one or two. */
const MAX_ITERATIONS = 8

type ChatRequestBody = {
  messages?: Anthropic.MessageParam[]
  chatId?: string | null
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

  // Transcript writes go through the same client-selection rule as everything
  // else: the session under RLS, the service role only when the login wall is
  // off and there is no session to write as.
  const persistDb = await writeClient()

  // Persist only the newest turn. A replayed history arrives in full on every
  // request, so persisting all of it would duplicate the entire conversation
  // on each turn.
  const latest = history[history.length - 1]
  if (ctx.chatId && persistDb && latest?.role === 'user') {
    void persistTurn(persistDb, ctx.chatId, 'user', latest.content)
    const text = Array.isArray(latest.content)
      ? (latest.content as { type?: string; text?: string }[])
          .filter((block) => block.type === 'text')
          .map((block) => block.text ?? '')
          .join(' ')
      : String(latest.content ?? '')
    if (text.trim()) void nameChatOnce(persistDb, ctx.chatId, text)
  }

  const encoder = new TextEncoder()
  const stream = new TransformStream()
  const writer = stream.writable.getWriter()

  // The socket can vanish at any moment. Every write is best-effort, and the
  // first failure latches the stream closed so nothing downstream rejects.
  let streamClosed = false
  const send = async (event: Record<string, unknown>) => {
    if (streamClosed) return
    try {
      await writer.write(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
    } catch {
      streamClosed = true
    }
  }

  void (async () => {
    const working = sanitizeHistory(history)

    try {
      const anthropic = getAnthropic()
      let iteration = 0

      for (; iteration < MAX_ITERATIONS; iteration += 1) {
        if (request.signal.aborted || streamClosed) break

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
          messages: withConversationBreakpoint(working),
        })

        for await (const event of modelStream) {
          if (request.signal.aborted) break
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
        if (ctx.chatId && persistDb) {
          void persistTurn(persistDb, ctx.chatId, 'assistant', message.content)
        }

        if (message.stop_reason === 'refusal') {
          console.warn(
            '[chat] refusal',
            (message as { stop_details?: { category?: string } }).stop_details
              ?.category ?? 'uncategorized',
          )
          await send({
            type: 'error',
            message:
              'I can’t help with that request. Try describing the leads you want in different terms.',
          })
          break
        }

        // Silent mid-sentence stops read as a bug. Name them.
        if (
          message.stop_reason === 'max_tokens' ||
          message.stop_reason === 'model_context_window_exceeded'
        ) {
          await send({
            type: 'truncated',
            reason: message.stop_reason,
            message: 'Response was cut short — ask me to continue.',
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

          await send({ type: 'tool_result', tool_use_id: toolUse.id, result })

          results.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: JSON.stringify(result),
          })
        }

        // All results in ONE user turn. Splitting them across several messages
        // teaches the model to stop making parallel calls.
        working.push({ role: 'user', content: results })
        if (ctx.chatId && persistDb) {
          void persistTurn(persistDb, ctx.chatId, 'user', results)
        }
      }

      // Falling out of the loop still mid-tool-round means the answer is
      // unfinished; saying nothing looks identical to a completed turn.
      if (iteration >= MAX_ITERATIONS) {
        await send({
          type: 'truncated',
          reason: 'max_iterations',
          message: 'That took more steps than expected — ask me to continue.',
        })
      }

      await send({ type: 'done' })
    } catch (error) {
      console.error('[chat] turn failed', error)
      await send({
        type: 'error',
        message: 'Something went wrong — try again.',
        detail: error instanceof Error ? error.message : String(error),
      })
    } finally {
      streamClosed = true
      try {
        await writer.close()
      } catch {
        // Already torn down by the client disconnecting — nothing to do.
      }
    }
  })().catch((error) => {
    console.error('[chat] stream task failed', error)
  })

  return new Response(stream.readable, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      // No `Connection` header: it is forbidden under HTTP/2 and rejected.
      'X-Accel-Buffering': 'no',
    },
  })
}

/**
 * Best-effort transcript write.
 *
 * supabase-js reports failures on the returned `error` field rather than by
 * throwing, so a bare try/catch here would silently record nothing.
 */
async function persistTurn(
  db: NonNullable<Awaited<ReturnType<typeof writeClient>>>,
  chatId: string,
  role: 'user' | 'assistant',
  content: unknown,
): Promise<void> {
  try {
    const { error } = await db
      .from('messages')
      .insert({ chat_id: chatId, role, content: content as never })
    if (error) {
      console.warn('[chat] message not persisted; continuing.', error.message)
    }
  } catch (error) {
    console.warn(
      '[chat] message not persisted; continuing.',
      error instanceof Error ? error.message : error,
    )
  }
}

/**
 * Names the conversation after the first thing the user said.
 *
 * Conditional on the placeholder title so a later message never renames a
 * thread the user has already learned to recognise.
 */
async function nameChatOnce(
  db: NonNullable<Awaited<ReturnType<typeof writeClient>>>,
  chatId: string,
  firstMessage: string,
): Promise<void> {
  try {
    await db
      .from('chats')
      .update({ title: titleFromMessage(firstMessage) })
      .eq('id', chatId)
      .eq('title', 'New chat')
  } catch (error) {
    console.warn(
      '[chat] chat title not set; continuing.',
      error instanceof Error ? error.message : error,
    )
  }
}
