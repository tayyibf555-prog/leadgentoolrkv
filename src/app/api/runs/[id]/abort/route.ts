/**
 * Stop a run on Apify and mark it aborted here.
 *
 * Session-authenticated. Uses the session client throughout — RLS grants
 * `authenticated` full access to `runs`, so no service-role key is needed and
 * this route keeps working while that key is unset.
 *
 * Aborting a run that already finished is not an error worth surfacing: Apify
 * answers 400, and the right response is to reconcile our row to whatever the
 * run actually ended as.
 */

import { NextResponse, type NextRequest } from 'next/server'

import { abortRun, apifyStatusToRunStatus, getRun, isTerminalApifyStatus } from '@/lib/apify'
import { errorMessage } from '@/lib/api'
import { isAuthBypassed } from '@/lib/auth/bypass'
import { createClient } from '@/lib/supabase/server'

export const maxDuration = 300

/** Statuses where an abort is still meaningful. */
const ABORTABLE_STATUSES = ['starting', 'running', 'succeeded']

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
  if (!ABORTABLE_STATUSES.includes(run.status)) {
    return NextResponse.json(
      { run, aborted: false, reason: `run is "${run.status}"` },
      { status: 409 },
    )
  }
  if (!run.apify_run_id) {
    // Never made it to Apify, so there is nothing to stop — just close it out.
    await supabase
      .from('runs')
      .update({ status: 'aborted', finished_at: new Date().toISOString() })
      .eq('id', run.id)

    return NextResponse.json({ run: await reload(supabase, id), aborted: true })
  }

  let finishedAt: string | null = new Date().toISOString()
  let apifyStatus: string | null = null

  try {
    const aborted = await abortRun(run.apify_run_id)
    apifyStatus = aborted.status
    finishedAt = aborted.finishedAt ?? finishedAt
  } catch (abortError) {
    // Most likely already terminal. Ask Apify what actually happened rather
    // than recording a guess.
    try {
      const current = await getRun(run.apify_run_id)
      apifyStatus = current.status
      finishedAt = current.finishedAt ?? finishedAt

      if (isTerminalApifyStatus(current.status) && current.status !== 'ABORTED') {
        await supabase
          .from('runs')
          .update({
            status: apifyStatusToRunStatus(current.status),
            finished_at: finishedAt,
          })
          .eq('id', run.id)

        return NextResponse.json({
          run: await reload(supabase, id),
          aborted: false,
          reason: 'run had already finished',
          apifyStatus: current.status,
        })
      }
    } catch {
      return NextResponse.json(
        { error: 'abort_failed', detail: errorMessage(abortError) },
        { status: 502 },
      )
    }
  }

  const { error: updateError } = await supabase
    .from('runs')
    .update({ status: 'aborted', finished_at: finishedAt })
    .eq('id', run.id)

  if (updateError) {
    return NextResponse.json(
      { error: 'update_failed', detail: updateError.message },
      { status: 500 },
    )
  }

  return NextResponse.json({ run: await reload(supabase, id), aborted: true, apifyStatus })
}

async function reload(
  supabase: Awaited<ReturnType<typeof createClient>>,
  id: string,
) {
  const { data } = await supabase.from('runs').select('*').eq('id', id).maybeSingle()
  return data
}
