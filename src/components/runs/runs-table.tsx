'use client'

/**
 * The Runs table.
 *
 * Reads through the browser Supabase client under the signed-in user's RLS —
 * signed out, that returns zero rows and the empty state shows, which is the
 * correct outcome rather than an error.
 *
 * Polling is conditional by design: a 10s refetch runs only while at least one
 * run is still moving. Once everything is terminal the table goes quiet instead
 * of hammering the database forever.
 */

import Link from 'next/link'
import { useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ActivityIcon, Loader2Icon, RefreshCwIcon, SquareIcon } from 'lucide-react'
import { toast } from 'sonner'

import { EmptyState } from '@/components/shell/empty-state'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import type { Run, RunStatus } from '@/types/domain'

/** Statuses that still need a webhook or a poll to land. */
const NON_TERMINAL: RunStatus[] = ['starting', 'running', 'succeeded', 'ingesting']

/** Statuses where stopping the run still means something. */
const ABORTABLE: RunStatus[] = ['starting', 'running', 'succeeded']

/** Statuses a manual sync can still move forward. */
const SYNCABLE: RunStatus[] = [...NON_TERMINAL, 'ingest_failed']

const STATUS_STYLES: Record<string, string> = {
  starting: 'bg-muted text-muted-foreground ring-border',
  running: 'bg-blue-500/10 text-blue-600 ring-blue-500/20 dark:text-blue-400',
  succeeded: 'bg-teal-500/10 text-teal-600 ring-teal-500/20 dark:text-teal-400',
  ingesting: 'bg-amber-500/10 text-amber-600 ring-amber-500/20 dark:text-amber-400',
  ingested: 'bg-emerald-500/10 text-emerald-600 ring-emerald-500/20 dark:text-emerald-400',
  failed: 'bg-red-500/10 text-red-600 ring-red-500/20 dark:text-red-400',
  ingest_failed: 'bg-red-500/10 text-red-600 ring-red-500/20 dark:text-red-400',
  timed_out: 'bg-orange-500/10 text-orange-600 ring-orange-500/20 dark:text-orange-400',
  aborted: 'bg-zinc-500/10 text-zinc-600 ring-zinc-500/20 dark:text-zinc-400',
}

const STATUS_LABELS: Record<string, string> = {
  starting: 'Starting',
  running: 'Running',
  succeeded: 'Succeeded',
  ingesting: 'Ingesting',
  ingested: 'Ingested',
  failed: 'Failed',
  ingest_failed: 'Ingest failed',
  timed_out: 'Timed out',
  aborted: 'Aborted',
}

const SOURCE_LABELS: Record<string, string> = {
  leads_finder: 'Leads Finder',
  linkedin_search: 'LinkedIn search',
  linkedin_employees: 'LinkedIn employees',
  google_places: 'Google Maps',
  instagram: 'Instagram',
  verify_email: 'Email verify',
  verify_linkedin: 'LinkedIn verify',
  verify_website: 'Website check',
}

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

const DIVISIONS: { amount: number; unit: Intl.RelativeTimeFormatUnit }[] = [
  { amount: 60, unit: 'second' },
  { amount: 60, unit: 'minute' },
  { amount: 24, unit: 'hour' },
  { amount: 7, unit: 'day' },
  { amount: 4.34524, unit: 'week' },
  { amount: 12, unit: 'month' },
  { amount: Number.POSITIVE_INFINITY, unit: 'year' },
]

function relativeTime(iso: string | null): string {
  if (!iso) return '—'
  let duration = (new Date(iso).getTime() - Date.now()) / 1000

  for (const division of DIVISIONS) {
    if (Math.abs(duration) < division.amount) {
      return RELATIVE.format(Math.round(duration), division.unit)
    }
    duration /= division.amount
  }
  return '—'
}

function StatusChip({ status }: { status: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset',
        STATUS_STYLES[status] ?? 'bg-muted text-muted-foreground ring-border',
      )}
    >
      {status === 'ingesting' ? (
        <Loader2Icon className="size-2.5 animate-spin" aria-hidden />
      ) : null}
      {status === 'running' ? (
        <span
          aria-hidden
          className="size-1.5 animate-pulse rounded-full bg-current"
        />
      ) : null}
      {STATUS_LABELS[status] ?? status}
    </span>
  )
}

