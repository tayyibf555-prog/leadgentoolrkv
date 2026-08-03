/**
 * POST /api/segments/[id]/approve — the approval gate.
 *
 * This is the only thing that authorises spend. The model cannot call it; it is
 * driven by the Approve button on the plan card, and `start_run` re-reads the
 * durable state it writes rather than trusting anything the model says.
 *
 * Two rules this endpoint exists to enforce:
 *
 * 1. **It never reports success it did not achieve.** A failed write returns
 *    500 `{ok:false}`. Returning `{ok:true}` would show the client an approved
 *    card over a segment the database still says is unapproved — the gap where
 *    "why didn't it run?" becomes unexplainable.
 * 2. **Stage ordering is server-side.** A full run costs real money at volume,
 *    so it requires a completed test unless the caller explicitly overrides.
 */

import { NextResponse } from 'next/server'

import { isDemoSegmentId, recordDemoApproval } from '@/lib/anthropic/approvals'
import { isAuthBypassed } from '@/lib/auth/bypass'
import { createClient } from '@/lib/supabase/server'
import type { RunMode } from '@/types/domain'

const STAGE_STATUS: Record<RunMode, string> = {
  test: 'test_approved',
  full: 'full_approved',
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  // Next 16: dynamic route params are async.
  const { id } = await params
  if (!id) {
    return NextResponse.json(
      { ok: false, error: 'Missing segment id.' },
      { status: 400 },
    )
  }

  // A missing or unparseable body is a client bug, not a default. Guessing the
  // stage here could approve a full run when a test was meant.
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { ok: false, error: 'A JSON body with a stage is required.' },
      { status: 400 },
    )
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(
      { ok: false, error: 'A JSON body with a stage is required.' },
      { status: 400 },
    )
  }

  const { stage: rawStage, override } = body as {
    stage?: unknown
    override?: unknown
  }

  if (rawStage !== 'test' && rawStage !== 'full') {
    return NextResponse.json(
      { ok: false, error: 'stage must be "test" or "full".' },
      { status: 400 },
    )
  }

  const stage: RunMode = rawStage
  const isOverride = override === true

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user && !isAuthBypassed()) {
    return NextResponse.json(
      { ok: false, error: 'Sign in to approve a plan.' },
      { status: 401 },
    )
  }

  // A demo id has no row by definition, so there is nothing to update and the
  // in-memory ledger is the whole record.
  if (isDemoSegmentId(id)) {
    recordDemoApproval(id, stage)
    return NextResponse.json({ ok: true, demo: true, segment_id: id, stage })
  }

  try {
    const { data: segment, error: readError } = await supabase
      .from('segments')
      .select('status')
      .eq('id', id)
      .maybeSingle()

    if (readError) throw readError

    if (!segment) {
      return NextResponse.json(
        { ok: false, error: 'That plan no longer exists.' },
        { status: 404 },
      )
    }

    // The full run is the expensive one; it is gated on a finished test unless
    // the caller deliberately overrides.
    if (stage === 'full' && segment.status !== 'test_done' && !isOverride) {
      return NextResponse.json(
        {
          ok: false,
          error: 'TEST_NOT_COMPLETE',
          message: 'Run the test batch and review the results before scaling up.',
          status: segment.status,
        },
        { status: 409 },
      )
    }

    const timestamp = new Date().toISOString()
    const { data: updated, error: updateError } = await supabase
      .from('segments')
      .update({
        status: STAGE_STATUS[stage],
        ...(stage === 'test'
          ? { test_approved_at: timestamp, test_approved_by: user?.id ?? null }
          : { full_approved_at: timestamp, full_approved_by: user?.id ?? null }),
      })
      .eq('id', id)
      .select('id')

    if (updateError) throw updateError

    // Zero rows means RLS refused the write or the row vanished. Either way the
    // approval did not happen, so it must not be reported as though it did.
    if (!updated || updated.length === 0) {
      console.error('[approve] update affected no rows', { id, stage })
      return NextResponse.json(
        { ok: false, error: 'Could not record the approval. Try again.' },
        { status: 500 },
      )
    }

    return NextResponse.json({ ok: true, demo: false, segment_id: id, stage })
  } catch (error) {
    console.error(
      '[approve] failed to record approval',
      error instanceof Error ? error.message : error,
    )
    return NextResponse.json(
      { ok: false, error: 'Could not record the approval. Try again.' },
      { status: 500 },
    )
  }
}
