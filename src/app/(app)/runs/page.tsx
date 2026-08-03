import type { Metadata } from 'next'
import { ActivityIcon } from 'lucide-react'

import { EmptyState } from '@/components/shell/empty-state'
import { PageHeader } from '@/components/shell/page-header'

export const metadata: Metadata = {
  title: 'Runs · Lead Gen Co-Pilot',
}

export default function RunsPage() {
  return (
    <>
      <PageHeader
        title="Runs"
        description="Scrape and verification runs, with items, cost and status."
      />
      <EmptyState
        icon={ActivityIcon}
        title="No runs yet"
        description="Coming in a later phase."
      />
    </>
  )
}
