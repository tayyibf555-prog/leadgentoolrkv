/**
 * Mapper for `code_crafter/leads-finder` (the B2B contact-database source).
 *
 * ## On field names
 *
 * The actor publishes no output schema, and its README describes fields
 * semantically ("verified work emails, LinkedIn profile links, company
 * domain/website") without naming the JSON keys. Rather than guess one spelling
 * and break on drift, every field resolves through an ordered candidate list in
 * FIELD_CANDIDATES below: the first candidate present and non-junk wins.
 *
 * The ordering leads with Apollo-style snake_case, because the actor bills
 * itself as an Apollo alternative and its *input* schema uses exactly that
 * vocabulary (`contact_job_title`, `company_domain`, `email_status:
 * validated`), which is strong evidence the output follows suit. Generic and
 * camelCase spellings follow as fallbacks.
 *
 * Confirming against real output is a two-minute job once a run has completed:
 * `pnpm tsx scripts/capture-fixture.ts` prints a full field inventory, and
 * `pnpm check` reports the mapper's coverage over the captured fixture. Add any
 * unlisted key to the relevant candidate list and bump MAPPER_VERSION.
 *
 * Raw payloads are archived on `lead_sources.source_payload` for exactly this
 * reason: a mapper fix can be replayed over history without re-scraping.
 */

import {
  buildDedupeKeys,
  cleanText,
  domainFromUrlOrEmail,
  joinLocation,
  linkedinSlug,
  normalizeEmail,
  splitName,
} from '@/lib/normalize'
import type { CanonicalLeadInsert } from '@/types/domain'
import type { Json } from '@/types/db'

/** Bump whenever the mapping changes, so `runs` records which version produced its leads. */
export const LEADS_FINDER_MAPPER_VERSION = 1

const FIELD_CANDIDATES = {
  email: [
    'email',
    'work_email',
    'business_email',
    'email_address',
    'contact_email',
    'primary_email',
    'personal_email',
    'emails',
  ],
  fullName: ['name', 'full_name', 'fullName', 'contact_name', 'person_name'],
  firstName: ['first_name', 'firstName', 'given_name'],
  lastName: ['last_name', 'lastName', 'family_name', 'surname'],
  title: [
    'title',
    'job_title',
    'jobTitle',
    'headline',
    'position',
    'current_title',
    'contact_job_title',
  ],
  company: [
    'organization_name',
    'company_name',
    'companyName',
    'company',
    'employer',
    'account_name',
    'organization.name',
  ],
  /**
   * Domain-ish and website-ish fields ONLY. A company *name* must never reach
   * `domainFromUrlOrEmail` — "Acme.Inc" would yield a plausible-looking but
   * entirely fabricated domain, and company_domain feeds a dedupe key.
   */
  companyDomain: [
    'company_domain',
    'domain',
    'primary_domain',
    'organization_domain',
    'company_website',
    'website_url',
    'website',
    'company_url',
    'organization_website_url',
    'organization.primary_domain',
    'organization.domain',
    'organization.website_url',
    'organization.website',
  ],
  linkedin: [
    'linkedin_url',
    'linkedinUrl',
    'linkedin',
    'linkedin_profile',
    'linkedin_profile_url',
    'person_linkedin_url',
    'contact_linkedin_url',
    'profile_url',
  ],
  phone: [
    'phone',
    'phone_number',
    'mobile',
    'mobile_number',
    'mobile_phone',
    'direct_phone',
    'sanitized_phone',
    'work_direct_phone',
    'phone_numbers',
  ],
  companySize: [
    'company_size',
    'organization_size',
    'employee_count',
    'num_employees',
    'estimated_num_employees',
    'headcount',
    'size',
    'organization.estimated_num_employees',
  ],
  industry: [
    'industry',
    'company_industry',
    'organization_industry',
    'organization.industry',
  ],
  city: ['city', 'contact_city', 'location_city', 'organization.city'],
  state: ['state', 'region', 'contact_state', 'organization.state'],
  country: ['country', 'contact_country', 'organization.country'],
  /** Used only when no city/state/country parts are present. */
  location: ['location', 'contact_location', 'formatted_address', 'address'],
} as const

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads a possibly-dotted path, returning undefined rather than throwing. */
function readPath(raw: Record<string, unknown>, path: string): unknown {
  if (!path.includes('.')) return raw[path]

  return path.split('.').reduce<unknown>((acc, key) => {
    return isPlainObject(acc) ? acc[key] : undefined
  }, raw)
}

/**
 * First candidate that yields a usable scalar.
 *
 * Arrays collapse to their first usable entry (actors return `phone_numbers`
 * and sometimes `emails` as lists), and objects are skipped — a nested object
 * must be addressed explicitly with a dotted path, never stringified.
 */
