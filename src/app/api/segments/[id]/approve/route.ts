/**
 * POST /api/segments/[id]/approve — the approval gate.
 *
 * This is the only thing that unlocks spend. The model cannot call it; it is
 * driven by the Approve button on the plan card, which is why `start_run`
 * re-reads state here rather than trusting anything the model says.
 *
 * In this environment the database may reject the write (no service role key,
 * no auth users, RLS scoped to `authenticated`). When that happens the approval
 * is recorded in the process-local ledger and the response is marked
 * `demo: true` — the gate still exists, it just is not durable.
 */

import { NextResponse } from 'next/server'

import { isDemoSegmentId, recordDemoApproval } from '@/lib/anthropic/approvals'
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

  let stage: RunMode = 'test'
  try {
    const body = (await request.json()) as { stage?: string }
    if (body?.stage === 'full') stage = 'full'
    else if (body?.stage && body.stage !== 'test') {
      return NextResponse.json(
        { error: 'stage must be "test" or "full".' },
        { status: 400 },
      )
    }
  } catch {
    // No body is fine — a bare approval means the test stage.
  }

  if (!id) {
    return NextResponse.json({ error: 'Missing segment id.' }, { status: 400 })
  }

  // Recorded either way: a persisted approval is authoritative, and the ledger
  // is what `start_run` falls back to when the read fails.
  recordDemoApproval(id, stage)

  if (isDemoSegmentId(id)) {
    return NextResponse.json({ ok: true, demo: true, segment_id: id, stage })
  }

  try {
    const supabase = await createClient()

    const { data: user } = await supabase.auth.getUser()

    const { error } = await supabase
      .from('segments')
      .update({
        status: STAGE_STATUS[stage],
        ...(stage === 'test'
          ? {
              test_approved_at: new Date().toISOString(),
              test_approved_by: user?.user?.id ?? null,
            }
          : {
              full_approved_at: new Date().toISOString(),
              full_approved_by: user?.user?.id ?? null,
            }),
      })
      .eq('id', id)

    if (error) throw error

    return NextResponse.json({ ok: true, demo: false, segment_id: id, stage })
  } catch (error) {
    console.warn(
      '[approve] segment not updated in the database; approval held in memory.',
      error instanceof Error ? error.message : error,
    )
    return NextResponse.json({ ok: true, demo: true, segment_id: id, stage })
  }
}
