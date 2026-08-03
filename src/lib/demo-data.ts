/**
 * Deterministic demo data.
 *
 * Until `SUPABASE_SERVICE_ROLE_KEY` is populated and real users exist, every
 * browser-side read runs as the anon role under RLS and comes back empty. Each
 * data surface therefore queries Supabase first and falls back to this module
 * when the query errors *or* returns zero rows — always labelled on screen with
 * the amber "Sample data" chip so nobody mistakes it for live data.
 *
 * Rules this file follows so the fallback is safe:
 *   - no dependencies beyond the generated DB types
 *   - no `Math.random()`, no `Date.now()` at module scope: the generator is a
 *     seeded PRNG called lazily, so the same input always yields the same rows
 *     and there is no server/client hydration mismatch
 */

import type { Tables } from '@/types/db'

/** A row of the `leads` table — the exact shape the real query returns. */
export type LeadRow = Tables<'leads'>

export type DemoActivity = {
  id: string
  title: string
  segment: string
  status: 'ingested' | 'running' | 'succeeded' | 'failed' | 'starting'
  leads: number | null
  cost: number | null
  /** Minutes before "now"; resolved to a timestamp when the list is built. */
  minutesAgo: number
}

/** Fixed seed: the sample set is byte-identical on every render, in every tab. */
const SEED = 0x1ead6e5

function mulberry32(seed: number) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// --- name + company pools ---------------------------------------------------

const FIRST_NAMES = [
  'James', 'Sarah', 'Tom', 'Priya', 'Daniel', 'Emma', 'Oliver', 'Hannah',
  'Rachel', 'Adam', 'Sophie', 'Marcus', 'Chloe', 'Ben', 'Aisha', 'Nathan',
  'Laura', 'Josh', 'Georgia', 'Ravi', 'Ellie', 'Callum', 'Nadia', 'Simon',
  'Freya', 'Owen', 'Amara', 'Lewis', 'Isabel', 'Craig', 'Zara', 'Duncan',
  'Molly', 'Yusuf', 'Bethany', 'Alistair', 'Nicole', 'Harun', 'Katie', 'Paul',
]

const LAST_NAMES = [
  'Whitfield', 'Ahmed', 'Bennett', 'Carrington', 'Doyle', 'Ellison', 'Fraser',
  'Gill', 'Hargreaves', 'Iqbal', 'Jennings', 'Kaur', 'Lindsay', 'Mortimer',
  'Nolan', 'Okafor', 'Pemberton', 'Quinn', 'Rashid', 'Sinclair', 'Thornton',
  'Underwood', 'Vaughan', 'Wainwright', 'Yates', 'Ziegler', 'Brookes',
  'Callaghan', 'Dunlop', 'Everett', 'Fitzgerald', 'Greaves', 'Hollis',
  'Ingram', 'Jarvis', 'Kirkpatrick', 'Latham', 'Mansfield', 'Norrington',
  'Ortega',
]

