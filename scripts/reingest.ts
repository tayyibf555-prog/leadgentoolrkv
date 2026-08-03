/**
 * Ops recovery: re-ingest a run stuck in `ingest_failed`.
 *
 *   pnpm tsx scripts/reingest.ts --run <run-uuid>
 *
 * Claims the run exactly like /api/runs/[id]/sync does (atomic
 * ingest_failed -> ingesting transition), then runs the shared ingestion
 * pipeline with the service-role client. Safe to re-run: ingestion is
 * replay-idempotent (lead_sources keyed by run_id/item_index/lead_id and
 * merge-upserts on the dedupe keys).
 */
import { loadLocalEnv } from './lib/load-env'

loadLocalEnv()

async function main() {
  const runFlag = process.argv.indexOf('--run')
  const runId = runFlag > -1 ? process.argv[runFlag + 1] : null
  if (!runId) {
    console.error('Usage: pnpm tsx scripts/reingest.ts --run <run-uuid>')
    process.exit(1)
  }

  // Deliberately NOT importing src/lib/supabase/admin — its `server-only`
  // guard (correct for the app) throws outside Next. ingestRun takes an
  // injected client, so we build our own service-role client here.
  const { createClient } = await import('@supabase/supabase-js')
  const { ingestRun } = await import('../src/lib/ingest')
  type DB = import('../src/types/db').Database

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local')
    process.exit(1)
  }
  const admin = createClient<DB>(url, key, { auth: { persistSession: false } })

  const { data: claimed, error: claimError } = await admin
    .from('runs')
    .update({ status: 'ingesting' })
    .eq('id', runId)
    .eq('status', 'ingest_failed')
    .select('id, source, status, ingest_cursor, error')

  if (claimError) {
    console.error('Claim failed:', claimError.message)
    process.exit(1)
  }
  if (!claimed || claimed.length === 0) {
    console.error('Run not claimed — it is not in ingest_failed state (already recovered, or still running).')
    process.exit(1)
  }

  console.log(`Claimed run ${runId} (cursor ${claimed[0].ingest_cursor}); ingesting…`)
  const result = await ingestRun(admin, runId)
  console.log('Ingest result:', JSON.stringify(result, null, 2))

  const { data: after } = await admin
    .from('runs')
    .select('status, item_count, leads_new, leads_merged, items_skipped, error')
    .eq('id', runId)
    .single()
  console.log('Run row now:', JSON.stringify(after))
}

main().catch((err) => {
  console.error('reingest failed:', err)
  process.exit(1)
})
