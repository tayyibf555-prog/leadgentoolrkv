/**
 * Capture a real `code_crafter/leads-finder` dataset as a test fixture.
 *
 * THIS SPENDS REAL MONEY. One run of 25 leads costs about $0.07 ($0.02 actor
 * start + 25 x $0.002). It is meant to be run once, ever — the mapper needs to
 * be written against field names the actor actually emits, not guessed ones.
 *
 *   pnpm tsx scripts/capture-fixture.ts
 *
 * Guards against repeat spend:
 *   - refuses to start if fixtures/leads-finder.raw.local.json already exists
 *     (pass --force to override deliberately)
 *   - --dataset <id> re-derives both fixtures from an existing dataset without
 *     starting a run at all. Use this if the script dies after the run finished.
 *
 * Writes:
 *   fixtures/leads-finder.raw.local.json  every raw item, gitignored
 *   fixtures/leads-finder.sample.json     3 sanitized items, committed
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  getDatasetItems,
  getRun,
  isTerminalApifyStatus,
  startActorRun,
} from '../src/lib/apify'
import { ACTOR_IDS, actualCostFromItemCount, chargeCapUsd } from '../src/lib/pricing'
import { loadLocalEnv } from './lib/load-env'

// Safe before any import that needs it: lib/apify.ts reads APIFY_TOKEN at call
// time, not at module scope.
loadLocalEnv()

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

const FETCH_COUNT = 25
const POLL_INTERVAL_MS = 10_000
const MAX_WAIT_MS = 8 * 60_000
const SAMPLE_SIZE = 3

const FIXTURES_DIR = resolve(process.cwd(), 'fixtures')
const RAW_PATH = resolve(FIXTURES_DIR, 'leads-finder.raw.local.json')
const SAMPLE_PATH = resolve(FIXTURES_DIR, 'leads-finder.sample.json')

/** Exactly the input authorized for this capture. */
const ACTOR_INPUT = {
  fetch_count: FETCH_COUNT,
  email_status: ['validated'],
  contact_job_title: ['founder', 'ceo'],
  contact_location: ['united kingdom'],
  company_keywords: ['software', 'saas'],
  file_name: 'fixture-capture',
}

// ---------------------------------------------------------------------------
// sanitization
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_RE = /^[+()\d][\d\s().-]{6,}$/

/**
 * Keys whose values identify a specific private individual. The committed
 * sample keeps their shape but not their content — this file goes into git, and
 * real people's names, emails, phones and profile URLs do not belong there.
 *
 * The gitignored raw fixture keeps full fidelity for local mapper work.
 */
const PERSON_NAME_KEYS = /(^|_)(first_?name|last_?name|full_?name|name)$/i
const PERSON_URL_KEYS = /(linkedin|profile_?url|twitter|facebook|photo|picture|avatar)/i

const FAKE_FIRST = ['Alex', 'Jordan', 'Sam']
const FAKE_LAST = ['Doe', 'Roe', 'Poe']

function sanitizeValue(key: string, value: unknown, index: number): unknown {
  if (value === null || value === undefined) return value

  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeValue(key, entry, index))
  }

  if (typeof value === 'object') {
    return sanitizeObject(value as Record<string, unknown>, index)
  }

  if (typeof value !== 'string') return value

  const first = FAKE_FIRST[index % FAKE_FIRST.length]
  const last = FAKE_LAST[index % FAKE_LAST.length]

  if (EMAIL_RE.test(value.trim())) {
    // Indexed so the three sample items stay distinguishable (identical emails
    // would collapse into one lead under the dedupe key).
    return `${first.toLowerCase()}.${last.toLowerCase()}${index + 1}@example.com`
  }

  if (PHONE_RE.test(value.trim()) && /\d{7,}/.test(value.replace(/\D/g, ''))) {
    return '+10000000000'
  }

  if (PERSON_NAME_KEYS.test(key)) {
    if (/first/i.test(key)) return first
    if (/last/i.test(key)) return last
    return `${first} ${last}`
  }

  if (PERSON_URL_KEYS.test(key) && /^https?:\/\//i.test(value)) {
    if (/linkedin/i.test(value)) {
      return `https://www.linkedin.com/in/${first.toLowerCase()}-${last.toLowerCase()}-${index + 1}`
    }
    return `https://example.com/${first.toLowerCase()}-${last.toLowerCase()}`
  }

  if (PERSON_URL_KEYS.test(key) && /linkedin/i.test(key)) {
    return `${first.toLowerCase()}-${last.toLowerCase()}-${index + 1}`
  }

  return value
}

function sanitizeObject(
  item: Record<string, unknown>,
  index: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(item)) {
    out[key] = sanitizeValue(key, value, index)
  }
  return out
}