/** UK B2B SaaS companies (the leads_finder / linkedin_search cohort). */
const SAAS_COMPANIES: Array<[name: string, domain: string]> = [
  ['Northwind Analytics', 'northwindanalytics.io'],
  ['Trellis Software', 'trellis.software'],
  ['Kindling Labs', 'kindlinglabs.com'],
  ['Beacon Ledger', 'beaconledger.co.uk'],
  ['Havenstack', 'havenstack.io'],
  ['Poppy Rail', 'poppyrail.com'],
  ['Cobalt & Finch', 'cobaltfinch.co.uk'],
  ['Rowan Data', 'rowandata.ai'],
  ['Meridian Payroll', 'meridianpayroll.co.uk'],
  ['Fathom Retail', 'fathomretail.com'],
  ['Signal Harbour', 'signalharbour.io'],
  ['Quarry Systems', 'quarrysystems.com'],
  ['Lantern Health Tech', 'lanternhealthtech.co.uk'],
  ['Ashgrove Digital', 'ashgrovedigital.com'],
  ['Verity Compliance', 'veritycompliance.io'],
  ['Bramble Logistics', 'bramblelogistics.co.uk'],
  ['Orbit Fieldwork', 'orbitfieldwork.com'],
  ['Clearwater Billing', 'clearwaterbilling.io'],
  ['Foundry Ninety', 'foundry90.com'],
  ['Tessellate', 'tessellate.ai'],
  ['Peregrine Insure', 'peregrineinsure.co.uk'],
  ['Marlow Grid', 'marlowgrid.com'],
  ['Hedgerow CRM', 'hedgerowcrm.io'],
  ['Saltmarsh Studio', 'saltmarsh.studio'],
  ['Ironbridge Fintech', 'ironbridgefintech.com'],
  ['Kestrel Logistics Cloud', 'kestrelcloud.co.uk'],
  ['Dovetail Recruit', 'dovetailrecruit.com'],
  ['Anvil Procurement', 'anvilprocurement.io'],
  ['Lumen Facilities', 'lumenfacilities.co.uk'],
  ['Barleyfield Foods Tech', 'barleyfieldtech.com'],
  ['Stonecrop Energy', 'stonecropenergy.io'],
  ['Wrenfield Legal', 'wrenfieldlegal.co.uk'],
  ['Nimbus Fleet', 'nimbusfleet.com'],
  ['Ardent Property Tech', 'ardentproptech.co.uk'],
  ['Cairn Observability', 'cairnobs.io'],
  ['Redshank Media Tools', 'redshank.tools'],
  ['Waypoint Learning', 'waypointlearning.com'],
  ['Fernhill Bio', 'fernhillbio.co.uk'],
  ['Junction Nine', 'junction9.io'],
  ['Palisade Security', 'palisadesecurity.com'],
  ['Thistle Commerce', 'thistlecommerce.co.uk'],
  ['Osprey Underwriting', 'ospreyuw.com'],
  ['Copperfield Studios', 'copperfieldstudios.io'],
  ['Halyard Marine Software', 'halyardmarine.co.uk'],
  ['Bellweather Insights', 'bellweatherinsights.com'],
  ['Sable Route', 'sableroute.io'],
  ['Greywing Consulting Tech', 'greywing.co.uk'],
  ['Larkspur Events', 'larkspurevents.com'],
  ['Tidewell Water Data', 'tidewell.io'],
  ['Everforge', 'everforge.com'],
  ['Mosswood HR', 'mosswoodhr.co.uk'],
  ['Pinnacle Freight AI', 'pinnaclefreight.ai'],
  ['Curlew Care Systems', 'curlewcare.co.uk'],
  ['Brightsummit', 'brightsummit.io'],
  ['Aldergate Trading', 'aldergatetrading.com'],
  ['Hollowbrook Labs', 'hollowbrooklabs.io'],
]

const SAAS_TITLES = [
  'Founder', 'Founder & CEO', 'Co-Founder', 'CEO', 'CTO', 'Head of Growth',
  'Head of Revenue Operations', 'VP Sales', 'Commercial Director',
  'Managing Director', 'Chief of Staff', 'Head of Marketing',
]

const SAAS_INDUSTRIES = [
  'Computer Software', 'SaaS', 'Information Technology', 'Financial Software',
  'Marketing Technology', 'Logistics Software',
]

const SAAS_LOCATIONS = [
  'London, UK', 'Manchester, UK', 'Bristol, UK', 'Edinburgh, UK', 'Leeds, UK',
  'Cambridge, UK', 'Brighton, UK', 'Reading, UK', 'Birmingham, UK',
  'Glasgow, UK', 'Oxford, UK', 'Sheffield, UK',
]

const COMPANY_SIZES = ['1-10', '11-50', '51-200', '201-500']

/** Manchester dental practices (the google_places / instagram cohort). */
const DENTAL_PRACTICES: Array<[name: string, domain: string]> = [
  ['Didsbury Smile Studio', 'didsburysmilestudio.co.uk'],
  ['Chorlton Dental Practice', 'chorltondental.co.uk'],
  ['Altrincham Dental Care', 'altrinchamdentalcare.co.uk'],
  ['Northern Quarter Dental', 'nqdental.co.uk'],
  ['Prestwich Family Dentistry', 'prestwichfamilydental.co.uk'],
  ['Sale Orthodontics & Dental', 'saleortho.co.uk'],
  ['Whitefield Dental Surgery', 'whitefielddental.co.uk'],
  ['Deansgate Dental Lounge', 'deansgatedentallounge.co.uk'],
  ['Stockport Smile Clinic', 'stockportsmileclinic.co.uk'],
  ['Urmston Dental Practice', 'urmstondental.co.uk'],
  ['Salford Quays Dental', 'salfordquaysdental.co.uk'],
  ['Heaton Moor Dental Care', 'heatonmoordental.co.uk'],
  ['Bramhall Dental Studio', 'bramhalldentalstudio.co.uk'],
  ['Withington Dental Centre', 'withingtondental.co.uk'],
  ['Ancoats Dental Co.', 'ancoatsdental.co.uk'],
  ['Monton Village Dental', 'montonvillagedental.co.uk'],
  ['Cheadle Hulme Dental', 'cheadlehulmedental.co.uk'],
  ['Levenshulme Dental Practice', 'levenshulmedental.co.uk'],
  ['Worsley Dental & Implants', 'worsleydental.co.uk'],
  ['Media City Dental', 'mediacitydental.co.uk'],
  ['Swinton Smile Centre', 'swintonsmilecentre.co.uk'],
  ['Timperley Dental Care', 'timperleydentalcare.co.uk'],
  ['Rusholme Dental Surgery', 'rusholmedental.co.uk'],
  ['Marple Bridge Dental', 'marplebridgedental.co.uk'],
]

