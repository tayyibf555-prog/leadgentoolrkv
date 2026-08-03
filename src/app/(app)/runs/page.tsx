import type { Metadata } from 'next'

import { RunsTable } from '@/components/runs/runs-table'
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
      <RunsTable />
    </>
  )
}
