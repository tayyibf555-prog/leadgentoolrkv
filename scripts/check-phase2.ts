/**
 * Phase 2 checks: normalization, pricing, the leads-finder mapper, and the
 * dedupe planner.
 *
 *   pnpm check
 *
 * No test framework by design — this is a plain script with assertions and a
 * pass/fail summary, so it runs anywhere `tsx` does and adds no dependency.
 * Exits 1 on any failure.
 *
 * Everything checked here is pure. Nothing touches the database or Apify, so it
 * works with an empty SUPABASE_SERVICE_ROLE_KEY.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  buildDedupeKeys,
  cleanText,
  domainFromUrlOrEmail,
  hasAnyDedupeKey,
  joinLocation,
  linkedinSlug,
  nameCompanyKey,
  normalizeEmail,
  splitName,
} from '../src/lib/normalize'
import {
  LEAD_LOOKUP_SELECT,
  MERGEABLE_COLUMNS,
  fillNullPatch,
  planBatch,
  type ExistingLeadRow,
} from '../src/lib/ingest'
import { getMapper } from '../src/lib/mappers'
import {
  ACTOR_IDS,
  actualCostFromItemCount,
  chargeCapUsd,
  estimateCost,
  estimateRunCost,
  unconfirmedSources,
} from '../src/lib/pricing'
import type { CanonicalLeadInsert } from '../src/types/domain'

// ---------------------------------------------------------------------------
// tiny assertion harness
// ---------------------------------------------------------------------------

let passed = 0
const failures: string[] = []

function ok(condition: boolean, name: string, detail?: string): void {
  if (condition) {
    passed += 1
    return
  }
  failures.push(detail ? `${name}\n      ${detail}` : name)
  console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`)
}

function eq(actual: unknown, expected: unknown, name: string): void {
  const same = Object.is(actual, expected)
  ok(same, name, same ? undefined : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

function approx(actual: number, expected: number, name: string): void {
  const same = Math.abs(actual - expected) < 1e-9
  ok(same, name, same ? undefined : `expected ${expected}, got ${actual}`)
}

function section(title: string): void {
  console.log(`\n${title}`)
  console.log('-'.repeat(Math.max(title.length, 40)))
}

// ---------------------------------------------------------------------------
// normalization
// ---------------------------------------------------------------------------

section('normalizeEmail')
eq(normalizeEmail('  Jane.Doe@Example.COM '), 'jane.doe@example.com', 'trims and lowercases')
eq(normalizeEmail('mailto:Bob@Acme.io'), 'bob@acme.io', 'strips mailto:')
eq(normalizeEmail('Jane Doe <jane@acme.io>'), 'jane@acme.io', 'extracts from angle brackets')
eq(normalizeEmail('not-an-email'), null, 'rejects a string with no @')
eq(normalizeEmail('a@b'), null, 'rejects a domain with no dot')
eq(normalizeEmail('a@@b.com'), null, 'rejects a double @')
eq(normalizeEmail('.lead@acme.io'), null, 'rejects a leading dot in the local part')
eq(normalizeEmail('a..b@acme.io'), null, 'rejects consecutive dots')
eq(normalizeEmail('one@a.com, two@b.com'), null, 'rejects a list of addresses')
eq(normalizeEmail('N/A'), null, 'rejects the N/A placeholder')
eq(normalizeEmail(''), null, 'rejects empty')
eq(normalizeEmail(null), null, 'rejects null')
eq(normalizeEmail(42), null, 'rejects a number')
eq(normalizeEmail('jane@acme.co.uk'), 'jane@acme.co.uk', 'keeps a multi-label TLD')

section('domainFromUrlOrEmail')
eq(domainFromUrlOrEmail('https://www.Acme.co.uk:8080/about?x=1'), 'acme.co.uk', 'strips scheme, www, port, path and query')
eq(domainFromUrlOrEmail('jane@acme.com'), 'acme.com', 'derives from an email')
eq(domainFromUrlOrEmail('acme.com'), 'acme.com', 'passes a bare domain through')
eq(domainFromUrlOrEmail('http://user:pass@acme.com/x'), 'acme.com', 'drops userinfo')
eq(domainFromUrlOrEmail('acme.com.'), 'acme.com', 'drops a fully-qualified trailing dot')
eq(domainFromUrlOrEmail('Acme Corporation'), null, 'rejects a company name')
eq(domainFromUrlOrEmail('http://localhost:3000'), null, 'rejects localhost')
eq(domainFromUrlOrEmail('192.168.0.1'), null, 'rejects an IP address')
eq(domainFromUrlOrEmail('-'), null, 'rejects a placeholder dash')
eq(domainFromUrlOrEmail('n/a'), null, 'rejects n/a')

section('linkedinSlug')
eq(linkedinSlug('https://www.linkedin.com/in/Jane-Doe-123/'), 'jane-doe-123', 'https + www + trailing slash')
eq(linkedinSlug('uk.linkedin.com/in/jane'), 'jane', 'country subdomain, no protocol')
eq(linkedinSlug('https://linkedin.com/in/jane?trk=abc&x=1'), 'jane', 'strips query params')
eq(linkedinSlug('HTTPS://WWW.LINKEDIN.COM/IN/JANE'), 'jane', 'uppercase input')
eq(linkedinSlug('/in/jane-doe'), 'jane-doe', 'bare /in/ path')
eq(linkedinSlug('jane-doe'), 'jane-doe', 'bare slug')
eq(linkedinSlug('https://www.linkedin.com/company/acme/'), null, 'rejects a company page')
eq(linkedinSlug('https://www.linkedin.com/school/oxford/'), null, 'rejects a school page')
eq(linkedinSlug('https://www.linkedin.com/'), null, 'rejects the bare host')
eq(linkedinSlug('https://twitter.com/jane'), null, 'rejects a non-LinkedIn URL')
eq(linkedinSlug('N/A'), null, 'rejects a placeholder')

section('names, keys and locations')
eq(splitName('Jane Doe').first, 'Jane', 'splitName first')
eq(splitName('Jane Doe').last, 'Doe', 'splitName last')
eq(splitName('Jane van der Berg').last, 'van der Berg', 'splitName keeps a multi-token surname')
eq(splitName('Cher').last, null, 'splitName single token has no surname')
eq(splitName('  ').first, null, 'splitName handles blanks')
eq(nameCompanyKey('Jane  Doe', 'https://www.acme.com/x'), 'jane doe|acme.com', 'nameCompanyKey normalizes both halves')
eq(nameCompanyKey('Jane A. Doe', 'acme.com'), 'jane a doe|acme.com', 'nameCompanyKey drops punctuation')
eq(nameCompanyKey('Jane Doe', null), null, 'nameCompanyKey needs a domain')
eq(nameCompanyKey(null, 'acme.com'), null, 'nameCompanyKey needs a name')
eq(nameCompanyKey('Jane Doe', 'Acme Corporation'), null, 'nameCompanyKey rejects a company name as the domain')
eq(joinLocation('Manchester', 'England', 'United Kingdom'), 'Manchester, England, United Kingdom', 'joinLocation joins parts')
eq(joinLocation('London', null, 'n/a'), 'London', 'joinLocation drops junk and blanks')
eq(joinLocation('London', 'london'), 'London', 'joinLocation de-duplicates case-insensitively')
eq(cleanText('  a   b  '), 'a b', 'cleanText collapses whitespace')

const keys = buildDedupeKeys({
  email: ' JANE@Acme.COM ',
  linkedin_url: 'https://www.linkedin.com/company/acme',
  full_name: 'Jane Doe',
  company_domain: 'www.acme.com',
})
eq(keys.email_norm, 'jane@acme.com', 'buildDedupeKeys normalizes the email')
eq(keys.linkedin_slug, null, 'buildDedupeKeys refuses a company LinkedIn page')
eq(keys.name_company_key, 'jane doe|acme.com', 'buildDedupeKeys builds the fallback key')
ok(hasAnyDedupeKey(keys), 'hasAnyDedupeKey is true when any key exists')

// ---------------------------------------------------------------------------
// pricing
// ---------------------------------------------------------------------------

section('pricing')
eq(ACTOR_IDS.leads_finder, 'code_crafter/leads-finder', 'leads_finder actor id')
eq(ACTOR_IDS.verify_email, 'michael.g/email-verifier-validator', 'verify_email actor id')
// 0.02 start + 25 x 0.002 = 0.07, x1.2 buffer = 0.084
approx(estimateRunCost('leads_finder', 25), 0.084, 'estimateRunCost applies the start fee and the 1.2x buffer')
approx(actualCostFromItemCount('leads_finder', 25), 0.07, 'actualCostFromItemCount excludes the buffer')
approx(estimateRunCost('verify_email', 1000), 1.2, 'estimateRunCost for a per-lead-only source')

const multi = estimateCost([
  { source: 'leads_finder', leadCount: 25 },
  { source: 'verify_email', leadCount: 25 },
])
approx(multi.raw, 0.095, 'estimateCost sums unbuffered subtotals')
approx(multi.total, 0.114, 'estimateCost applies the buffer to the total')
eq(multi.lines.length, 2, 'estimateCost keeps a per-source breakdown')
approx(estimateCost([{ source: 'leads_finder', leadCount: 25 }], { buffer: 1 }).total, 0.07, 'estimateCost honours a custom buffer')
// max(minimum 0.5, 0.084 x 1.5) -> the actor's published minimum wins here
approx(chargeCapUsd('leads_finder', 25) ?? 0, 0.5, 'chargeCapUsd clears the actor minimum')
eq(chargeCapUsd('verify_email', 25), undefined, 'chargeCapUsd is undefined for actors with no minimum')
ok(
  unconfirmedSources().length === 4,
  'four sources still need pricing confirmation in Phase 6',
  `got ${JSON.stringify(unconfirmedSources())}`,
)

// ---------------------------------------------------------------------------
// mapper
// ---------------------------------------------------------------------------

const mapper = getMapper('leads_finder')

const FIXTURES = resolve(process.cwd(), 'fixtures')
const RAW = resolve(FIXTURES, 'leads-finder.raw.local.json')
const SAMPLE = resolve(FIXTURES, 'leads-finder.sample.json')
const SYNTHETIC = resolve(FIXTURES, 'leads-finder.synthetic.json')

function readJson(path: string): unknown[] {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown[]
}

section('mapper — synthetic edge cases')
const synthetic = readJson(SYNTHETIC)
const mappedSynthetic = synthetic.map((item) => mapper.mapItem(item))

const [complete, camel, emailOnly, linkedinOnly, nameDomain, junky, companyPage, empty] =
  mappedSynthetic

ok(complete !== null, 'apollo-style item maps')
eq(complete?.full_name, 'Priya Raman', 'reads the person name')
eq(complete?.first_name, 'Priya', 'reads the first name')
eq(complete?.email_norm, 'priya.raman@northgatelabs.co.uk', 'lowercases the email into email_norm')
eq(complete?.linkedin_slug, 'priya-raman-8837', 'extracts the LinkedIn slug from a country subdomain')
eq(complete?.company_domain, 'northgatelabs.co.uk', 'derives the domain from the org website URL')
eq(complete?.company, 'Northgate Labs', 'reads the company name')
eq(complete?.title, 'Founder & CEO', 'reads the title')
eq(complete?.company_size, '42', 'coerces a numeric employee count')
eq(complete?.phone, '+44 161 555 0134', 'reads a phone out of an array of objects')
eq(complete?.location, 'Manchester, England, United Kingdom', 'joins city/state/country')
eq(complete?.kind, 'person', 'marks the lead as a person')
eq(complete?.source, 'leads_finder', 'stamps the source')
ok(complete?.source_payload !== null, 'keeps the raw payload')

eq(camel?.full_name, 'Tomas Nowak', 'builds a full name from camelCase first/last')
eq(camel?.title, 'Chief Executive Officer', 'reads a camelCase title')
eq(camel?.email_norm, 'tomas@meridiansaas.io', 'reads an email_address variant')
eq(camel?.linkedin_slug, 'tomas-nowak', 'reads a linkedinUrl variant')
eq(camel?.company_domain, 'meridiansaas.io', 'reads a bare website domain')
eq(camel?.location, 'Leeds, United Kingdom', 'falls back to a whole-location field')

eq(emailOnly?.company_domain, 'brightpathsoftware.com', 'falls back to the email domain')
eq(emailOnly?.name_company_key, null, 'no name means no fallback key')
eq(linkedinOnly?.linkedin_slug, 'dana-whitfield', 'maps a LinkedIn-only item')
eq(nameDomain?.full_name, 'Alan Voss', 'collapses double spaces in a name')
eq(nameDomain?.name_company_key, 'alan voss|voss-systems.com', 'builds the name+domain key')
eq(junky?.full_name, 'Rosa Delgado', 'keeps the name when other fields are junk')
eq(junky?.email, null, 'rejects an N/A email')
eq(junky?.company_domain, null, 'rejects a "not available" domain')
eq(junky?.title, null, 'rejects a whitespace-only title')
eq(companyPage, null, 'an org page with no person maps to null')
eq(empty, null, 'an empty item maps to null')

for (const lead of mappedSynthetic) {
  if (!lead) continue
  if (lead.email_norm) {
    ok(
      lead.email_norm === lead.email_norm.toLowerCase(),
      `email_norm is lowercase (${lead.email_norm})`,
    )
  }
}

section('mapper — real actor output')
const realPath = existsSync(RAW) ? RAW : existsSync(SAMPLE) ? SAMPLE : null

if (!realPath) {
  console.log('  SKIPPED — no captured fixture on disk.')
  console.log('  Neither fixtures/leads-finder.raw.local.json nor .sample.json exists, so the')
  console.log('  mapper has NOT been checked against real actor output. Capture one with:')
  console.log('      pnpm tsx scripts/capture-fixture.ts')
  console.log('  (blocked until the actor is approved in the Apify Console — see fixtures/README.md)')
} else {
  const items = readJson(realPath)
  console.log(`  using ${realPath.replace(process.cwd(), '.')} (${items.length} items)`)

  const mapped = items.map((item) => mapper.mapItem(item))
  const nonNull = mapped.filter((lead): lead is CanonicalLeadInsert => lead !== null)
  const rate = items.length ? nonNull.length / items.length : 0

  ok(
    rate >= 0.9,
    `at least 90% of real items map (${(rate * 100).toFixed(0)}%)`,
    `${nonNull.length}/${items.length} mapped`,
  )

  const keyless = nonNull.filter((lead) => !hasAnyDedupeKey(buildDedupeKeys(lead)))
  ok(
    keyless.length === 0,
    'every mapped item has at least one dedupe key',
    `${keyless.length} item(s) had none`,
  )

  const badCase = nonNull.filter(
    (lead) => lead.email_norm && lead.email_norm !== lead.email_norm.toLowerCase(),
  )
  ok(badCase.length === 0, 'every email_norm is lowercase', `${badCase.length} were not`)

  const withEmail = nonNull.filter((lead) => lead.email_norm).length
  const withLinkedin = nonNull.filter((lead) => lead.linkedin_slug).length
  const withDomain = nonNull.filter((lead) => lead.company_domain).length
  const withTitle = nonNull.filter((lead) => lead.title).length
  const pct = (n: number) => `${((n / Math.max(nonNull.length, 1)) * 100).toFixed(0)}%`
  console.log(
    `  coverage: email ${pct(withEmail)}, linkedin ${pct(withLinkedin)}, domain ${pct(withDomain)}, title ${pct(withTitle)}`,
  )
}

// ---------------------------------------------------------------------------
// dedupe planning
// ---------------------------------------------------------------------------

section('lead lookup select')
// LEAD_LOOKUP_SELECT has to be a string literal for supabase-js to type it, so
// it cannot be derived from MERGEABLE_COLUMNS. Guard the duplication instead.
const selectColumns = LEAD_LOOKUP_SELECT.split(',').map((column) => column.trim())
ok(selectColumns.includes('id'), 'select includes id')
for (const column of MERGEABLE_COLUMNS) {
  ok(selectColumns.includes(column), `select includes ${column}`)
}
eq(
  selectColumns.length,
  MERGEABLE_COLUMNS.length + 1,
  'select has no columns beyond id + the mergeable set',
)

section('planBatch')

function lead(partial: Partial<CanonicalLeadInsert>): CanonicalLeadInsert {
  return {
    first_name: null,
    last_name: null,
    full_name: null,
    title: null,
    email: null,
    phone: null,
    company: null,
    company_domain: null,
    company_size: null,
    industry: null,
    linkedin_url: null,
    location: null,
    kind: 'person',
    source: 'leads_finder',
    source_payload: { seed: true },
    email_norm: null,
    linkedin_slug: null,
    name_company_key: null,
    ...partial,
  }
}

function existing(partial: Partial<ExistingLeadRow> & { id: string }): ExistingLeadRow {
  return {
    first_name: null,
    last_name: null,
    full_name: null,
    title: null,
    email: null,
    phone: null,
    company: null,
    company_domain: null,
    company_size: null,
    industry: null,
    linkedin_url: null,
    location: null,
    email_norm: null,
    linkedin_slug: null,
    name_company_key: null,
    ...partial,
  }
}

// --- match priority -------------------------------------------------------
const byEmailRow = existing({ id: 'lead-email', email_norm: 'jane@acme.com' })
const bySlugRow = existing({ id: 'lead-slug', linkedin_slug: 'jane-doe' })
const byNameRow = existing({ id: 'lead-name', name_company_key: 'jane doe|acme.com' })

const priorityPlan = planBatch(
  [
    lead({
      email_norm: 'jane@acme.com',
      linkedin_slug: 'jane-doe',
      name_company_key: 'jane doe|acme.com',
    }),
  ],
  [byEmailRow, bySlugRow, byNameRow],
)
eq(priorityPlan.merges.length, 1, 'a matching item produces one merge')
eq(priorityPlan.merges[0]?.leadId, 'lead-email', 'email wins over linkedin and name+domain')
eq(priorityPlan.inserts.length, 0, 'a matching item produces no insert')

const linkedinPriority = planBatch(
  [lead({ linkedin_slug: 'jane-doe', name_company_key: 'jane doe|acme.com' })],
  [bySlugRow, byNameRow],
)
eq(linkedinPriority.merges[0]?.leadId, 'lead-slug', 'linkedin wins over name+domain')

const nameFallback = planBatch(
  [lead({ name_company_key: 'jane doe|acme.com' })],
  [byNameRow],
)
eq(nameFallback.merges[0]?.leadId, 'lead-name', 'name+domain matches when it is the only key')

// --- fill-null-only -------------------------------------------------------
const verified = existing({
  id: 'lead-1',
  email_norm: 'jane@acme.com',
  email: 'jane@acme.com',
  title: 'CEO',
  company: null,
  phone: null,
})

const mergePlan = planBatch(
  [
    lead({
      email_norm: 'jane@acme.com',
      email: 'someone.else@acme.com',
      title: 'Founder',
      company: 'Acme',
      phone: '+44 20 7946 0000',
    }),
  ],
  [verified],
)

const patch = mergePlan.merges[0]?.patch ?? {}
eq(patch.email, undefined, 'never overwrites an existing email')
eq(patch.title, undefined, 'never overwrites an existing title')
eq(patch.company, 'Acme', 'fills a null column')
eq(patch.phone, '+44 20 7946 0000', 'fills another null column')
ok(!('source_payload' in patch), 'source_payload is never part of a merge patch')
ok(!('source' in patch), 'source is never part of a merge patch')
ok(!('kind' in patch), 'kind is never part of a merge patch')

const emptyPatch = fillNullPatch(
  { title: 'CEO', company: 'Acme' },
  lead({ title: 'Founder', company: 'Acme Ltd' }),
)
eq(Object.keys(emptyPatch).length, 0, 'a fully-populated row yields an empty patch')

// --- same-batch collapse --------------------------------------------------
const collapse = planBatch(
  [
    lead({ email_norm: 'dup@acme.com', full_name: 'Dup One' }),
    lead({ email_norm: 'dup@acme.com', title: 'CTO' }),
  ],
  [],
)
eq(collapse.inserts.length, 1, 'two items with the same email produce one insert')
eq(collapse.inserts[0]?.itemIndexes.length, 2, 'both items point at that insert')
eq(collapse.inserts[0]?.row.title, 'CTO', 'the collapsed insert absorbs the second item’s fields')
eq(collapse.inserts[0]?.row.full_name, 'Dup One', 'and keeps the first item’s fields')

// --- keyless items --------------------------------------------------------
const keyless = planBatch([lead({ full_name: 'No Keys' }), lead({ full_name: 'Also None' })], [])
eq(keyless.inserts.length, 2, 'keyless items never collapse into each other')
eq(keyless.merges.length, 0, 'keyless items never merge')

// --- key learned mid-batch ------------------------------------------------
const learned = planBatch(
  [
    lead({ name_company_key: 'jane doe|acme.com', email_norm: 'jane@acme.com' }),
    lead({ email_norm: 'jane@acme.com', title: 'CTO' }),
  ],
  [existing({ id: 'lead-name-only', name_company_key: 'jane doe|acme.com' })],
)
eq(learned.merges.length, 1, 'both items resolve to the same existing lead')
eq(learned.merges[0]?.itemIndexes.length, 2, 'a key filled by the first item matches the second')

// ---------------------------------------------------------------------------
// summary
// ---------------------------------------------------------------------------

console.log(`\n${'='.repeat(48)}`)
if (failures.length === 0) {
  console.log(`PASS — ${passed} checks`)
  if (!realPath) {
    console.log('NOTE: the real-fixture section was skipped (see above).')
  }
} else {
  console.log(`FAIL — ${failures.length} of ${passed + failures.length} checks failed:`)
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exitCode = 1
}
