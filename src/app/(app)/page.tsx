import type { Metadata } from 'next'

import { DashboardContent } from '@/components/dashboard/dashboard-content'
import { PageHeader } from '@/components/shell/page-header'

export const metadata: Metadata = {
  title: 'Dashboard · Lead Gen Co-Pilot',
}

export default function DashboardPage() {
  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Lead totals, verification rate, active runs and spend."
      />
      <DashboardContent />
    </>
  )
}
