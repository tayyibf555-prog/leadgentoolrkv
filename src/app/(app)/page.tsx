import type { Metadata } from 'next'
import { LayoutDashboardIcon } from 'lucide-react'

import { EmptyState } from '@/components/shell/empty-state'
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
      <EmptyState
        icon={LayoutDashboardIcon}
        title="Nothing to report yet"
        description="KPI cards and the activity feed arrive in a later phase, once runs start producing leads."
      />
    </>
  )
}