// ---------------------------------------------------------------------------
// field inventory
// ---------------------------------------------------------------------------

type FieldStat = {
  path: string
  filled: number
  types: Set<string>
  example: unknown
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Walks two levels deep so nested shapes like `organization.website_url` show up. */
function collectFields(
  item: Record<string, unknown>,
  stats: Map<string, FieldStat>,
  prefix = '',
  depth = 0,
): void {
  for (const [key, value] of Object.entries(item)) {
    const path = prefix ? `${prefix}.${key}` : key

    if (isPlainObject(value) && depth < 2) {
      collectFields(value, stats, path, depth + 1)
      continue
    }

    const filled =
      value !== null &&
      value !== undefined &&
      value !== '' &&
      !(Array.isArray(value) && value.length === 0)

    const stat = stats.get(path) ?? {
      path,
      filled: 0,
      types: new Set<string>(),
      example: undefined,
    }

    if (filled) {
      stat.filled += 1
      stat.types.add(Array.isArray(value) ? 'array' : typeof value)
      if (stat.example === undefined) stat.example = value
    }

    stats.set(path, stat)
  }
}

/** Heuristic semantic buckets, so coverage is reported even before a mapper exists. */
const SEMANTIC_BUCKETS: { label: string; match: RegExp }[] = [
  { label: 'email', match: /email/i },
  { label: 'name', match: /(^|_)(first_?name|last_?name|full_?name|name)$/i },
  { label: 'title', match: /(job_?title|^title$|headline|position)/i },
  { label: 'company', match: /(company|organization|employer)/i },
  { label: 'domain', match: /(domain|website|url)/i },
  { label: 'linkedin', match: /linkedin/i },
  { label: 'phone', match: /(phone|mobile|tel)/i },
  { label: 'location', match: /(location|city|state|country|region)/i },
]

function truncate(value: unknown, max = 60): string {
  const text =
    typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

function getFlag(flag: string): string | undefined {
  const index = process.argv.indexOf(flag)
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  return value && !value.startsWith('--') ? value : undefined
}

async function fetchAllItems(datasetId: string): Promise<unknown[]> {
  const all: unknown[] = []
  let offset = 0
  let total = Infinity

  while (offset < total) {
    const page = await getDatasetItems(datasetId, { offset, limit: 1000, clean: true })
    total = page.total
    all.push(...page.items)
    if (page.items.length === 0 && offset >= page.total) break
    offset += 1000
    if (all.length > 100_000) break
  }

  return all
}

async function resolveDataset(): Promise<{
  datasetId: string
  runId: string | null
  usageTotalUsd: number | null
  status: string
  durationMs: number | null
}> {
  const existingDataset = getFlag('--dataset')

  if (existingDataset) {
    console.log(`Re-deriving fixtures from existing dataset ${existingDataset} (no run started).\n`)
    return {
      datasetId: existingDataset,
      runId: null,
      usageTotalUsd: null,
      status: 'REUSED',
      durationMs: null,
    }
  }

  const force = process.argv.includes('--force')
  if (existsSync(RAW_PATH) && !force) {
    throw new Error(
      `${RAW_PATH} already exists, so the fixture has been captured before.\n` +
        'This script spends real Apify credits. Re-run with --force only if you ' +
        'genuinely intend to pay for another run, or pass --dataset <id> to rebuild ' +
        'the fixtures from an existing dataset for free.',
    )
  }

  // Required by the actor's pay-per-event pricing (minimum $0.50) — a ceiling,
  // not a charge. 25 leads actually bills about $0.07.
  const cap = chargeCapUsd('leads_finder', FETCH_COUNT)

  console.log(`Starting ${ACTOR_IDS.leads_finder} with fetch_count=${FETCH_COUNT} …`)
  console.log(`Input: ${JSON.stringify(ACTOR_INPUT)}`)
  console.log(`Spend ceiling: maxTotalChargeUsd=$${cap} (expected actual ~$0.07)\n`)

  const started = await startActorRun(ACTOR_IDS.leads_finder, ACTOR_INPUT, {
    maxTotalChargeUsd: cap,
  })
  console.log(`Run ${started.id} started (dataset ${started.defaultDatasetId}).`)
  console.log(`Watch: https://console.apify.com/actors/runs/${started.id}\n`)

  const deadline = Date.now() + MAX_WAIT_MS
  let run = started

  while (!isTerminalApifyStatus(run.status)) {
    if (Date.now() > deadline) {
      throw new Error(
        `Run ${run.id} still ${run.status} after ${MAX_WAIT_MS / 60_000} minutes. ` +
          `It may finish later — re-derive fixtures for free with:\n` +
          `  pnpm tsx scripts/capture-fixture.ts --dataset ${run.defaultDatasetId}`,
      )
    }

    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
    run = await getRun(started.id)
    console.log(`  ${new Date().toISOString()}  status=${run.status}`)
  }

  console.log(`\nRun finished: ${run.status}`)

  const durationMs =
    run.startedAt && run.finishedAt
      ? new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()
      : null

  return {
    datasetId: run.defaultDatasetId,
    runId: run.id,
    usageTotalUsd: run.usageTotalUsd,
    status: run.status,
    durationMs,
  }
}

async function main(): Promise<void> {
  const { datasetId, runId, usageTotalUsd, status, durationMs } = await resolveDataset()

  const items = await fetchAllItems(datasetId)
  console.log(`Fetched ${items.length} items from dataset ${datasetId}.\n`)

  if (items.length === 0) {
    throw new Error(
      'The dataset is empty — nothing to learn from. Check the run log in the Apify ' +
        'console before spending again; the input filters may be too narrow.',
    )
  }

  mkdirSync(FIXTURES_DIR, { recursive: true })

  writeFileSync(RAW_PATH, `${JSON.stringify(items, null, 2)}\n`, 'utf8')
  console.log(`Wrote ${items.length} raw items  -> ${RAW_PATH}  (gitignored)`)

  const sample = items
    .slice(0, SAMPLE_SIZE)
    .map((item, index) => sanitizeObject(item as Record<string, unknown>, index))

  writeFileSync(SAMPLE_PATH, `${JSON.stringify(sample, null, 2)}\n`, 'utf8')
  console.log(`Wrote ${sample.length} sanitized items -> ${SAMPLE_PATH}  (committed)\n`)

  // --- cost ---------------------------------------------------------------
  const estimated = actualCostFromItemCount('leads_finder', items.length)
  console.log('Cost')
  console.log('----')
  if (runId) console.log(`  run id         ${runId}`)
  console.log(`  status         ${status}`)
  if (durationMs !== null) console.log(`  duration       ${(durationMs / 1000).toFixed(1)}s`)
  console.log(`  items          ${items.length}`)
  console.log(
    `  billed (Apify) ${usageTotalUsd !== null ? `$${usageTotalUsd.toFixed(4)}` : 'not reported'}`,
  )
  console.log(`  modelled       $${estimated.toFixed(4)}  (0.02 start + ${items.length} x 0.002)\n`)

  // --- field inventory ----------------------------------------------------
  const stats = new Map<string, FieldStat>()
  for (const item of items) {
    if (isPlainObject(item)) collectFields(item, stats)
  }

  const rows = [...stats.values()].sort(
    (a, b) => b.filled - a.filled || a.path.localeCompare(b.path),
  )

  console.log(`Field inventory (${rows.length} paths across ${items.length} items)`)
  console.log('-'.repeat(96))
  console.log(`  ${'field'.padEnd(38)} ${'fill'.padEnd(8)} ${'type'.padEnd(8)} example`)
  for (const row of rows) {
    const pct = ((row.filled / items.length) * 100).toFixed(0)
    console.log(
      `  ${row.path.padEnd(38)} ${`${pct}%`.padEnd(8)} ${[...row.types]
        .join('|')
        .padEnd(8)} ${truncate(row.example)}`,
    )
  }

  // --- semantic coverage --------------------------------------------------
  console.log(`\nSemantic coverage (any matching field non-empty)`)
  console.log('-'.repeat(96))
  for (const bucket of SEMANTIC_BUCKETS) {
    const matching = rows.filter((row) => bucket.match.test(row.path))
    const covered = items.filter((item) => {
      if (!isPlainObject(item)) return false
      return matching.some((row) => {
        const value = row.path
          .split('.')
          .reduce<unknown>(
            (acc, key) => (isPlainObject(acc) ? acc[key] : undefined),
            item,
          )
        return (
          value !== null &&
          value !== undefined &&
          value !== '' &&
          !(Array.isArray(value) && value.length === 0)
        )
      })
    }).length

    const pct = ((covered / items.length) * 100).toFixed(0)
    console.log(
      `  ${bucket.label.padEnd(10)} ${`${pct}%`.padStart(5)}  (${covered}/${items.length})  ` +
        `fields: ${matching.map((r) => r.path).join(', ') || 'none'}`,
    )
  }

  console.log('\nFirst raw item:')
  console.log(JSON.stringify(items[0], null, 2).slice(0, 4000))
}

main().catch((error: unknown) => {
  console.error(
    `\nFixture capture failed: ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exitCode = 1
})
