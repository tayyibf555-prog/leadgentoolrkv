/**
 * Apify run-terminal webhook.
 *
 * Reached without a session (src/proxy.ts exempts /api/webhooks), so it
 * authenticates itself with the shared secret in `?token=`.
 *
 * The defining rule here: **the payload is never trusted**. Anyone who learns
 * this URL could post a convincing body, so the only thing taken from it is the
 * run id, which is then re-read from Apify. Status, dataset id and timestamps
 * all come from that authoritative read.
 *
 * Idempotency comes from an atomic claim — `UPDATE ... WHERE apify_run_id = $1
 * AND status IN (...) RETURNING id`. Exactly one caller can move a run into
 * `ingesting`, so duplicate deliveries and a webhook racing the poller cannot
 * both ingest the same dataset.
 */

import { after, NextResponse, type NextRequest } from 'next/server'

import {
  APIFY_WEBHOOK_SECRET_HEADER,
  apifyStatusToRunStatus,
  getRun,
  isTerminalApifyStatus,
} from '@/lib/apify'
import { errorMessage, getAdminClient, secretsMatch, serviceRoleMissingResponse } from '@/lib/api'
import { ingestRun } from '@/lib/ingest'

export const maxDuration = 300

/** Statuses a run can be claimed FROM. Anything else is already owned. */
const CLAIMABLE_STATUSES = ['starting', 'running', 'succeeded'] as const

export async function POST(request: NextRequest) {
  // The secret now rides in a header (set via Apify's webhook `headersTemplate`)
  // rather than the URL, so it cannot leak through request logs, referrers or
  // error reports. `?token=` is still accepted for webhooks registered before
  // the switch — drop it once no in-flight run carries one.
  const expected = process.env.APIFY_WEBHOOK_SECRET
  const headerSecret = request.headers.get(APIFY_WEBHOOK_SECRET_HEADER)
  const querySecret = request.nextUrl.searchParams.get('token')

  if (!secretsMatch(headerSecret, expected) && !secretsMatch(querySecret, expected)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  const body = (await request.json().catch(() => null)) as {
    resource?: { id?: unknown }
    eventData?: { actorRunId?: unknown }
  } | null

  // The only field taken from the payload, and only as a lookup key.
  const rawId = body?.resource?.id ?? body?.eventData?.actorRunId
  const apifyRunId = typeof rawId === 'string' && rawId ? rawId : null

  if (!apifyRunId) {
    return NextResponse.json({ error: 'missing_run_id' }, { status: 400 })
  }

  const admin = getAdminClient()
  if (!admin) return serviceRoleMissingResponse()

  let apifyRun
  try {
    apifyRun = await getRun(apifyRunId)
  } catch (error) {
    // A 200 would tell Apify the delivery succeeded and stop the retries that
    // are exactly what a transient Apify outage needs.
    console.error(`[webhook] could not read Apify run ${apifyRunId}:`, error)
    return NextResponse.json(
      { error: 'apify_unreachable', detail: errorMessage(error) },
      { status: 502 },
    )
  }

  // Webhooks only subscribe to terminal events; anything else is a forged or
  // misconfigured delivery and must not move the run.
  if (!isTerminalApifyStatus(apifyRun.status)) {
    return NextResponse.json({
      ok: true,
      claimed: false,
      reason: 'run_not_terminal',
      status: apifyRun.status,
    })
  }

  const { data: claimed, error: claimError } = await admin
    .from('runs')
    .update({
      status: 'ingesting',
      webhook_received_at: new Date().toISOString(),
      apify_dataset_id: apifyRun.defaultDatasetId,
      finished_at: apifyRun.finishedAt,
    })
    .eq('apify_run_id', apifyRunId)
    .in('status', [...CLAIMABLE_STATUSES])
    .select('id')

  if (claimError) {
    console.error(`[webhook] claim failed for ${apifyRunId}:`, claimError)
    return NextResponse.json(
      { error: 'claim_failed', detail: claimError.message },
      { status: 500 },
    )
  }

  const runId = claimed?.[0]?.id
  if (!runId) {
    // Already claimed, already ingested, or not a run we know about. All three
    // are fine and must return 200 so Apify stops retrying.
    return NextResponse.json({ ok: true, claimed: false })
  }

  // Respond now; ingest after the response is sent. A failed/aborted run still
  // gets ingested — partial data is data — and ingestRun re-reads Apify to set
  // the final status, so 'failed' survives the ingest with its counts intact.
  after(async () => {
    try {
      await ingestRun(admin, runId)
    } catch (error) {
      console.error(`[webhook] ingest threw for run ${runId}:`, error)
    }
  })

  return NextResponse.json({
    ok: true,
    claimed: true,
    runId,
    apifyStatus: apifyRun.status,
    mappedStatus: apifyStatusToRunStatus(apifyRun.status),
  })
}
