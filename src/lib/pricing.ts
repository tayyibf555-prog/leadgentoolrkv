/**
 * Apify actor ids and per-source cost model.
 *
 * Every number here is USD on the **BRONZE** user tier (what this account is on).
 * Apify's pay-per-event actors quote cheaper per-lead rates at SILVER+ — if the
 * account is ever upgraded, these constants are what needs revisiting.
 *
 * Estimates exist so the co-pilot never invents a price: `propose_search_plan`
 * and `start_run` both compute cost server-side from this file. The 1.2x buffer
 * is deliberate headroom — actors routinely return a few more items than asked,
 * and enrichment add-ons bill separately.
 */

import type { RunSource, SourceKey } from '@/types/domain'

export const ACTOR_IDS = {
  leads_finder: 'code_crafter/leads-finder',
  linkedin_search: 'harvestapi/linkedin-profile-search',
  linkedin_employees: 'harvestapi/linkedin-company-employees',
  google_places: 'compass/crawler-google-places',
  instagram: 'apify/instagram-profile-scraper',
  verify_linkedin: 'harvestapi/linkedin-profile-scraper',
  verify_email: 'michael.g/email-verifier-validator',
} as const

/**
 * Sources backed by an Apify actor. `verify_website` is the one `RunSource`
 * missing here on purpose: it is a server-side HEAD/GET, not an actor run.
 */
export type PricedSource = Exclude<RunSource, 'verify_website'>

export type SourcePricing = {
  /** USD per returned lead / item. */
  perLead: number
  /** USD charged once when the run starts, if the actor bills a start event. */
  startFee?: number
  /** True once verified against the live actor page; otherwise re-check. */
  confirmed: boolean
  /**
   * Pay-per-event actors publish a `minimalMaxTotalChargeUsd`. Apify rejects a
   * run with **403** unless `maxTotalChargeUsd` is set at or above it, so this
   * is a hard requirement for starting the actor, not a nicety.
   */
  minChargeCapUsd?: number
  /** Anything that makes the real bill diverge from `perLead x count`. */
  note?: string
}

export const SOURCE_PRICING: Record<PricedSource, SourcePricing> = {
  // CONFIRMED against the live actor page: "Actor Start" $0.02 + "Lead Fetched"
  // $0.002 (BRONZE). Verified again during the Phase 2 fixture capture.
  leads_finder: {
    perLead: 0.002,
    startFee: 0.02,
    confirmed: true,
    minChargeCapUsd: 0.5,
  },

  // CONFIRM in Phase 6.
  linkedin_search: {
    perLead: 0.004,
    confirmed: false,
    note: 'Also bills a search-page event at $0.10 per 25 profiles; +$0.01/profile in email mode.',
  },

  // CONFIRM in Phase 6.
  linkedin_employees: {
    perLead: 0.008,
    startFee: 0.02,
    confirmed: false,
    note: '+$0.012/profile when email enrichment is enabled.',
  },

  // CONFIRM in Phase 6.
  google_places: {
    perLead: 0.003,
    confirmed: false,
    note: 'Contact/lead enrichment add-ons bill roughly $0.005-$0.008 extra per place.',
  },

  // CONFIRM in Phase 6.
  instagram: {
    perLead: 0.0023,
    confirmed: false,
  },

  // CONFIRMED.
  verify_linkedin: {
    perLead: 0.004,
    confirmed: true,
  },

  // CONFIRMED.
  verify_email: {
    perLead: 0.001,
    confirmed: true,
  },
}

/** Multiplier applied to every quoted estimate. */
export const COST_BUFFER = 1.2

/** One line of a multi-source estimate. */
export type CostLine = {
  source: PricedSource
  leadCount: number
  /** Unbuffered: startFee + perLead x leadCount. */
  subtotal: number
}

