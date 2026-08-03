import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { ChatView } from '@/components/chat/chat-view'
import { PageHeader } from '@/components/shell/page-header'
import { createChat } from '@/lib/chat/persistence'

export const metadata: Metadata = {
  title: 'Chat · Lead Gen Co-Pilot',
}

/**
 * `/chat` is an entry point, not a destination.
 *
 * It mints a conversation and forwards to its permalink, so a reload has
 * something to reload *into*. If the row cannot be created — no session, or RLS
 * refusing the insert — the chat still opens, just unsaved: losing the ability
 * to talk would be worse than losing the transcript.
 */
export default async function ChatEntryPage({
  searchParams,
}: {
  // Next 16: searchParams is async.
  searchParams: Promise<{ q?: string | string[] }>
}) {
  const { q } = await searchParams
  const draft = Array.isArray(q) ? (q[0] ?? '') : (q ?? '')

  const chatId = await createChat()
  if (chatId) {
    // Carried through so an example prompt survives the hop to the permalink.
    const suffix = draft ? `?q=${encodeURIComponent(draft)}` : ''
    redirect(`/chat/${chatId}${suffix}`)
  }

  return (
    <>
      <PageHeader title="Chat" />
      <ChatView
        chatId={null}
        initialHistory={[]}
        segmentStatuses={{}}
        initialDraft={draft}
      />
    </>
  )
}
