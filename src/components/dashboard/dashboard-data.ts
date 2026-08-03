/**
 * Dashboard fetchers — live data only.
 *
 * Reads run through the browser Supabase client under RLS, so a signed-in
 * session is required for rows to appear. An empty project renders honest
 * zero-states rather than sample numbers.
 */

import { sourceLabel } from '@/components/grid/cells'
import type { DashboardStatsShape } from '@/lib/demo-data'
import { createClient } from '@/lib/supabase/client'

export type StatsResult = {
  stats: DashboardStatsShape
  isDemo: boolean
}

export type ActivityItem = {
  id: string
  title: string
  segment: string
  status: string
  leads: number | null
  cost: number | null
  /** Absolute timestamp so the row can render a live relative time. */
  createdAt: string
}

export type ActivityResult = {
  items: ActivityItem[]
  isDemo: boolean
}

/** The `dashboard_stats` view types every column nullable — coalesce to 0. */
function num(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export async function fetchDashboardStats(): Promise<StatsResult> {
  const supabase = createClient()
  const { data, error } = await supabase.from('dashboard_stats').select('*').maybeSingle()

  if (error) throw error

  return {
    stats: {
      total_leads: num(data?.total_leads),
      verified_leads: num(data?.verified_leads),
      verified_pct: num(data?.verified_pct),
      active_runs: num(data?.active_runs),
      mtd_spend: num(data?.mtd_spend),
      leads_7d: num(data?.leads_7d),
    },
    isDemo: false,
  }
}

const MODE_TITLE: Record<string, string> = {
  test: 'Test batch',
  full: 'Full run',
  verify: 'Verification',
}

const KIND_TITLE: Record<string, string> = {
  search: 'Search',
  enrich: 'Enrichment',
  verify: 'Verification',
}

function runTitle(kind: string, mode: string): string {
  return MODE_TITLE[mode] ?? KIND_TITLE[kind] ?? 'Run'
}

export async function fetchRecentActivity(): Promise<ActivityResult> {
  const supabase = createClient()
  const { data, error } = await supabase
    .from('runs')
    .select('id,kind,mode,source,status,leads_new,cost_actual,cost_estimated,created_at')
    .order('created_at', { ascending: false })
    .limit(5)

  if (error) throw error

  return {
    items: (data ?? []).map((row) => ({
      id: row.id,
      title: runTitle(row.kind, row.mode),
      segment: sourceLabel(row.source),
      status: row.status,
      leads: typeof row.leads_new === 'number' ? row.leads_new : null,
      cost: row.cost_actual ?? row.cost_estimated ?? null,
      createdAt: row.created_at,
    })),
    isDemo: false,
  }
}