export type CostEstimate = {
  /** Sum of the line subtotals, before the buffer. */
  raw: number
  /** What to show the user and store in `stage_estimates` / `cost_estimated`. */
  total: number
  buffer: number
  lines: CostLine[]
}

/** Money rounding. Per-lead rates run to 4 decimals, so cents would lose real signal. */
function round(usd: number): number {
  return Math.round(usd * 1e4) / 1e4
}

export function getSourcePricing(source: PricedSource): SourcePricing {
  const pricing = SOURCE_PRICING[source]
  if (!pricing) throw new Error(`No pricing configured for source "${source}".`)
  return pricing
}

export function getActorId(source: PricedSource): string {
  const actorId = ACTOR_IDS[source]
  if (!actorId) throw new Error(`No actor configured for source "${source}".`)
  return actorId
}

/** Unbuffered cost of a single run: start fee (if any) plus the per-lead rate. */
function rawRunCost(source: PricedSource, leadCount: number): number {
  const { perLead, startFee = 0 } = getSourcePricing(source)
  const count = Math.max(0, Math.floor(leadCount))
  return startFee + perLead * count
}

/**
 * Buffered USD estimate for one run. This is the number that goes on
 * `runs.cost_estimated` and gets checked against the per-run cap.
 */
export function estimateRunCost(
  source: PricedSource,
  leadCount: number,
  opts: { buffer?: number } = {},
): number {
  const buffer = opts.buffer ?? COST_BUFFER
  return round(rawRunCost(source, leadCount) * buffer)
}

/**
 * Buffered USD estimate across several planned runs, keeping the per-source
 * breakdown so the plan card can show its working.
 */
export function estimateCost(
  items: { source: PricedSource; leadCount: number }[],
  opts: { buffer?: number } = {},
): CostEstimate {
  const buffer = opts.buffer ?? COST_BUFFER

  const lines = items.map((item) => ({
    source: item.source,
    leadCount: Math.max(0, Math.floor(item.leadCount)),
    subtotal: round(rawRunCost(item.source, item.leadCount)),
  }))

  const raw = lines.reduce((sum, line) => sum + line.subtotal, 0)

  return {
    raw: round(raw),
    total: round(raw * buffer),
    buffer,
    lines,
  }
}

/**
 * The `maxTotalChargeUsd` to send when starting a run.
 *
 * A ceiling, not a charge: the run still bills only what it consumes. It must
 * clear the actor's published minimum (or Apify 403s the run) while sitting
 * comfortably above the buffered estimate, so a run that legitimately returns a
 * few extra items is not cut short mid-flight.
 */
export function chargeCapUsd(
  source: PricedSource,
  leadCount: number,
  opts: { headroom?: number } = {},
): number | undefined {
  const { minChargeCapUsd } = getSourcePricing(source)
  if (minChargeCapUsd === undefined) return undefined

  const headroom = opts.headroom ?? 1.5
  const wanted = estimateRunCost(source, leadCount) * headroom

  return round(Math.max(minChargeCapUsd, wanted))
}

/** Fallback for `cost_actual` when Apify reports no usage figure for a run. */
export function actualCostFromItemCount(
  source: PricedSource,
  itemCount: number,
): number {
  return round(rawRunCost(source, itemCount))
}

/** Sources that still need their pricing re-checked against the live actor page. */
export function unconfirmedSources(): PricedSource[] {
  return (Object.keys(SOURCE_PRICING) as PricedSource[]).filter(
    (source) => !SOURCE_PRICING[source].confirmed,
  )
}

/** Narrowing helper for values arriving from the DB as plain `string`. */
export function isPricedSource(value: string): value is PricedSource {
  return value in SOURCE_PRICING
}

/** Narrowing helper for the lead-producing subset. */
export function isScrapeSource(value: string): value is SourceKey {
  return (
    value === 'leads_finder' ||
    value === 'linkedin_search' ||
    value === 'linkedin_employees' ||
    value === 'google_places' ||
    value === 'instagram'
  )
}