function pick(
  raw: Record<string, unknown>,
  candidates: readonly string[],
): string | null {
  for (const path of candidates) {
    const value = readPath(raw, path)
    if (value === undefined || value === null) continue

    if (Array.isArray(value)) {
      for (const entry of value) {
        const cleaned = cleanText(
          isPlainObject(entry)
            ? // Lists of objects: {number: '+44…'} / {email: 'x@y.com'}
              (entry.number ?? entry.value ?? entry.email ?? entry.raw_number)
            : entry,
        )
        if (cleaned) return cleaned
      }
      continue
    }

    if (isPlainObject(value)) continue

    const cleaned = cleanText(value)
    if (cleaned) return cleaned
  }

  return null
}

/** Like `pick`, but keeps trying candidates until one parses as a real domain. */
function pickDomain(
  raw: Record<string, unknown>,
  candidates: readonly string[],
): string | null {
  for (const path of candidates) {
    const value = readPath(raw, path)
    if (value === undefined || value === null || isPlainObject(value)) continue

    const domain = domainFromUrlOrEmail(Array.isArray(value) ? value[0] : value)
    if (domain) return domain
  }
  return null
}

/** Like `pick`, but keeps trying until one parses as a personal LinkedIn slug. */
function pickLinkedin(
  raw: Record<string, unknown>,
  candidates: readonly string[],
): { url: string; slug: string } | null {
  for (const path of candidates) {
    const value = readPath(raw, path)
    if (value === undefined || value === null || isPlainObject(value)) continue

    const raw_ = cleanText(Array.isArray(value) ? value[0] : value)
    if (!raw_) continue

    // Rejects /company/ pages, so an org URL can never become a person's key.
    const slug = linkedinSlug(raw_)
    if (slug) return { url: raw_, slug }
  }
  return null
}

/** Like `pick`, but keeps trying until one parses as a valid email. */
function pickEmail(
  raw: Record<string, unknown>,
  candidates: readonly string[],
): { email: string; norm: string } | null {
  for (const path of candidates) {
    const value = readPath(raw, path)
    if (value === undefined || value === null) continue

    const values = Array.isArray(value) ? value : [value]
    for (const entry of values) {
      const candidate = isPlainObject(entry)
        ? (entry.email ?? entry.value ?? entry.address)
        : entry
      const norm = normalizeEmail(candidate)
      if (norm) return { email: norm, norm }
    }
  }
  return null
}

/**
 * Maps one raw dataset item to a canonical lead.
 *
 * Returns null when the item identifies nobody — no name, no email, no LinkedIn.
 * Such rows are counted as skipped rather than stored: they cannot be deduped,
 * contacted, or verified, so they are noise in the grid.
 */
export function mapLeadsFinderItem(raw: unknown): CanonicalLeadInsert | null {
  if (!isPlainObject(raw)) return null

  const emailMatch = pickEmail(raw, FIELD_CANDIDATES.email)
  const linkedin = pickLinkedin(raw, FIELD_CANDIDATES.linkedin)

  const explicitFirst = pick(raw, FIELD_CANDIDATES.firstName)
  const explicitLast = pick(raw, FIELD_CANDIDATES.lastName)
  const explicitFull = pick(raw, FIELD_CANDIDATES.fullName)

  const fullName =
    explicitFull ??
    (explicitFirst || explicitLast
      ? [explicitFirst, explicitLast].filter(Boolean).join(' ')
      : null)

  // Derive whichever half is missing rather than losing it.
  const derived = splitName(fullName)
  const firstName = explicitFirst ?? derived.first
  const lastName = explicitLast ?? derived.last

  if (!fullName && !emailMatch && !linkedin) return null

  // Company domain never comes from the company *name* — only from domain/URL
  // fields, and failing those, the email's own domain.
  const companyDomain =
    pickDomain(raw, FIELD_CANDIDATES.companyDomain) ??
    domainFromUrlOrEmail(emailMatch?.email)

  const location =
    joinLocation(
      pick(raw, FIELD_CANDIDATES.city),
      pick(raw, FIELD_CANDIDATES.state),
      pick(raw, FIELD_CANDIDATES.country),
    ) ?? pick(raw, FIELD_CANDIDATES.location)

  const lead = {
    first_name: firstName,
    last_name: lastName,
    full_name: fullName,
    title: pick(raw, FIELD_CANDIDATES.title),
    email: emailMatch?.email ?? null,
    phone: pick(raw, FIELD_CANDIDATES.phone),
    company: pick(raw, FIELD_CANDIDATES.company),
    company_domain: companyDomain,
    company_size: pick(raw, FIELD_CANDIDATES.companySize),
    industry: pick(raw, FIELD_CANDIDATES.industry),
    linkedin_url: linkedin?.url ?? null,
    location,
    kind: 'person',
    source: 'leads_finder',
    source_payload: raw as Json,
  } satisfies Omit<
    CanonicalLeadInsert,
    'email_norm' | 'linkedin_slug' | 'name_company_key'
  >

  return {
    ...lead,
    ...buildDedupeKeys({
      email: lead.email,
      linkedin_url: lead.linkedin_url,
      full_name: lead.full_name,
      company_domain: lead.company_domain,
    }),
  }
}