const DENTAL_TITLES = [
  'Practice Owner', 'Principal Dentist', 'Practice Manager',
  'Clinical Director', 'Lead Dentist', 'Owner & Principal Dentist',
]

const DENTAL_LOCATIONS = [
  'Didsbury, Manchester', 'Chorlton, Manchester', 'Altrincham, Manchester',
  'Salford, Manchester', 'Stockport, Manchester', 'Prestwich, Manchester',
  'Sale, Manchester', 'Urmston, Manchester', 'Cheadle, Manchester',
  'Worsley, Manchester',
]

const EMAIL_STATUSES = [
  'valid', 'valid', 'valid', 'valid', 'valid', 'valid', 'valid',
  'risky', 'risky',
  'catch_all', 'catch_all',
  'invalid',
  'unknown',
] as const

/** Deterministic run ids so the grid can group leads by the run that found them. */
const RUN_IDS = [
  '9f2a1c70-0a11-4c2e-9d3f-1b7e6a4c8d21',
  '3c8b52d1-77a4-4f19-8c60-2e9d4b1a7f53',
  'b71e0d42-59c8-4a3b-90ef-6d2c8f5a1b94',
  'd44a9e13-2f65-4b87-a1c2-8b3e7d0f6a25',
]

const SEGMENT_IDS = [
  '1a5f3b90-6d24-4e88-b7c1-9f0a2e5d3c46',
  '7e2c8a41-3b96-4d05-8f2a-4c6b1d9e0a37',
]

function pick<T>(rnd: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rnd() * arr.length)]
}

