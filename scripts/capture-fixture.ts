/**
 * Capture a real `code_crafter/leads-finder` dataset as a test fixture.
 *
 * Starting a run SPENDS REAL MONEY (~$0.07 for 25 leads: $0.02 actor start +
 * 25 x $0.002). It is meant to be run once, ever — the mapper needs to be
 * written against field names the actor actually emits, not guessed ones.
 *
 *   pnpm tsx scripts/capture-fixture.ts              # starts a real run
 *   pnpm tsx scripts/capture-fixture.ts --from-raw   # offline, no network
 *   pnpm tsx scripts/capture-fixture.ts --dataset ID # re-fetch, no new run
 *
 * Guards against repeat spend:
 *   - refuses to start if fixtures/leads-finder.raw.local.json already exists
 *     (pass --force to override deliberately)
 *   - --dataset re-derives both fixtures from an existing dataset
 *   - --from-raw rebuilds the sanitized sample from the local raw file with no
 *     network access at all, which is how the committed sample is regenerated
 *     after a sanitization change
 *
 * Writes:
 *   fixtures/leads-finder.raw.local.json  every raw item, gitignored
 *   fixtures/leads-finder.sample.json     3 sanitized items, committed
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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

/**
 * The committed sample must document the actor's output SHAPE while containing
 * no real identities — it goes into git, and these are real people at real
 * (often two-person) companies, where a company name plus a job title
 * re-identifies the individual even if the name is faked.
 *
 * Sanitization is therefore **key-driven**, not value-shape-driven. An earlier
 * value-sniffing version silently corrupted the fixture: `company_name` matched
 * a `_name$` rule and was overwritten with the person's fake name, and
 * `company_linkedin_uid` (a numeric id) was rewritten as a phone number. Both
 * would have baked wrong expectations into the checks.
 *
 * Every replacement preserves the original's shape and nullness, so the sample
 * exercises the mapper exactly as real data does — including item 0, where
 * company_domain and company_website are both null and the company domain must
 * fall back to the email's domain.
 */
type Persona = {
  first: string
  last: string
  slug: string
  company: string
  companySlug: string
  domain: string
}

const PERSONAS: Persona[] = [
  {
    first: 'Alex',
    last: 'Doe',
    slug: 'alex-doe-1',
    company: 'Northwind Talent',
    companySlug: 'northwind-talent',
    domain: 'northwind-talent.co.uk',
  },
  {
    first: 'Jordan',
    last: 'Roe',
    slug: 'jordan-roe-2',
    company: 'Brightfold',
    companySlug: 'brightfold',
    domain: 'brightfold.ai',
  },
  {
    first: 'Sam',
    last: 'Poe',
    slug: 'sam-poe-3',
    company: 'Cobalt Yard',
    companySlug: 'cobalt-yard',
    domain: 'cobaltyard.io',
  },
]

