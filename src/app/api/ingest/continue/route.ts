/**
 * Chunked-ingestion continuation.
 *
 * `lib/ingest.ts` hands off here after ~2000 items so no single invocation
 * approaches the 300s function limit. Reached without a session (src/proxy.ts
 * exempts /api/ingest), so it authenticates with INTERNAL_API_SECRET.
 *
 * Answers immediately and works in `after()`: the caller is mid-ingest and
 * awaiting a full ingestion pass here would just rebuild the timeout problem
 * this route exists to solve.
 */

import { after, NextResponse, type NextRequest } from 'next/server'

import { getAdminClient, secretsMatch, serviceRoleMissingResponse } from '@/lib/api'
import { ingestRun } from '@/lib/ingest'

export const maxDuration = 300

export async function POST(request: NextRequest) {
  const secret = request.headers.get('x-internal-secret')
  if (!secretsMatch(secret, process.env.INTERNAL_API_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  const body = (await request.json().catch(() => null)) as { runId?: unknown } | null
  const runId = typeof body?.runId === 'string' && body.runId ? body.runId : null

  if (!runId) {
    return NextResponse.json({ error: 'missing_run_id' }, { status: 400 })
  }

  const admin = getAdminClient()
  if (!admin) return serviceRoleMissingResponse()

  after(async () => {
    try {
      await ingestRun(admin, runId)
    } catch (error) {
      console.error(`[ingest/continue] ingest threw for run ${runId}:`, error)
    }
  })

  return NextResponse.json({ ok: true, runId, accepted: true }, { status: 202 })
}
