/**
 * In-memory approval ledger for the demo environment.
 *
 * The approval gate is meant to live in Postgres (`segments.status`), and it
 * still does whenever the database is reachable. But this build runs with an
 * empty `SUPABASE_SERVICE_ROLE_KEY` and no auth users, so RLS rejects the anon
 * client and a proposed plan may never get a row. Rather than let the whole
 * flow collapse, a plan that could not be persisted gets a `demo-` id and its
 * approval is recorded here.
 *
 * Two properties this deliberately keeps:
 * - It still fails closed. `start_run` reads this ledger; it does not assume
 *   approval just because the database was unavailable.
 * - It is process-local and non-durable, so it cannot be mistaken for the real
 *   gate. On a server restart every demo approval is gone.
 */

import 'server-only'

import type { RunMode } from '@/types/domain'

type DemoApproval = {
  stage: RunMode
  approvedAt: string
}

const approvals = new Map<string, DemoApproval>()

/** True for ids this module minted — i.e. plans with no database row. */
export function isDemoSegmentId(segmentId: string): boolean {
  return segmentId.startsWith('demo-')
}

export function newDemoSegmentId(): string {
  return `demo-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Records an approval for a `demo-` id only.
 *
 * A real segment's approval lives in `segments.status` and nowhere else. If a
 * real id were recorded here too, a later database failure could be papered
 * over by this process-local memory — turning a hard "cannot verify" into a
 * false "approved", which is exactly the direction a spend gate must never
 * fail. Non-demo ids are ignored rather than rejected: the caller has already
 * done the durable write that matters.
 */
export function recordDemoApproval(segmentId: string, stage: RunMode): void {
  if (!isDemoSegmentId(segmentId)) return
  approvals.set(segmentId, { stage, approvedAt: new Date().toISOString() })
}

export function getDemoApproval(segmentId: string): DemoApproval | null {
  return approvals.get(segmentId) ?? null
}