/** RFC-shaped id built from the PRNG so rows keep stable React keys. */
function uuidFrom(rnd: () => number): string {
  const hex = '0123456789abcdef'
  let out = ''
  for (let i = 0; i < 32; i++) {
    if (i === 12) out += '4'
    else if (i === 16) out += hex[8 + Math.floor(rnd() * 4)]
    else out += hex[Math.floor(rnd() * 16)]
  }
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}-${out.slice(16, 20)}-${out.slice(20)}`
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/** Exactly how many sample leads the demo set contains. */
export const DEMO_LEAD_COUNT = 184

let cachedLeads: LeadRow[] | null = null

/**
 * The sample lead set. Generated once per JS context and memoised, so repeated
 * renders and React Query retries all see the identical array.
 *
 * `nowMs` is read at call time (never at module load) to keep the "Added"
 * column relative to today without breaking hydration.
 */
export function getDemoLeads(): LeadRow[] {
  if (cachedLeads) return cachedLeads

  const rnd = mulberry32(SEED)
  const now = Date.now()
  const rows: LeadRow[] = []

  for (let i = 0; i < DEMO_LEAD_COUNT; i++) {
    // ~62% SaaS founders, ~38% Manchester dental practices.
    const isSaas = rnd() < 0.62

    const first = pick(rnd, FIRST_NAMES)
    const last = pick(rnd, LAST_NAMES)
    const fullName = `${first} ${last}`

    const [company, domain] = isSaas
      ? pick(rnd, SAAS_COMPANIES)
      : pick(rnd, DENTAL_PRACTICES)

    const title = isSaas ? pick(rnd, SAAS_TITLES) : pick(rnd, DENTAL_TITLES)
    const location = isSaas ? pick(rnd, SAAS_LOCATIONS) : pick(rnd, DENTAL_LOCATIONS)

    // Sources track the cohort: B2B databases and LinkedIn find founders,
    // Maps and Instagram find local practices.
    const sourceRoll = rnd()
    const source = isSaas
      ? sourceRoll < 0.62
        ? 'leads_finder'
        : 'linkedin_search'
      : sourceRoll < 0.72
        ? 'google_places'
        : 'instagram'

    // Verification mix: ~55% verified, ~25% unverified, ~12% verifying, ~8% mismatch.
    const vRoll = rnd()
    const verificationStatus =
      vRoll < 0.55
        ? 'verified'
        : vRoll < 0.8
          ? 'unverified'
          : vRoll < 0.92
            ? 'verifying'
            : 'mismatch'

    const verificationScore =
      verificationStatus === 'verified'
        ? 72 + Math.floor(rnd() * 27) // 72-98
        : verificationStatus === 'mismatch'
          ? 40 + Math.floor(rnd() * 25) // 40-64
          : null

    // A few Maps/Instagram records never resolve an email at all.
    const hasEmail = source === 'google_places' || source === 'instagram' ? rnd() < 0.78 : true
    const email = hasEmail ? `${slug(first)}.${slug(last)}@${domain}` : null
    const emailStatus = hasEmail ? pick(rnd, EMAIL_STATUSES) : 'unknown'

    // Spread over the last 14 days, newest first-ish.
    const createdMs = now - Math.floor(rnd() * 14 * 24 * 60 * 60 * 1000)
    const createdAt = new Date(createdMs).toISOString()
    const verifiedAt =
      verificationStatus === 'verified' || verificationStatus === 'mismatch'
        ? new Date(createdMs + Math.floor(rnd() * 6 * 60 * 60 * 1000)).toISOString()
        : null

    // LinkedIn profiles exist for the professional-network cohort, rarely for Maps.
    const hasLinkedin = source === 'google_places' ? rnd() < 0.25 : rnd() < 0.92
    const linkedinSlug = hasLinkedin
      ? `${slug(first)}-${slug(last)}-${(1000 + Math.floor(rnd() * 8999)).toString(36)}`
      : null

    rows.push({
      id: uuidFrom(rnd),
      first_name: first,
      last_name: last,
      full_name: fullName,
      title,
      company,
      company_domain: domain,
      company_size: isSaas ? pick(rnd, COMPANY_SIZES) : '1-10',
      industry: isSaas ? pick(rnd, SAAS_INDUSTRIES) : 'Dental Practice',
      email,
      email_norm: email,
      email_status: emailStatus,
      kind: 'person',
      linkedin_slug: linkedinSlug,
      linkedin_url: linkedinSlug ? `https://www.linkedin.com/in/${linkedinSlug}` : null,
      location,
      name_company_key: `${slug(fullName)}|${slug(company)}`,
      phone:
        !isSaas && rnd() < 0.85
          ? `+44 161 ${100 + Math.floor(rnd() * 899)} ${1000 + Math.floor(rnd() * 8999)}`
          : null,
      run_id: pick(rnd, RUN_IDS),
      segment_id: isSaas ? SEGMENT_IDS[0] : SEGMENT_IDS[1],
      source,
      source_payload: null,
      created_at: createdAt,
      updated_at: verifiedAt ?? createdAt,
      verification_score: verificationScore,
      verification_status: verificationStatus,
      verified_at: verifiedAt,
      website_live: rnd() < 0.88 ? true : rnd() < 0.5 ? false : null,
    })
  }

  // Newest first — the same order the real query asks Postgres for.
  rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1))

  cachedLeads = rows
  return rows
}

// --- dashboard fallbacks ----------------------------------------------------

export type DashboardStatsShape = {
  total_leads: number
  verified_leads: number
  verified_pct: number
  active_runs: number
  mtd_spend: number
  leads_7d: number
}

/** KPI numbers derived from the very same sample rows the grid shows. */
export function getDemoStats(): DashboardStatsShape {
  const leads = getDemoLeads()
  const verified = leads.filter((l) => l.verification_status === 'verified').length
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000
  const leads7d = leads.filter((l) => new Date(l.created_at).getTime() >= weekAgo).length

  return {
    total_leads: leads.length,
    verified_leads: verified,
    verified_pct: Math.round((verified / leads.length) * 1000) / 10,
    active_runs: 1,
    mtd_spend: 12.4,
    leads_7d: leads7d,
  }
}

export const DEMO_ACTIVITY: DemoActivity[] = [
  {
    id: 'act-1',
    title: 'Test batch',
    segment: 'UK SaaS founders',
    status: 'ingested',
    leads: 38,
    cost: 0.11,
    minutesAgo: 14,
  },
  {
    id: 'act-2',
    title: 'Email verification',
    segment: 'UK SaaS founders',
    status: 'running',
    leads: null,
    cost: 0.04,
    minutesAgo: 41,
  },
  {
    id: 'act-3',
    title: 'Full run',
    segment: 'Manchester dentists',
    status: 'ingested',
    leads: 96,
    cost: 2.85,
    minutesAgo: 260,
  },
  {
    id: 'act-4',
    title: 'Instagram enrichment',
    segment: 'Manchester dentists',
    status: 'succeeded',
    leads: 22,
    cost: 0.63,
    minutesAgo: 1180,
  },
  {
    id: 'act-5',
    title: 'Test batch',
    segment: 'Manchester dentists',
    status: 'failed',
    leads: null,
    cost: 0.02,
    minutesAgo: 2600,
  },
]
