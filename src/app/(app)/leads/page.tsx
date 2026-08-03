import type { Metadata } from 'next'

import { LeadsGrid } from '@/components/grid/leads-grid'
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
      <LeadsGrid />
    </>
  )
}
