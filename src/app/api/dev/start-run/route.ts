/**
 * Dev-only: start a real (small) leads-finder run without the co-pilot.
 *
 * This exists to exercise the Apify -> webhook/sync -> ingest path end to end
 * before the agent is built. It is NOT the approval-gated `start_run` tool from
 * Phase 3 and deliberately never ships to production — the whole point of the
 * product is that spending is gated behind a human approval, and this route has
 * no such gate.
 *
 * Guards, in order: 404 outside development, session required, fetch_count
 * capped at 50 server-side, and a hard `maxTotalChargeUsd` ceiling on the run.
 */

import { NextResponse, type NextRequest } from 'next/server'

import { startActorRun } from '@/lib/apify'
import { errorMessage } from '@/lib/api'
import { isAuthBypassed } from '@/lib/auth/bypass'
import {
  DEFAULT_DEV_FETCH_COUNT,
  MAX_DEV_FETCH_COUNT,
  isCountryOption,
} from '@/lib/leads-finder-options'
import { ACTOR_IDS, chargeCapUsd, estimateRunCost } from '@/lib/pricing'
import { createClient } from '@/lib/supabase/server'
import type { Json } from '@/types/db'

export const maxDuration = 300

function splitList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean)
  }
  if (typeof value !== 'string') return []
  return value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
}

/**
 * Apify cannot reach a localhost webhook, so in local dev we skip it entirely
 * and let the Runs page's "Sync now" drive the lifecycle instead.
 */
function publicWebhookUrl(): string | undefined {
  const base = process.env.NEXT_PUBLIC_APP_URL
  const secret = process.env.APIFY_WEBHOOK_SECRET
  if (!base || !secret) return undefined

  let host: string
  try {
    host = new URL(base).hostname
  } catch {
    return undefined
  }

  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) {
    return undefined
  }

  // No `?token=` — the secret goes in a header via the webhook's headersTemplate.
  return `${base.replace(/\/$/, '')}/api/webhooks/apify`
}

export async function POST(request: NextRequest) {
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  // Mirrors the app shell: DISABLE_AUTH lifts the wall in dev only.
  if (!user && !isAuthBypassed()) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 })
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null

  const requested = Number(body?.fetch_count ?? DEFAULT_DEV_FETCH_COUNT)
  const fetchCount = Math.min(
    MAX_DEV_FETCH_COUNT,
    Math.max(
      1,
      Number.isFinite(requested) ? Math.floor(requested) : DEFAULT_DEV_FETCH_COUNT,
    ),
  )

  const jobTitles = splitList(body?.job_title)
  const keywords = splitList(body?.keywords)
  const country = typeof body?.country === 'string' ? body.country.toLowerCase() : ''

  const actorInput: Record<string, unknown> = {
    fetch_count: fetchCount,
    file_name: `dev-run-${new Date().toISOString().slice(0, 19)}`,
    email_status: ['validated'],
  }
  if (jobTitles.length) actorInput.contact_job_title = jobTitles
  if (keywords.length) actorInput.company_keywords = keywords
  if (isCountryOption(country)) actorInput.contact_location = [country]

  const costEstimated = estimateRunCost('leads_finder', fetchCount)

  const { data: run, error: insertError } = await supabase
    .from('runs')
    .insert({
      kind: 'scrape',
      source: 'leads_finder',
      actor_id: ACTOR_IDS.leads_finder,
      mode: 'test',
      input: actorInput as Json,
      status: 'starting',
      cost_estimated: costEstimated,
    })
    .select('*')
    .single()

  if (insertError || !run) {
    // Most likely cause right now: no auth user exists, so RLS rejects the
    // insert. Surfaced verbatim rather than swallowed.
    return NextResponse.json(
      {
        error: 'run_insert_failed',
        detail: insertError?.message ?? 'insert returned no row',
        hint:
          'The insert runs under RLS as the signed-in user, and only `authenticated` has a policy on runs. ' +
          'DISABLE_AUTH lifts the UI login wall but does NOT create a session, so writes still fail. ' +
          'Seed a user (pnpm seed:users, needs SUPABASE_SERVICE_ROLE_KEY) and sign in.',
      },
      { status: 500 },
    )
  }

  try {
    const apifyRun = await startActorRun(ACTOR_IDS.leads_finder, actorInput, {
      webhookUrl: publicWebhookUrl(),
      webhookSecret: process.env.APIFY_WEBHOOK_SECRET,
      maxTotalChargeUsd: chargeCapUsd('leads_finder', fetchCount),
    })

    const linkage = {
      apify_run_id: apifyRun.id,
      apify_dataset_id: apifyRun.defaultDatasetId,
      status: 'running',
      started_at: apifyRun.startedAt ?? new Date().toISOString(),
    }

    let { data: updated, error: updateError } = await supabase
      .from('runs')
      .update(linkage)
      .eq('id', run.id)
      .select('*')
      .single()

    if (updateError) {
      // The run is live and billing, but our row does not know its id — which
      // means no webhook match, no sync, and no abort. Try once more before
      // giving up, then hand the id back so it is never lost silently.
      console.error(
        `[dev/start-run] could not link run ${run.id} to Apify run ${apifyRun.id}:`,
        updateError,
      )

      const retry = await supabase
        .from('runs')
        .update(linkage)
        .eq('id', run.id)
        .select('*')
        .single()

      if (retry.error) {
        return NextResponse.json(
          {
            error: 'run_linkage_failed',
            detail: retry.error.message,
            apifyRunId: apifyRun.id,
            runId: run.id,
            hint:
              `The Apify run ${apifyRun.id} IS running and billing, but runs.${run.id} ` +
              'could not record its id. Abort it in the Apify console, or set ' +
              'apify_run_id manually so sync can reach it.',
          },
          { status: 500 },
        )
      }

      updated = retry.data
      updateError = null
    }

    return NextResponse.json({
      ok: true,
      run: updated ?? run,
      apifyRunId: apifyRun.id,
      costEstimated,
      webhookAttached: Boolean(publicWebhookUrl()),
    })
  } catch (error) {
    const detail = errorMessage(error)

    await supabase
      .from('runs')
      .update({ status: 'failed', error: detail.slice(0, 2000), finished_at: new Date().toISOString() })
      .eq('id', run.id)

    return NextResponse.json({ error: 'apify_start_failed', detail, runId: run.id }, { status: 502 })
  }
}
