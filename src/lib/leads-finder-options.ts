/**
 * Input option lists for `code_crafter/leads-finder`.
 *
 * Shared between the dev run form and the route that validates its payload, so
 * the two cannot drift. Values must match the actor's `contact_location` enum
 * exactly — it is a closed list, and an unrecognised value is silently dropped
 * by the actor rather than rejected.
 */

/** A small, common subset of the actor's (very long) country enum. */
export const COUNTRY_OPTIONS = [
  'united kingdom',
  'united states',
  'canada',
  'australia',
  'ireland',
  'germany',
  'netherlands',
  'india',
] as const

export type CountryOption = (typeof COUNTRY_OPTIONS)[number]

export function isCountryOption(value: string): value is CountryOption {
  return (COUNTRY_OPTIONS as readonly string[]).includes(value)
}

/** Server-side ceiling on a dev run, whatever the form posts. */
export const MAX_DEV_FETCH_COUNT = 50
export const DEFAULT_DEV_FETCH_COUNT = 25
