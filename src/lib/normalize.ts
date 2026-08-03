/**
 * Normalization + dedupe-key construction.
 *
 * Every function here is pure and total: junk in, `null` out, never a throw.
 * Scraped data is hostile — fields arrive as "N/A", "-", numbers, objects,
 * arrays, and free text in columns that promised URLs — so each function
 * coerces defensively rather than trusting its input's declared type.
 *
 * These keys back the partial unique indexes `leads_email_norm_uq` and
 * `leads_linkedin_slug_uq`. A false positive here silently merges two different
 * people, so every key errs toward `null` when it cannot be sure.
 *
 * Covered by `scripts/check-phase2.ts`.
 */

/** Placeholder values scrapers emit instead of an empty column. */
const JUNK_VALUES = new Set([
  '',
  '-',
  '--',
  'n/a',
  'n\\a',
  '#n/a',
  'na',
  'null',
  'nil',
  'none',
  'undefined',
  'unknown',
  'not available',
  'not found',
  'no email',
  'email_not_unlocked@domain.com',
])

/** Path segments that identify a LinkedIn page as an org, not a person. */
const LINKEDIN_NON_PERSON_SEGMENTS = new Set([
  'company',
  'school',
  'showcase',
  'groups',
  'jobs',
  'feed',
  'posts',
  'pulse',
  'learning',
  'events',
])

/**
 * Coerces an unknown scraped value to a trimmed, whitespace-collapsed string.
 * Returns null for junk, blanks, and anything that isn't a string or number.
 */
export function cleanText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') return null

  const collapsed = value.replace(/\s+/g, ' ').trim()
  if (!collapsed) return null
  if (JUNK_VALUES.has(collapsed.toLowerCase())) return null

  return collapsed
}

/** A hostname is only usable if it has a dot and an alphabetic TLD (so: not an IP). */
const HOSTNAME_RE =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/

/**
 * Lowercases and validates an email, returning null unless it has a plausible
 * shape. Deliberately stricter than RFC 5322: this value feeds a unique index,
 * so exotic-but-legal addresses are better rejected than mis-merged.
 */
