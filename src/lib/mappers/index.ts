/**
 * Source mapper registry.
 *
 * Every scrape source owns one mapper: raw dataset item in, canonical lead out,
 * or null when the item identifies nobody. Ingestion never learns a source's
 * field names — it asks this registry.
 *
 * `version` is recorded per run so a future mapper fix can be replayed over the
 * archived `lead_sources.source_payload` rows without re-scraping.
 *
 * Phase 2 ships `leads_finder` only; the remaining four land in Phase 6.
 */

import type { CanonicalLeadInsert, SourceKey } from '@/types/domain'

import { LEADS_FINDER_MAPPER_VERSION, mapLeadsFinderItem } from './leads-finder'

export type Mapper = {
  /** Bumped whenever the mapping changes. Stored alongside the run. */
  version: number
  /** Null means "this item identifies nobody" — counted as skipped, never fatal. */
  mapItem(raw: unknown): CanonicalLeadInsert | null
}

const MAPPERS: Partial<Record<SourceKey, Mapper>> = {
  leads_finder: {
    version: LEADS_FINDER_MAPPER_VERSION,
    mapItem: mapLeadsFinderItem,
  },
}

export function hasMapper(source: string): source is SourceKey {
  return source in MAPPERS
}

/**
 * Throws for an unregistered source. Ingestion catches this and marks the run
 * `ingest_failed` with the message, which is the honest outcome: the dataset is
 * safe on Apify and the raw payloads can be ingested once a mapper exists.
 */
export function getMapper(source: string): Mapper {
  const mapper = MAPPERS[source as SourceKey]
  if (!mapper) {
    throw new Error(
      `No mapper registered for source "${source}". Registered: ${Object.keys(MAPPERS).join(', ') || 'none'}.`,
    )
  }
  return mapper
}