export function RunsTable() {
  const queryClient = useQueryClient()
  const supabase = createClient()

  const runsQuery = useQuery({
    queryKey: ['runs'],
    queryFn: async (): Promise<Run[]> => {
      const { data, error } = await supabase
        .from('runs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100)

      if (error) throw new Error(error.message)
      return data ?? []
    },
    // Only poll while something is actually in flight.
    refetchInterval: (query) => {
      const runs = query.state.data as Run[] | undefined
      const active = runs?.some((run) => NON_TERMINAL.includes(run.status as RunStatus))
      return active ? 10_000 : false
    },
  })

  // Auto-sync: while runs are in flight, reconcile each with Apify on an
  // interval instead of waiting for a webhook (which never arrives in local
  // dev) or a manual click. Silent — no toasts — and skips a tick rather than
  // stacking requests if the previous sweep is still going. `ingest_failed` is
  // deliberately excluded: retrying a permanently broken run every 8s would
  // loop forever, so recovery stays behind the explicit Sync button.
  const autoSyncBusy = useRef(false)
  const activeKey = (runsQuery.data ?? [])
    .filter((run) => NON_TERMINAL.includes(run.status as RunStatus))
    .map((run) => run.id)
    .join(',')

  useEffect(() => {
    if (!activeKey) return
    const ids = activeKey.split(',')

    const sweep = async () => {
      if (autoSyncBusy.current) return
      autoSyncBusy.current = true
      try {
        for (const id of ids) {
          await fetch(`/api/runs/${id}/sync`, { method: 'POST' }).catch(() => {
            /* transient network failure — next sweep retries */
          })
        }
        void queryClient.invalidateQueries({ queryKey: ['runs'] })
      } finally {
        autoSyncBusy.current = false
      }
    }

    void sweep()
    const interval = setInterval(() => void sweep(), 8_000)
    return () => clearInterval(interval)
  }, [activeKey, queryClient])

  const act = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: 'sync' | 'abort' }) => {
      const response = await fetch(`/api/runs/${id}/${action}`, { method: 'POST' })
      const payload = await response.json().catch(() => null)

      if (!response.ok) {
        throw new Error(
          payload?.detail ?? payload?.error ?? `${action} failed (${response.status})`,
        )
      }
      return payload
    },
    onSuccess: (_payload, variables) => {
      toast.success(variables.action === 'sync' ? 'Run synced' : 'Run aborted')
      void queryClient.invalidateQueries({ queryKey: ['runs'] })
    },
    onError: (error: Error) => toast.error(error.message),
  })

  if (runsQuery.isPending) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
        <Loader2Icon className="mr-2 size-3.5 animate-spin" aria-hidden />
        Loading runs…
      </div>
    )
  }

  if (runsQuery.isError) {
    return (
      <EmptyState
        icon={ActivityIcon}
        title="Could not load runs"
        description={runsQuery.error.message}
      />
    )
  }

  const runs = runsQuery.data ?? []

  if (runs.length === 0) {
    return (
      <EmptyState
        icon={ActivityIcon}
        title="No runs yet"
        description="Approve a search plan in the co-pilot and it will appear here."
        action={
          <Button asChild size="sm">
            <Link href="/chat">Open Co-Pilot</Link>
          </Button>
        }
      />
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <Table className="text-[13px]">
        <TableHeader className="sticky top-0 bg-background">
          <TableRow>
            <TableHead>Source</TableHead>
            <TableHead>Mode</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Items</TableHead>
            <TableHead className="text-right">New / Merged</TableHead>
            <TableHead>Started</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => {
            const status = run.status as RunStatus
            const pending = act.isPending && act.variables?.id === run.id

            return (
              <TableRow key={run.id}>
                <TableCell className="font-medium">
                  {SOURCE_LABELS[run.source] ?? run.source}
                  {run.error ? (
                    <p
                      className="truncate text-[11px] font-normal text-muted-foreground"
                      title={run.error}
                    >
                      {run.error}
                    </p>
                  ) : null}
                </TableCell>

                <TableCell>
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset',
                      run.mode === 'test'
                        ? 'bg-muted text-muted-foreground ring-border'
                        : 'bg-primary/10 text-primary ring-primary/20',
                    )}
                  >
                    {run.mode === 'test' ? 'Test' : 'Full'}
                  </span>
                </TableCell>

                <TableCell>
                  <StatusChip status={run.status} />
                </TableCell>

                <TableCell className="text-right tabular-nums">
                  {run.item_count}
                </TableCell>

                <TableCell className="text-right tabular-nums">
                  <span className="text-emerald-600 dark:text-emerald-400">
                    {run.leads_new}
                  </span>
                  <span className="text-muted-foreground"> / {run.leads_merged}</span>
                </TableCell>

                <TableCell
                  className="text-muted-foreground"
                  title={run.started_at ?? run.created_at}
                >
                  {relativeTime(run.started_at ?? run.created_at)}
                </TableCell>

                <TableCell>
                  <div className="flex items-center justify-end gap-1">
                    {SYNCABLE.includes(status) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() => act.mutate({ id: run.id, action: 'sync' })}
                        title="Check this run for new results"
                      >
                        <RefreshCwIcon
                          className={cn('size-3.5', pending && 'animate-spin')}
                          aria-hidden
                        />
                        Sync now
                      </Button>
                    ) : null}

                    {ABORTABLE.includes(status) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() => act.mutate({ id: run.id, action: 'abort' })}
                        title="Stop this run"
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <SquareIcon className="size-3.5" aria-hidden />
                        Abort
                      </Button>
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
