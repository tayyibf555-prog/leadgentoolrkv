import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { ChatView } from '@/components/chat/chat-view'
import { PageHeader } from '@/components/shell/page-header'
import {
  loadChat,
  loadSegmentStatuses,
  segmentIdsFromMessages,
} from '@/lib/chat/persistence'

export const metadata: Metadata = {
  title: 'Chat · Lead Gen Co-Pilot',
}

/**
 * A conversation at its permalink.
 *
 * The stored transcript is the exact content-block array the API replays, so
 * hydration is a handover rather than a translation: the client seeds its
 * history from these rows and carries on owning it. Plan cards were always
 * projections of `tool_use` + `tool_result` blocks, so they re-render from the
 * persisted blocks with no separate storage.
 */
export default async function ChatThreadPage({
  params,
  searchParams,
}: {
  // Next 16: dynamic route params and searchParams are async.
  params: Promise<{ id: string }>
  searchParams: Promise<{ q?: string | string[] }>
}) {
  const { id } = await params
  const { q } = await searchParams
  const draft = Array.isArray(q) ? (q[0] ?? '') : (q ?? '')

  const chat = await loadChat(id)
  if (!chat) notFound()

  // Approve state has to come from the segments themselves — a transcript
  // alone cannot say whether the plan it contains was already approved.
  const segmentStatuses = await loadSegmentStatuses(
    segmentIdsFromMessages(chat.messages),
  )

  return (
    <>
      <PageHeader title="Chat" />
      <ChatView
        chatId={id}
        initialHistory={chat.messages}
        segmentStatuses={segmentStatuses}
        initialDraft={draft}
      />
    </>
  )
}
