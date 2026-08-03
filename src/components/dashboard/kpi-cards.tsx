import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { ActivityIcon, BadgeCheckIcon, UsersIcon, WalletIcon } from 'lucide-react'

import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { DashboardStatsShape } from '@/lib/demo-data'

/** Fixed locale so the server render and the client render agree on separators. */
const NUMBER = new Intl.NumberFormat('en-GB')

function money(value: number): string {
  return `$${value.toFixed(2)}`
}

function Kpi({
  icon: Icon,
  label,
  value,
  hint,
  children,
  isPending,
}: {
  icon: LucideIcon
  label: string
  value: string
  hint?: string
  children?: ReactNode
  isPending: boolean
}) {
  return (
    <Card size="sm">
      <CardContent className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <Icon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate text-[11px] font-medium tracking-wide uppercase">
            {label}
          </span>
        </div>

        {isPending ? (
          <Skeleton className="h-6 w-20" />
        ) : (
          <p className="text-2xl leading-none font-semibold tabular-nums">{value}</p>
        )}

        {children}

        {isPending ? (
          <Skeleton className="h-2.5 w-28" />
        ) : hint ? (
          <p className="truncate text-[11px] text-muted-foreground tabular-nums">{hint}</p>
        ) : null}
      </CardContent>
    </Card>
  )
}

/** The four headline numbers. `stats` is undefined until the query resolves. */
export function KpiCards({
  stats,
  isPending,
}: {
  stats: DashboardStatsShape | undefined
  isPending: boolean
}) {
  const pct = stats ? Math.min(100, Math.max(0, stats.verified_pct)) : 0

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Kpi
        icon={UsersIcon}
        label="Total leads"
        isPending={isPending}
        value={stats ? NUMBER.format(stats.total_leads) : '—'}
        hint={stats ? `+${NUMBER.format(stats.leads_7d)} in the last 7 days` : undefined}
      />

      <Kpi
        icon={BadgeCheckIcon}
        label="Verified"
        isPending={isPending}
        value={stats ? `${stats.verified_pct.toFixed(1)}%` : '—'}
        hint={stats ? `${NUMBER.format(stats.verified_leads)} verified contacts` : undefined}
      >
        <div
          aria-hidden
          className="h-[3px] w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-emerald-500 transition-[width] duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
      </Kpi>

      <Kpi
        icon={ActivityIcon}
        label="Active runs"
        isPending={isPending}
        value={stats ? NUMBER.format(stats.active_runs) : '—'}
        hint={
          stats
            ? stats.active_runs === 0
              ? 'Nothing running right now'
              : 'Scraping or verifying now'
            : undefined
        }
      />

      <Kpi
        icon={WalletIcon}
        label="Apify spend (MTD)"
        isPending={isPending}
        value={stats ? money(stats.mtd_spend) : '—'}
        hint={stats ? 'Actual + estimated, this month' : undefined}
      />
    </div>
  )
}
