import Link from 'next/link'

import { RunStatusChip, relativeTime } from '@/components/grid/cells'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { ActivityItem } from '@/components/dashboard/dashboard-data'

/** "38 leads · $0.11" — either half is dropped when the run has not reported it. */
function detailLine(item: ActivityItem): string {
  const parts: string[] = []
  if (typeof item.leads === 'number') parts.push(`${item.leads} leads`)
  if (typeof item.cost === 'number') parts.push(`$${item.cost.toFixed(2)}`)
  return parts.length > 0 ? parts.join(' · ') : 'No results yet'
}

export function RecentActivity({
  items,
  isPending,
}: {
  items: ActivityItem[] | undefined
  isPending: boolean
}) {
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader className="flex items-center justify-between gap-2">
        <CardTitle className="text-[13px]">Recent activity</CardTitle>
        <Button asChild variant="ghost" size="xs" className="text-muted-foreground">
          <Link href="/runs">View all runs</Link>
        </Button>
      </CardHeader>

      <CardContent className="px-0">
        {isPending || !items ? (
          <ul className="divide-y">
            {[0, 1, 2, 3, 4].map((row) => (
              <li key={row} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className="h-3 w-40" />
                  <Skeleton className="h-2.5 w-24" />
                </div>
                <Skeleton className="h-3 w-10 shrink-0" />
              </li>
            ))}
          </ul>
        ) : items.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            No runs yet. Start one from the co-pilot.
          </p>
        ) : (
          <ul className="divide-y">
            {items.map((item) => (
              <li key={item.id} className="flex items-start gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[13px] font-medium">
                      {item.title}
                      <span className="text-muted-foreground"> · {item.segment}</span>
                    </span>
                    <RunStatusChip status={item.status} />
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
                    {detailLine(item)}
                  </p>
                </div>
                <span className="shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums">
                  {relativeTime(item.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
