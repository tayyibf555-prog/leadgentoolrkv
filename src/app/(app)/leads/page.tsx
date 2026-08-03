import type { Metadata } from 'next'
import { UsersIcon } from 'lucide-react'

import { EmptyState } from '@/components/shell/empty-state'
import { PageHeader } from '@/components/shell/page-header'

export const metadata: Metadata = {
  title: 'Leads · Lead Gen Co-Pilot',
}

export default function LeadsPage() {
  return (
    <>
      <PageHeader
        title="Leads"
        description="Every verified and unverified lead across all segments."
      />
      <EmptyState
        icon={UsersIcon}
        title="No leads yet"
        description="Coming in a later phase."
      />
    </>
  )
}
