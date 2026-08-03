'use client'

import { useQuery } from '@tanstack/react-query'

import { KpiCards } from '@/components/dashboard/kpi-cards'
import { RecentActivity } from '@/components/dashboard/recent-activity'
import { StartSearch } from '@/components/dashboard/start-search'
import {
  fetchDashboardStats,
  fetchRecentActivity,
} from '@/components/dashboard/dashboard-data'
import { SampleDataChip } from '@/components/grid/cells'

/**
 * The scrollable body of the dashboard.
 *
 * Both queries resolve on the client, so the server render and the first client
 * render are identical skeletons — no `Date.now()` and no demo generation runs
 * during render, which keeps hydration clean.
 */
export function DashboardContent() {
  const stats = useQuery({
    queryKey: ['dashboard', 'stats'],
    queryFn: fetchDashboardStats,
  })

  const activity = useQuery({
    queryKey: ['dashboard', 'activity'],
    queryFn: fetchRecentActivity,
  })

  const isDemo = stats.data?.isDemo || activity.data?.isDemo

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
      {isDemo ? (
        <div className="flex items-center">
          <SampleDataChip />
        </div>
      ) : null}

      <KpiCards stats={stats.data?.stats} isPending={stats.isPending} />

      <div className="grid gap-3 lg:grid-cols-[1.4fr_1fr]">
        <RecentActivity items={activity.data?.items} isPending={activity.isPending} />
        <StartSearch />
      </div>
    </div>
  )
}
