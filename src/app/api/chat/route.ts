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
    const working: Anthropic.MessageParam[] = [...history]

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
      await send({
        type: 'error',
        message:
          error instanceof Error ? error.message : 'The co-pilot hit an error.',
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
