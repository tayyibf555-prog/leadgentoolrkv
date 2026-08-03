import type { Metadata } from 'next'

import { ChatView } from '@/components/chat/chat-view'
import { PageHeader } from '@/components/shell/page-header'

export const metadata: Metadata = {
  title: 'Chat · Lead Gen Co-Pilot',
}

/**
 * The co-pilot, as a single conversation.
 *
 * There is deliberately no `/chat/[id]` routing yet: the transcript lives in
 * the client for now (see `ChatView`), so a chat id would address something
 * that cannot be reloaded. Threading lands with durable persistence.
 */
export default function ChatPage() {
  return (
    <>
      <PageHeader
        title="Chat"
        description="Describe the leads you want; approve the plan before anything is spent."
      />
      <ChatView />
    </>
  )
}
