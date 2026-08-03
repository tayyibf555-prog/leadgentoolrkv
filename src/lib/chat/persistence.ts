/**
 * Durable chat transcripts.
 *
 * The client still owns the conversation it replays to the API — that protocol
 * is unchanged. What lives here is the record that lets a reload rebuild that
 * client-side array from scratch, so a refresh mid-conversation is no longer a
 * data-loss event.
 *
 * Everything is best-effort in the same sense as before: a failure to persist
 * degrades to an unsaved conversation, never to a broken one.
 */

import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import { isAuthBypassed } from '@/lib/auth/bypass'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import type { Database } from '@/types/db'

export type PersistedMessage = {
  role: 'user' | 'assistant'
  content: unknown
}

const TITLE_MAX = 60

/**
 * The client that may write.
 *
 * Writes normally run under RLS as the signed-in user. With the login wall off
 * there is no session at all, so the service-role client is the only way a row
 * can be written — and it is reached only under that flag.
 */
export async function writeClient(): Promise<SupabaseClient<Database> | null> {
  if (isAuthBypassed()) {
    try {
      return createAdminClient()
    } catch {
      // No service-role key configured — fall through to the session client.
    }
  }
  try {
    return await createClient()
  } catch {
    return null
  }
}

/** Derives a readable chat title from the first thing the user said. */
export function titleFromMessage(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) return 'New chat'
  return cleaned.length > TITLE_MAX
    ? `${cleaned.slice(0, TITLE_MAX - 1).trimEnd()}…`
    : cleaned
}

/** Returns the new chat id, or null when persistence is unavailable. */
export async function createChat(): Promise<string | null> {
  const db = await writeClient()
  if (!db) return null

  try {
    const { data, error } = await db
      .from('chats')
      .insert({ title: 'New chat' })
      .select('id')
      .single()

    if (error) throw error
    return data?.id ?? null
  } catch (error) {
    console.warn(
      '[chat] could not create a chat row; continuing without persistence.',
      error instanceof Error ? error.message : error,
    )
    return null
  }
}

/**
 * The stored transcript, in the exact content-block shape the API replays.
 *
 * Returns null when the chat does not exist so the caller can 404 rather than
 * render an empty conversation under a bogus id.
 */
export async function loadChat(chatId: string): Promise<{
  title: string
  messages: PersistedMessage[]
} | null> {
  const db = await writeClient()
  if (!db) return null

  try {
    const { data: chat, error: chatError } = await db
      .from('chats')
      .select('id, title')
      .eq('id', chatId)
      .maybeSingle()

    if (chatError) throw chatError
    if (!chat) return null

    const { data: rows, error: messagesError } = await db
      .from('messages')
      .select('role, content, created_at')
      .eq('chat_id', chatId)
      .order('created_at', { ascending: true })

    if (messagesError) throw messagesError

    return {
      title: chat.title ?? 'New chat',
      messages: (rows ?? []).map((row) => ({
        role: row.role as 'user' | 'assistant',
        content: row.content,
      })),
    }
  } catch (error) {
    console.warn(
      '[chat] could not load transcript.',
      error instanceof Error ? error.message : error,
    )
    return null
  }
}

/**
 * Segment status for every plan card in a transcript.
 *
 * Without this, a reloaded plan card renders its Approve button live again for
 * a plan that was already approved — inviting a second approval on work that is
 * already under way.
 */
export async function loadSegmentStatuses(
  segmentIds: string[],
): Promise<Record<string, string>> {
  const ids = segmentIds.filter((id) => id && !id.startsWith('demo-'))
  if (ids.length === 0) return {}

  const db = await writeClient()
  if (!db) return {}

  try {
    const { data, error } = await db
      .from('segments')
      .select('id, status')
      .in('id', ids)

    if (error) throw error
    return Object.fromEntries(
      (data ?? []).map((row) => [row.id as string, row.status as string]),
    )
  } catch (error) {
    console.warn(
      '[chat] could not load segment statuses.',
      error instanceof Error ? error.message : error,
    )
    return {}
  }
}

/**
 * Pulls the segment ids out of persisted `tool_result` blocks.
 *
 * The transcript is stored as raw content blocks, so the ids are inside a
 * JSON string in a tool result — there is no column to read them from.
 */
export function segmentIdsFromMessages(messages: PersistedMessage[]): string[] {
  const ids = new Set<string>()

  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content as { type?: string; content?: unknown }[]) {
      if (block?.type !== 'tool_result' || typeof block.content !== 'string') continue
      try {
        const parsed = JSON.parse(block.content) as { segment_id?: unknown }
        if (typeof parsed.segment_id === 'string') ids.add(parsed.segment_id)
      } catch {
        // Not JSON, or not a plan result — nothing to collect.
      }
    }
  }

  return [...ids]
}