function sanitizeItem(
  raw: Record<string, unknown>,
  index: number,
): Record<string, unknown> {
  const p = PERSONAS[index % PERSONAS.length]
  const out: Record<string, unknown> = {}

  /** Preserves nullness: a field that was empty must stay empty. */
  const keep = <T>(original: unknown, replacement: T): T | null =>
    original === null || original === undefined || original === '' ? null : replacement

  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case 'first_name':
        out[key] = keep(value, p.first)
        break
      case 'last_name':
        out[key] = keep(value, p.last)
        break
      case 'full_name':
        out[key] = keep(value, `${p.first} ${p.last}`)
        break
      case 'email':
      case 'personal_email':
        out[key] = keep(value, `${p.first}.${p.last}@${p.domain}`.toLowerCase())
        break
      case 'mobile_number':
      case 'company_phone':
        out[key] = keep(value, '+10000000000')
        break
      case 'linkedin':
        out[key] = keep(value, `https://www.linkedin.com/in/${p.slug}`)
        break
      case 'company_name':
        out[key] = keep(value, p.company)
        break
      case 'company_linkedin':
        // Stays a /company/ URL: the mapper must keep rejecting it as a person key.
        out[key] = keep(value, `https://www.linkedin.com/company/${p.companySlug}`)
        break
      case 'company_linkedin_uid':
        out[key] = keep(value, `1000000${index}`)
        break
      case 'company_website':
        out[key] = keep(value, `https://www.${p.domain}`)
        break
      case 'company_domain':
        out[key] = keep(value, p.domain)
        break
      case 'headline':
        // Real headlines embed the real company name.
        out[key] = keep(value, `${raw.job_title ?? 'Founder'} At ${p.company}`)
        break
      case 'company_description':
        out[key] = keep(
          value,
          `${p.company} is a synthetic company used in a committed test fixture. This text replaces the real company description.`,
        )
        break
      case 'company_street_address':
        out[key] = keep(value, '1 Example Street')
        break
      case 'company_full_address':
        out[key] = keep(value, '1 Example Street, London, England EX1 1EX, GB')
        break
      case 'company_postal_code':
        out[key] = keep(value, 'EX1 1EX')
        break
      default:
        // Categorical / structural fields carry no identity: industry,
        // company_size, city, state, country, founded year, seniority and
        // functional level, revenue and funding bands, technologies.
        out[key] = value
    }
  }

  return out
}

/**
 * Fails loudly if any real identifier survived into the sample. A silent leak
 * is the failure mode that matters here, so this is an assertion, not a filter.
 */
function assertNoLeakage(
  sanitized: Record<string, unknown>[],
  raws: Record<string, unknown>[],
): void {
  const secrets = new Set<string>()
  // Structural URL/path tokens, not identifiers — they appear in the synthetic
  // output too (a /company/ URL stays a /company/ URL), so matching on them
  // would be a false positive.
  const IGNORED_PARTS = new Set([
    'https',
    'http',
    'www',
    'com',
    'co',
    'linkedin',
    'company',
    'school',
    'profile',
  ])

  for (const raw of raws) {
    for (const key of [
      'first_name',
      'last_name',
      'full_name',
      'company_name',
      'company_linkedin_uid',
      'company_street_address',
      'company_postal_code',
    ]) {
      const value = raw[key]
      if (typeof value === 'string' && value.trim().length > 2) {
        secrets.add(value.trim().toLowerCase())
      }
    }

    for (const key of [
      'email',
      'personal_email',
      'linkedin',
      'company_linkedin',
      'company_website',
      'company_domain',
      'mobile_number',
      'company_phone',
    ]) {
      const value = raw[key]
      if (typeof value !== 'string' || !value.trim()) continue
      secrets.add(value.trim().toLowerCase())
      // Distinctive parts too: email local part, domain labels, linkedin slug.
      for (const part of value.toLowerCase().split(/[@/:.\s]+/)) {
        if (part.length > 4 && !IGNORED_PARTS.has(part)) secrets.add(part)
      }
    }
  }

  const haystack = JSON.stringify(sanitized).toLowerCase()
  const leaked = [...secrets].filter((secret) => haystack.includes(secret))

  if (leaked.length) {
    throw new Error(
      `Sanitization leak — these real values survived into the committed sample:\n  ${leaked
        .slice(0, 20)
        .join('\n  ')}`,
    )
  }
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
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))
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

  for (;;) {
    // clean:false so offset/limit and the reported total refer to the same raw
    // item space (see lib/apify.ts).
    const page = await getDatasetItems(datasetId, { offset, limit: 1000, clean: false })
    if (page.items.length === 0) break
    all.push(...page.items)
    offset += page.items.length
    if (page.total !== null && offset >= page.total) break
    if (all.length > 100_000) break
  }

  return all
}

type Capture = {
  items: unknown[]
  runId: string | null
  usageTotalUsd: number | null
  status: string
  durationMs: number | null
}

