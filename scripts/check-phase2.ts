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
  STUCK_INGEST_MS,
  collidingKeyColumns,
  fillNullPatch,
  planBatch,
  resumeClaimFilter,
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

section('mapper — committed sample (exact expected values)')

// The sample is sanitized but structurally identical to real actor output, so
// these are exact — they pin the behaviours most likely to regress silently.
ok(existsSync(SAMPLE), 'fixtures/leads-finder.sample.json is committed', `missing: ${SAMPLE}`)

if (existsSync(SAMPLE)) {
  const sampleItems = readJson(SAMPLE)
  eq(sampleItems.length, 3, 'sample has 3 items')

  const s = sampleItems.map((item) => mapper.mapItem(item))
  const [s0, s1, s2] = s

  ok(s.every((lead) => lead !== null), 'every sample item maps')

  // --- item 0: title precedence + domain fallback from the email ------------
  // job_title is "Founder" while headline is "Founder At Northwind Talent";
  // the mapper must prefer job_title.
  eq(s0?.title, 'Founder', 'title comes from job_title, not headline')
  eq(s0?.full_name, 'Alex Doe', 'full_name')
  eq(s0?.first_name, 'Alex', 'first_name')
  eq(s0?.last_name, 'Doe', 'last_name')
  eq(s0?.email, 'alex.doe@northwind-talent.co.uk', 'email')
  eq(s0?.email_norm, 'alex.doe@northwind-talent.co.uk', 'email_norm is lowercase')
  eq(s0?.linkedin_slug, 'alex-doe-1', 'linkedin_slug from the person linkedin field')
  eq(s0?.company, 'Northwind Talent', 'company from company_name')
  // company_domain AND company_website are both null on this item, so the
  // domain has to come from the email — the fallback path.
  eq(s0?.company_domain, 'northwind-talent.co.uk', 'company_domain falls back to the email domain')
  eq(s0?.name_company_key, 'alex doe|northwind-talent.co.uk', 'name_company_key')
  eq(s0?.location, 'London, England, United Kingdom', 'location joins city/state/country')
  eq(s0?.kind, 'person', 'kind')
  eq(s0?.source, 'leads_finder', 'source')

  // --- company_size: the actor emits a NUMBER, the column is text -----------
  eq(s0?.company_size, '2', 'company_size 2 (number) coerces to "2" (string)')
  eq(typeof s0?.company_size, 'string', 'company_size is a string')
  eq(s2?.company_size, '38', 'company_size 38 coerces to "38"')

  // --- item 1: domain from the explicit field, partial location ------------
  eq(s1?.company_domain, 'brightfold.ai', 'company_domain from company_domain field')
  eq(s1?.company, 'Brightfold', 'company name is NOT the person name')
  eq(s1?.location, 'United Kingdom', 'location with only country present')
  eq(s1?.linkedin_slug, 'jordan-roe-2', 'linkedin_slug')

  // --- item 2 --------------------------------------------------------------
  eq(s2?.title, 'Chief Executive Officer', 'title')
  eq(s2?.company_domain, 'cobaltyard.io', 'company_domain')
  eq(s2?.location, 'Wilton, England, United Kingdom', 'location')

  // company_linkedin is a /company/ URL on every item and must never become a
  // person's dedupe key.
  const companySlugs = ['northwind-talent', 'brightfold', 'cobalt-yard']
  for (const [index, lead] of s.entries()) {
    ok(
      !companySlugs.includes(String(lead?.linkedin_slug)),
      `sample item ${index}: company LinkedIn page did not become the person slug`,
    )
  }
}

section('mapper — real actor output')

// A missing fixture is a FAILURE, not a skip: without it the mapper is
// unverified against anything the actor actually emits.
const realPath = existsSync(RAW) ? RAW : existsSync(SAMPLE) ? SAMPLE : null
ok(
  realPath !== null,
  'a captured fixture is present (raw.local.json or sample.json)',
  'run: pnpm tsx scripts/capture-fixture.ts',
)

