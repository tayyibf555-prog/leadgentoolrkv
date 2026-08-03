import type { Metadata } from 'next'
import { MessageSquareIcon } from 'lucide-react'

import { EmptyState } from '@/components/shell/empty-state'
import { PageHeader } from '@/components/shell/page-header'

export const metadata: Metadata = {
  title: 'Chat · Lead Gen Co-Pilot',
}

export default function ChatPage() {
  return (
    <>
      <PageHeader
        title="Chat"
        description="Describe the leads you want; approve the plan before anything is spent."
      />
      <EmptyState
        icon={MessageSquareIcon}
        title="The co-pilot is not wired up yet"
        description="Coming in a later phase."
      />
    </>
  )
}
