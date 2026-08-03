/**
 * Gate regression for `start_run` — the only tool that can spend money.
 *
 * Every case here is a refusal path, which is deliberate: each one returns
 * before `startActorRun` is ever reached, so running this file cannot bill an
 * Apify run. Importing the apify module is inert — it only defines functions.
 *
 * Run: pnpm exec tsx scripts/check-start-run-gate.ts
 */

import assert from 'node:assert/strict'
import Module from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// `server-only` throws outside a Next server context; swap it for a no-op so
// the real executor can be exercised.
const STUB = path.join(path.dirname(fileURLToPath(import.meta.url)), '_server-only-stub.cjs')
const loader = Module as unknown as { _resolveFilename: (r: string, ...a: unknown[]) => string }
const resolveFilename = loader._resolveFilename
loader._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === 'server-only') return STUB
  return resolveFilename.call(this, request, ...rest)
}

type Row = Record<string, unknown>
type TableState = { rows: Row[]; throwOn?: boolean }

/** Minimal stand-in for the supabase-js fluent builder, thenable like the real one. */
class Query implements PromiseLike<{ data: unknown; error: unknown }> {
  private op: 'select' | 'insert' | 'update' = 'select'
  private filters: Record<string, unknown> = {}
  private payload: Row | null = null

  constructor(
    private table: string,
    private state: Record<string, TableState>,
    private log: { updates: { table: string; filters: Record<string, unknown>; payload: Row | null }[] },
  ) {}

  select() { return this }
  gte() { return this }
  insert(payload: Row) { this.op = 'insert'; this.payload = payload; return this }
  update(payload: Row) { this.op = 'update'; this.payload = payload; return this }
  eq(column: string, value: unknown) { this.filters[column] = value; return this }

  private run() {
    const table = this.state[this.table] ?? { rows: [] }
    if (table.throwOn) return { data: null, error: new Error(`db down: ${this.table}`) }

    const matches = table.rows.filter((row) =>
      Object.entries(this.filters).every(([key, value]) => row[key] === value),
    )

    if (this.op === 'update') {
      this.log.updates.push({ table: this.table, filters: { ...this.filters }, payload: this.payload })
      for (const row of matches) Object.assign(row, this.payload)
      return { data: matches.map((row) => ({ id: row.id })), error: null }
    }
    if (this.op === 'insert') {
      const row = { id: `run-${table.rows.length + 1}`, ...this.payload }
      table.rows.push(row)
      return { data: row, error: null }
    }
    return { data: matches, error: null }
  }

  async maybeSingle() { const r = this.run(); return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error } }
  async single() { const r = this.run(); return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error } }
  then<A, B>(onOk?: ((v: { data: unknown; error: unknown }) => A | PromiseLike<A>) | null, onErr?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve(this.run()).then(onOk, onErr)
  }
}

function makeDb(state: Record<string, TableState>) {
  const log = { updates: [] as { table: string; filters: Record<string, unknown>; payload: Row | null }[] }
  return { db: { from: (table: string) => new Query(table, state, log) }, log }
}

const leadsFinderPlan = (leads: number) => ({
  sources: [{ source: 'leads_finder', expected_leads: leads, actor_input: { titles: ['Founder'], contact_location: ['united kingdom'], keywords: ['saas'], fetch_count: 9999 } }],
})

const baseSettings = { rows: [{ id: 1, per_run_cap_usd: 25, monthly_budget_cap_usd: 100, default_test_size: 40 }] }

const cases: { label: string; state: Record<string, TableState>; expect: string; check?: (log: { updates: unknown[] }, state: Record<string, TableState>) => void }[] = [
  {
    label: 'unapproved segment is refused',
    state: { segments: { rows: [{ id: 'seg-1', status: 'proposed', source_plans: leadsFinderPlan(40) }] }, app_settings: baseSettings, runs: { rows: [] } },
    expect: 'PLAN_NOT_APPROVED',
  },
  {
    label: 'DB error while checking approval DENIES (no ledger fallback)',
    state: { segments: { rows: [], throwOn: true }, app_settings: baseSettings, runs: { rows: [] } },
    expect: 'APPROVAL_UNVERIFIABLE',
  },
  {
    label: 'already-running segment is refused (approval is single-use)',
    state: { segments: { rows: [{ id: 'seg-1', status: 'test_running', source_plans: leadsFinderPlan(40) }] }, app_settings: baseSettings, runs: { rows: [] } },
    expect: 'PLAN_NOT_APPROVED',
  },
  {
    label: 'all-unsupported plan refuses WITHOUT consuming the approval',
    state: { segments: { rows: [{ id: 'seg-1', status: 'test_approved', source_plans: { sources: [{ source: 'instagram', expected_leads: 40, actor_input: {} }] } }] }, app_settings: baseSettings, runs: { rows: [] } },
    expect: 'NO_STARTABLE_SOURCES',
    check: (log, state) => {
      assert.equal(log.updates.length, 0, 'segment must not be claimed')
      assert.equal((state.segments.rows[0] as Row).status, 'test_approved', 'status must be untouched')
    },
  },
  {
    label: 'over per-run cap is refused',
    state: { segments: { rows: [{ id: 'seg-1', status: 'full_approved', source_plans: leadsFinderPlan(100000) }] }, app_settings: baseSettings, runs: { rows: [] } },
    expect: 'OVER_PER_RUN_CAP',
  },
  {
    label: 'over monthly cap is refused',
    state: { segments: { rows: [{ id: 'seg-1', status: 'test_approved', source_plans: leadsFinderPlan(40) }] }, app_settings: baseSettings, runs: { rows: [{ id: 'r1', cost_estimated: 99.99 }] } },
    expect: 'OVER_MONTHLY_CAP',
  },
  {
    label: 'unreadable spend history is refused',
    state: { segments: { rows: [{ id: 'seg-1', status: 'test_approved', source_plans: leadsFinderPlan(40) }] }, app_settings: baseSettings, runs: { rows: [], throwOn: true } },
    expect: 'BUDGET_UNVERIFIABLE',
  },
]

async function main() {
const { buildLeadsFinderInput, executeTool } = await import('../src/lib/anthropic/tools')

let failures = 0
for (const testCase of cases) {
  try {
    const { db, log } = makeDb(testCase.state)
    const mode = (testCase.state.segments.rows[0] as Row | undefined)?.status === 'full_approved' ? 'full' : 'test'
    const result = (await executeTool('start_run', { segment_id: 'seg-1', mode }, { supabase: db as never })) as { error?: string }
    assert.equal(result.error, testCase.expect, `expected ${testCase.expect}, got ${result.error}`)
    testCase.check?.(log, testCase.state)
    console.log(`PASS  ${testCase.label}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL  ${testCase.label}\n      ${(error as Error).message}`)
  }
}

// fetch_count must come from the server-capped count, never the model's number.
try {
  const built = buildLeadsFinderInput({ titles: ['Founder'], fetch_count: 99999 }, 40)
  assert.equal(built.fetch_count, 40, 'fetch_count must be the server-derived value')
  assert.deepEqual(built.email_status, ['validated'])
  console.log('PASS  fetch_count is server-derived, model value ignored')
} catch (error) {
  failures += 1
  console.error(`FAIL  fetch_count derivation\n      ${(error as Error).message}`)
}

if (failures > 0) { console.error(`\n${failures} gate check(s) failed.`); process.exit(1) }
console.log('\nAll start_run gate checks passed. No Apify run was started.')
}

main()
