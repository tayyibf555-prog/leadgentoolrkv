/**
 * Polling fallback for a run's state — and the primary path in local dev, where
 * Apify cannot reach a localhost webhook.
 *
 * Session-authenticated: src/proxy.ts already 401s unauthenticated /api/*
 * traffic, and `getUser()` below is the check that actually guards the data.
 *
 * Reconciles in both directions:
 *   - Apify says still running  -> refresh status/timestamps
 *   - Apify says terminal       -> claim the run and ingest inline (awaited,
 *     not `after()`, so the response reflects the finished state the caller
 *     is polling for)
 *   - our row is stuck mid-ingest -> resume it, which is the manual recovery
 *     path when a continuation request was lost
 */

import { NextResponse, type NextRequest } from 'next/server'

import { apifyStatusToRunStatus, getRun, isTerminalApifyStatus } from '@/lib/apify'
import { errorMessage, getAdminClient, serviceRoleMissingResponse } from '@/lib/api'
import { isAuthBypassed } from '@/lib/auth/bypass'
import { ingestRun, resumeClaimFilter } from '@/lib/ingest'
import { createClient } from '@/lib/supabase/server'

export const maxDuration = 300

/** Nothing left to reconcile. */
const TERMINAL_STATUSES = ['ingested', 'failed', 'timed_out', 'aborted']

/** Claimable by this route when Apify reports a terminal run. */
const CLAIMABLE_STATUSES = ['starting', 'running', 'succeeded']

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  // Mirrors the app shell: DISABLE_AUTH lifts the wall in dev only.
  if (!user && !isAuthBypassed()) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 })
  }

  const { data: run, error } = await supabase
    .from('runs')
    .select('*')
    .eq('id', id)
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: 'lookup_failed', detail: error.message }, { status: 500 })
  }
  if (!run) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }

  if (TERMINAL_STATUSES.includes(run.status)) {
    return NextResponse.json({ run, changed: false, reason: 'already_terminal' })
  }

  // --- resume a stalled ingestion ------------------------------------------
  if (run.status === 'ingesting' || run.status === 'ingest_failed') {
    const admin = getAdminClient()
    if (!admin) return serviceRoleMissingResponse()

    // ONE update does the whole takeover. `resumeClaimFilter` is what makes it
    // exclusive — without it, a healthy in-flight ingestion is "claimed" by
    // every caller and the dataset gets ingested twice.
    const { data: claimed, error: claimError } = await admin
      .from('runs')
      .update({ status: 'ingesting' })
      .eq('id', run.id)
      .in('status', ['ingesting', 'ingest_failed'])
      .or(resumeClaimFilter())
      .select('id')

    if (claimError) {
      return NextResponse.json(
        { error: 'claim_failed', detail: claimError.message },
        { status: 500 },
      )
    }

    if (!claimed?.length) {
      return NextResponse.json({
        run,
        changed: false,
        reason: run.status === 'ingesting' ? 'ingest_in_progress' : 'claimed_elsewhere',
      })
    }

    const result = await ingestRun(admin, run.id)
    return NextResponse.json({ run: await reload(supabase, id), changed: true, ingest: result })
  }

  // --- reconcile against Apify ---------------------------------------------
  if (!run.apify_run_id) {
    return NextResponse.json({ run, changed: false, reason: 'no_apify_run_id' })
  }

  let apifyRun
  try {
    apifyRun = await getRun(run.apify_run_id)
  } catch (apifyError) {
    return NextResponse.json(
      { error: 'apify_unreachable', detail: errorMessage(apifyError) },
      { status: 502 },
    )
  }

  if (!isTerminalApifyStatus(apifyRun.status)) {
    await supabase
      .from('runs')
      .update({
        status: apifyStatusToRunStatus(apifyRun.status),
        started_at: apifyRun.startedAt,
        apify_dataset_id: apifyRun.defaultDatasetId,
      })
      .eq('id', run.id)

    return NextResponse.json({
      run: await reload(supabase, id),
      changed: true,
      apifyStatus: apifyRun.status,
    })
  }

  // Terminal on Apify: same atomic claim the webhook uses, so whichever of the
  // two arrives first wins and the other becomes a no-op.
  const admin = getAdminClient()
  if (!admin) return serviceRoleMissingResponse()

  const { data: claimed, error: claimError } = await admin
    .from('runs')
    .update({
      status: 'ingesting',
      apify_dataset_id: apifyRun.defaultDatasetId,
      finished_at: apifyRun.finishedAt,
      started_at: apifyRun.startedAt,
    })
    .eq('id', run.id)
    .in('status', CLAIMABLE_STATUSES)
    .select('id')

  if (claimError) {
    return NextResponse.json(
      { error: 'claim_failed', detail: claimError.message },
      { status: 500 },
    )
  }

  if (!claimed?.length) {
    // The webhook beat us to it.
    return NextResponse.json({ run: await reload(supabase, id), changed: false, reason: 'claimed_elsewhere' })
  }

  const result = await ingestRun(admin, run.id)

  return NextResponse.json({
    run: await reload(supabase, id),
    changed: true,
    apifyStatus: apifyRun.status,
    ingest: result,
  })
}

async function reload(
  supabase: Awaited<ReturnType<typeof createClient>>,
  id: string,
) {
  const { data } = await supabase.from('runs').select('*').eq('id', id).maybeSingle()
  return data
}