async function resolveItems(): Promise<Capture> {
  if (process.argv.includes('--from-raw')) {
    if (!existsSync(RAW_PATH)) {
      throw new Error(`--from-raw needs ${RAW_PATH}, which does not exist.`)
    }
    console.log(`Rebuilding fixtures from ${RAW_PATH} — no network calls.\n`)
    return {
      items: JSON.parse(readFileSync(RAW_PATH, 'utf8')) as unknown[],
      runId: null,
      usageTotalUsd: null,
      status: 'LOCAL',
      durationMs: null,
    }
  }

  const existingDataset = getFlag('--dataset')
  if (existingDataset) {
    console.log(`Re-deriving fixtures from dataset ${existingDataset} (no run started).\n`)
    return {
      items: await fetchAllItems(existingDataset),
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
        'This script spends real Apify credits. Use --from-raw to rebuild the ' +
        'sanitized sample offline, --dataset <id> to re-fetch an existing ' +
        'dataset, or --force only if you genuinely intend to pay for another run.',
    )
  }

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
          `Re-derive fixtures for free with:\n` +
          `  pnpm tsx scripts/capture-fixture.ts --dataset ${run.defaultDatasetId}`,
      )
    }

    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
    run = await getRun(started.id)
    console.log(`  ${new Date().toISOString()}  status=${run.status}`)
  }

  console.log(`\nRun finished: ${run.status}`)

  return {
    items: await fetchAllItems(run.defaultDatasetId),
    runId: run.id,
    usageTotalUsd: run.usageTotalUsd,
    status: run.status,
    durationMs:
      run.startedAt && run.finishedAt
        ? new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()
        : null,
  }
}

async function main(): Promise<void> {
  const { items, runId, usageTotalUsd, status, durationMs } = await resolveItems()

  console.log(`Working with ${items.length} items.\n`)

  if (items.length === 0) {
    throw new Error(
      'The dataset is empty — nothing to learn from. Check the run log in the Apify ' +
        'console before spending again; the input filters may be too narrow.',
    )
  }

  mkdirSync(FIXTURES_DIR, { recursive: true })

  if (!process.argv.includes('--from-raw')) {
    writeFileSync(RAW_PATH, `${JSON.stringify(items, null, 2)}\n`, 'utf8')
    console.log(`Wrote ${items.length} raw items  -> ${RAW_PATH}  (gitignored)`)
  }

  const rawSample = items.slice(0, SAMPLE_SIZE) as Record<string, unknown>[]
  const sample = rawSample.map((item, index) => sanitizeItem(item, index))

  assertNoLeakage(sample, rawSample)
  console.log('Sanitization verified: no real name, email, phone, domain or LinkedIn survived.')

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
  console.log(`  ${'field'.padEnd(30)} ${'fill'.padEnd(6)} ${'type'.padEnd(8)} example`)
  for (const row of rows) {
    const pct = ((row.filled / items.length) * 100).toFixed(0)
    console.log(
      `  ${row.path.padEnd(30)} ${`${pct}%`.padEnd(6)} ${[...row.types]
        .join('|')
        .padEnd(8)} ${truncate(row.example)}`,
    )
  }

  console.log(`\nSemantic coverage (any matching field non-empty)`)
  console.log('-'.repeat(96))
  for (const bucket of SEMANTIC_BUCKETS) {
    const matching = rows.filter((row) => bucket.match.test(row.path))
    const covered = items.filter((item) => {
      if (!isPlainObject(item)) return false
      return matching.some((row) => {
        const value = row.path
          .split('.')
          .reduce<unknown>((acc, key) => (isPlainObject(acc) ? acc[key] : undefined), item)
        return (
          value !== null &&
          value !== undefined &&
          value !== '' &&
          !(Array.isArray(value) && value.length === 0)
        )
      })
    }).length

    console.log(
      `  ${bucket.label.padEnd(10)} ${`${((covered / items.length) * 100).toFixed(0)}%`.padStart(5)}  (${covered}/${items.length})  ` +
        `fields: ${matching.map((r) => r.path).join(', ') || 'none'}`,
    )
  }
}

main().catch((error: unknown) => {
  console.error(
    `\nFixture capture failed: ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exitCode = 1
})
