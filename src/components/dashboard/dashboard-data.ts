/**
 * Dashboard fetchers.
 *
 * Both queries hit Supabase first and fall back to `src/lib/demo-data.ts` when
 * the request errors or comes back empty — which is what happens today, because
 * browser reads run as the anon role under RLS. Every fallback sets `isDemo` so
 * the UI can label itself with the amber "Sample data" chip; the moment real
 * keys and rows exist the same code path lights up with live numbers.
 *
 * Nothing here runs at module scope: `Date.now()` and `getDemoStats()` are only
 * called inside the fetchers, so the server render and the first client render
 * both see the React Query pending state and hydration stays in step.
 */

import { sourceLabel } from '@/components/grid/cells'
import { DEMO_ACTIVITY, getDemoStats, type DashboardStatsShape } from '@/lib/demo-data'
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
  try {
    const supabase = createClient()
    const { data, error } = await supabase.from('dashboard_stats').select('*').maybeSingle()

    // A view row of all zeroes means the project is wired but empty, which is
    // indistinguishable from "not connected yet" for demo purposes — both show
    // the labelled sample set rather than a wall of zeroes.
    if (!error && data && num(data.total_leads) > 0) {
      return {
        stats: {
          total_leads: num(data.total_leads),
          verified_leads: num(data.verified_leads),
          verified_pct: num(data.verified_pct),
          active_runs: num(data.active_runs),
          mtd_spend: num(data.mtd_spend),
          leads_7d: num(data.leads_7d),
        },
        isDemo: false,
      }
    }
  } catch {
    // Missing env vars throw inside createClient() — fall through to the demo.
  }

  return { stats: getDemoStats(), isDemo: true }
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
  try {
    const supabase = createClient()
    const { data, error } = await supabase
      .from('runs')
      .select('id,kind,mode,source,status,leads_new,cost_actual,cost_estimated,created_at')
      .order('created_at', { ascending: false })
      .limit(5)

    if (!error && data && data.length > 0) {
      return {
        items: data.map((row) => ({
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
  } catch {
    // Same fallback as the stats query.
  }

  const now = Date.now()

  return {
    items: DEMO_ACTIVITY.map((entry) => ({
      id: entry.id,
      title: entry.title,
      segment: entry.segment,
      status: entry.status,
      leads: entry.leads,
      cost: entry.cost,
      createdAt: new Date(now - entry.minutesAgo * 60000).toISOString(),
    })),
    isDemo: true,
  }
}