export function normalizeEmail(value: unknown): string | null {
  const cleaned = cleanText(value)
  if (!cleaned) return null

  let email = cleaned.toLowerCase()

  // Strip the shapes emails arrive wrapped in: "mailto:x@y.com", "<x@y.com>",
  // and "Jane Doe <x@y.com>".
  email = email.replace(/^mailto:/, '')
  const angled = email.match(/<([^<>]+)>/)
  if (angled) email = angled[1]
  email = email.trim()

  // A space or a list separator means this cell holds something other than one
  // address; picking one of several would be a guess.
  if (/[\s,;]/.test(email)) return null

  const parts = email.split('@')
  if (parts.length !== 2) return null

  const [local, domain] = parts
  if (!local || local.length > 64) return null
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return null
  }
  // Characters that are legal only inside a quoted local part, which we reject.
  if (/["(),:;<>[\]\\]/.test(local)) return null

  if (!HOSTNAME_RE.test(domain)) return null

  return `${local}@${domain}`
}

/**
 * Extracts a bare registrable hostname from a URL, a hostname, or an email.
 *
 * Strips protocol, userinfo, `www.`, port, path, query and fragment:
 *   "https://www.Acme.co.uk:8080/about?x=1" -> "acme.co.uk"
 *   "jane@acme.com"                         -> "acme.com"
 *   "Acme Corporation"                      -> null
 *
 * Never call this on a free-text company name — a name with no dot returns null,
 * but "Acme.Inc" would produce a bogus domain. Company *names* must not be a
 * source for this field.
 */
export function domainFromUrlOrEmail(value: unknown): string | null {
  const cleaned = cleanText(value)
  if (!cleaned) return null

  let host = cleaned.toLowerCase()

  // Scheme, if any. Anything non-web (mailto:, tel:) is handled by the '@' and
  // validation steps below.
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  host = host.replace(/^mailto:/, '')

  // Authority only — drop path, query and fragment.
  host = host.split(/[/?#]/)[0]

  // Userinfo ("user:pass@host", or the local part of an email).
  const at = host.lastIndexOf('@')
  if (at !== -1) host = host.slice(at + 1)

  // Port.
  host = host.split(':')[0]

  // Fully-qualified trailing dot, then the www prefix.
  host = host.replace(/\.+$/, '')
  host = host.replace(/^www\./, '')

  if (!HOSTNAME_RE.test(host)) return null

  return host
}

/**
 * Extracts the profile slug from a LinkedIn personal profile URL.
 *
 * Handles protocol-less URLs, country subdomains (uk.linkedin.com), trailing
 * slashes, query strings, percent-encoding and mixed case. Returns null for
 * company/school pages, so an org URL can never dedupe against a person.
 */
export function linkedinSlug(value: unknown): string | null {
  const cleaned = cleanText(value)
  if (!cleaned) return null

  let input = cleaned.toLowerCase()
  input = input.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')

  let slug: string | null = null

  if (input.includes('linkedin.com')) {
    // Everything after the host, so uk./www./de. subdomains all work.
    const path = input.slice(input.indexOf('linkedin.com') + 'linkedin.com'.length)
    const segments = path.split(/[/?#]/).filter(Boolean)
    if (segments.length === 0) return null

    const [head, next] = segments
    if (LINKEDIN_NON_PERSON_SEGMENTS.has(head)) return null
    // Only /in/ is a person. /pub/ and bare paths are ambiguous, so skip them
    // rather than risk a wrong merge on a unique index.
    if (head !== 'in' || !next) return null
    slug = next
  } else if (/^\/?in\//.test(input)) {
    slug = input.replace(/^\//, '').split(/[/?#]/)[1] ?? null
  } else if (/^[a-z0-9\-_%]+$/.test(input)) {
    // A bare slug, as some actors return it.
    slug = input
  }

  if (!slug) return null

  try {
    slug = decodeURIComponent(slug)
  } catch {
    // Malformed percent-encoding: keep the raw form rather than dropping the lead.
  }

  slug = slug.trim().toLowerCase()

  if (!slug || /\s/.test(slug)) return null
  if (LINKEDIN_NON_PERSON_SEGMENTS.has(slug)) return null

  return slug
}

/**
 * Fallback dedupe key for leads with neither an email nor a LinkedIn URL.
 *
 * Requires BOTH a name and a company domain: "john smith" alone would collide
 * across unrelated companies. The domain (not the company *name*) is what makes
 * this safe.
 */
export function nameCompanyKey(
  fullName: unknown,
  companyDomain: unknown,
): string | null {
  const name = cleanText(fullName)
  const domain = domainFromUrlOrEmail(companyDomain)
  if (!name || !domain) return null

  const normalizedName = name
    .toLowerCase()
    // Drop punctuation ("Jane A. Doe" and "Jane A Doe" are the same person).
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!normalizedName) return null

  return `${normalizedName}|${domain}`
}

/** Splits a display name into first/last. Everything after the first token is the surname. */
export function splitName(full: unknown): {
  first: string | null
  last: string | null
} {
  const cleaned = cleanText(full)
  if (!cleaned) return { first: null, last: null }

  const tokens = cleaned.split(' ').filter(Boolean)
  if (tokens.length === 0) return { first: null, last: null }
  if (tokens.length === 1) return { first: tokens[0], last: null }

  return {
    first: tokens[0],
    last: tokens.slice(1).join(' '),
  }
}

export type DedupeKeyInput = {
  email?: unknown
  linkedin_url?: unknown
  full_name?: unknown
  company_domain?: unknown
}

export type DedupeKeys = {
  email_norm: string | null
  linkedin_slug: string | null
  name_company_key: string | null
}

/**
 * The three keys every mapped lead carries. Matching priority at merge time is
 * email > linkedin > name+domain (see `planBatch` in lib/ingest.ts).
 */
export function buildDedupeKeys(lead: DedupeKeyInput): DedupeKeys {
  return {
    email_norm: normalizeEmail(lead.email),
    linkedin_slug: linkedinSlug(lead.linkedin_url),
    name_company_key: nameCompanyKey(lead.full_name, lead.company_domain),
  }
}

/** True when a lead has at least one key, i.e. it can participate in dedupe. */
export function hasAnyDedupeKey(keys: DedupeKeys): boolean {
  return Boolean(keys.email_norm || keys.linkedin_slug || keys.name_company_key)
}

/** Joins city/state/country-ish parts into one display string. */
export function joinLocation(...parts: unknown[]): string | null {
  const seen = new Set<string>()
  const cleaned: string[] = []

  for (const part of parts) {
    const value = cleanText(part)
    if (!value) continue
    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    cleaned.push(value)
  }

  return cleaned.length ? cleaned.join(', ') : null
}