if (realPath) {
  const items = readJson(realPath)
  console.log(`  using ${realPath.replace(process.cwd(), '.')} (${items.length} items)`)
  if (!existsSync(RAW)) {
    console.log('  NOTE: raw fixture absent, checking against the 3-item sanitized sample only.')
  }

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

  const badSize = nonNull.filter(
    (lead) => lead.company_size !== null && typeof lead.company_size !== 'string',
  )
  ok(badSize.length === 0, 'every company_size is a string', `${badSize.length} were not`)

  // A real batch must be plannable without self-conflicting.
  const plan = planBatch(nonNull, [])
  for (const column of ['email_norm', 'linkedin_slug'] as const) {
    const values = plan.inserts
      .map((insert) => insert.row[column])
      .filter((value): value is string => typeof value === 'string')
    ok(
      new Set(values).size === values.length,
      `planning the real fixture yields no duplicate ${column} across inserts`,
    )
  }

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
// regressions — each reproduces a bug found in review
// ---------------------------------------------------------------------------

section('regression: two pending inserts must never share a unique key')

// A donated key used to be rebound to the receiving target even though another
// pending insert still owned it. The multi-row insert then hit 23505, and the
// row-by-row retry merged two DIFFERENT PEOPLE into one lead.
const donation = planBatch(
  [
    lead({ email_norm: 'e1@a.com', email: 'e1@a.com', full_name: 'Person One' }),
    lead({
      linkedin_slug: 'shared-slug',
      linkedin_url: 'https://linkedin.com/in/shared-slug',
      full_name: 'Person Two',
    }),
    lead({
      email_norm: 'e1@a.com',
      linkedin_slug: 'shared-slug',
      linkedin_url: 'https://linkedin.com/in/shared-slug',
    }),
  ],
  [],
)

const donatedSlugs = donation.inserts
  .map((insert) => insert.row.linkedin_slug)
  .filter((value): value is string => typeof value === 'string')

eq(donation.inserts.length, 2, 'three items produce two inserts')
ok(
  new Set(donatedSlugs).size === donatedSlugs.length,
  'no duplicate linkedin_slug across pending inserts',
  JSON.stringify(donatedSlugs),
)
eq(donation.inserts[0]?.row.linkedin_slug, null, 'the email-matched insert does not steal the slug')
eq(donation.inserts[1]?.row.linkedin_slug, 'shared-slug', 'the original slug owner keeps it')
eq(
  donation.inserts[0]?.row.linkedin_url,
  null,
  'linkedin_url is dropped with the slug, never left pointing at another person',
)

// Same shape, colliding on email instead.
const donationEmail = planBatch(
  [
    lead({ linkedin_slug: 's1', linkedin_url: 'https://linkedin.com/in/s1' }),
    lead({ email_norm: 'shared@a.com', email: 'shared@a.com' }),
    lead({
      linkedin_slug: 's1',
      linkedin_url: 'https://linkedin.com/in/s1',
      email_norm: 'shared@a.com',
      email: 'shared@a.com',
    }),
  ],
  [],
)
const donatedEmails = donationEmail.inserts
  .map((insert) => insert.row.email_norm)
  .filter((value): value is string => typeof value === 'string')
ok(
  new Set(donatedEmails).size === donatedEmails.length,
  'no duplicate email_norm across pending inserts',
  JSON.stringify(donatedEmails),
)

section('regression: cross-key hijack')

// Item 0 matches lead A by email and also carries lead B's LinkedIn slug.
// Rebinding that slug to A used to route B's later slug-only item into A.
const leadA = existing({ id: 'lead-A', email_norm: 'jane@acme.com', email: 'jane@acme.com' })
const leadB = existing({
  id: 'lead-B',
  linkedin_slug: 'jane-doe',
  linkedin_url: 'https://linkedin.com/in/jane-doe',
})

const crossKey = planBatch(
  [
    lead({
      email_norm: 'jane@acme.com',
      linkedin_slug: 'jane-doe',
      linkedin_url: 'https://linkedin.com/in/jane-doe',
      title: 'CTO',
    }),
    lead({ linkedin_slug: 'jane-doe', title: 'Later Item', company: 'B Corp' }),
  ],
  [leadA, leadB],
)

const mergeA = crossKey.merges.find((merge) => merge.leadId === 'lead-A')
const mergeB = crossKey.merges.find((merge) => merge.leadId === 'lead-B')

ok(!mergeA?.itemIndexes.includes(1), "item 1 (B's slug) is not routed to lead A")
ok(mergeB?.itemIndexes.includes(1) === true, 'item 1 is routed to lead B, its real owner')
ok(
  !('linkedin_slug' in (mergeA?.patch ?? {})),
  "lead A's patch does not carry lead B's linkedin_slug",
)
ok(
  !('linkedin_url' in (mergeA?.patch ?? {})),
  "lead A's patch does not carry lead B's linkedin_url either",
)
eq(mergeA?.patch.title, 'CTO', 'lead A still receives the non-conflicting columns')

section('regression: 23505 retry keeps email and email_norm atomic')

// Stripping every key column on a conflict wrote `email` without `email_norm`,
// producing a lead that could never be deduped again.
const linkedinCollision = collidingKeyColumns({
  code: '23505',
  message:
    'duplicate key value violates unique constraint "leads_linkedin_slug_uq"',
  details: null,
  hint: null,
})
ok(
  linkedinCollision.includes('linkedin_slug') && linkedinCollision.includes('linkedin_url'),
  'a linkedin collision drops the slug and its url',
)
ok(
  !linkedinCollision.includes('email_norm') && !linkedinCollision.includes('email'),
  'a linkedin collision leaves email untouched',
)

const emailCollision = collidingKeyColumns({
  code: '23505',
  message: 'duplicate key value violates unique constraint "leads_email_norm_uq"',
  details: null,
  hint: null,
})
ok(
  emailCollision.includes('email_norm') && emailCollision.includes('email'),
  'an email collision drops email_norm AND email together',
)
ok(!emailCollision.includes('linkedin_slug'), 'an email collision leaves linkedin untouched')

const unknownCollision = collidingKeyColumns({
  code: '23505',
  message: 'duplicate key value violates unique constraint "something_else"',
  details: null,
  hint: null,
})
for (const column of ['email_norm', 'email', 'linkedin_slug', 'linkedin_url'] as const) {
  ok(unknownCollision.includes(column), `an unrecognised constraint drops ${column} defensively`)
}

// The property that actually matters, whatever the constraint.
for (const columns of [linkedinCollision, emailCollision, unknownCollision]) {
  const patch: Record<string, unknown> = {
    email: 'jane@acme.com',
    email_norm: 'jane@acme.com',
    linkedin_url: 'https://linkedin.com/in/jane',
    linkedin_slug: 'jane',
    title: 'CTO',
  }
  for (const column of columns) delete patch[column]
  ok(
    ('email' in patch) === ('email_norm' in patch),
    'email and email_norm are always written together or not at all',
  )
  ok(
    ('linkedin_url' in patch) === ('linkedin_slug' in patch),
    'linkedin_url and linkedin_slug are always written together or not at all',
  )
}

section('regression: stalled-ingest takeover is exclusive')

// `status IN ('ingesting','ingest_failed')` alone matches a healthy in-flight
// ingestion, so every caller "claims" it and the dataset is ingested twice.
const now = Date.parse('2026-08-03T12:00:00.000Z')
const filter = resumeClaimFilter(now)
ok(filter.includes('status.eq.ingest_failed'), 'a failed ingest can always be taken over')
ok(filter.includes('updated_at.lt.'), 'an ingesting run is only taken over when stale')
eq(
  filter,
  `status.eq.ingest_failed,updated_at.lt.${new Date(now - STUCK_INGEST_MS).toISOString()}`,
  'the cutoff is exactly STUCK_INGEST_MS in the past',
)
eq(STUCK_INGEST_MS, 5 * 60_000, 'the stale threshold is five minutes')

section('regression: every item is accounted for')

// leadsNew counts ROWS while leadsMerged counts ITEMS, so the two must be
// reconciled explicitly or items vanish from the totals.
const accounting = planBatch(
  [
    lead({ email_norm: 'd@a.com' }),
    lead({ email_norm: 'd@a.com' }),
    lead({ email_norm: 'd@a.com' }),
  ],
  [],
)
eq(accounting.inserts.length, 1, 'three identical new items collapse to one insert')
const plannedNew = accounting.inserts.length
const plannedMerged =
  accounting.inserts.reduce((sum, insert) => sum + insert.itemIndexes.length - 1, 0) +
  accounting.merges.reduce((sum, merge) => sum + merge.itemIndexes.length, 0)
eq(plannedNew + plannedMerged, 3, 'new + merged accounts for all three items')

const accountingExisting = planBatch(
  [lead({ email_norm: 'd@a.com' }), lead({ email_norm: 'd@a.com' })],
  [existing({ id: 'x', email_norm: 'd@a.com' })],
)
eq(
  accountingExisting.merges.reduce((sum, merge) => sum + merge.itemIndexes.length, 0),
  2,
  'both items merging into one existing lead are counted individually',
)

// ---------------------------------------------------------------------------
// summary
// ---------------------------------------------------------------------------

console.log(`\n${'='.repeat(48)}`)
if (failures.length === 0) {
  console.log(`PASS — ${passed} checks`)
} else {
  console.log(`FAIL — ${failures.length} of ${passed + failures.length} checks failed:`)
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exitCode = 1
}
