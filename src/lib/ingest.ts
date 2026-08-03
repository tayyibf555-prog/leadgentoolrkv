/**
 * Chunked, resumable ingestion of an Apify dataset into `leads`.
 *
 * The Supabase client is **injected**, never imported: the webhook and the
 * continuation route pass the service-role client (no session exists), while a
 * session-scoped caller can pass the SSR client and stay inside RLS. This file
 * therefore imports no server-only module and stays unit-testable — see
 * `planBatch`, which is pure and covered by `scripts/check-phase2.ts`.
 *
 * Shape of a run:
 *   page the dataset from `runs.ingest_cursor` (1000 raw items at a time)
 *     -> per 500 raw items: map, one batched lookup, then inserts + fill-null
 *        merges, plus a `lead_sources` row for EVERY mapped item
 *     -> bump counters and the cursor after each BATCH, so a crash resumes at
 *        the batch boundary rather than replaying a whole page
 *   after ~2000 items, hand off to /api/ingest/continue and return
 *
 * Two invariants worth stating up front, because most of the code below exists
 * to protect them:
 *
 *   1. A dedupe key value belongs to exactly ONE lead. Two rows must never
 *      carry the same email_norm or linkedin_slug — partial unique indexes
 *      enforce it in the DB, and `planBatch` must never plan a batch that
 *      violates it, because the recovery path (row-by-row retry, merge on
 *      conflict) would merge two DIFFERENT PEOPLE together.
 *   2. A key column and its display companion travel together. Writing `email`
 *      without `email_norm` produces a lead that can never be deduped again.
 *
 * Nothing here is allowed to be fatal on bad data: unmappable items are
 * counted, logged and skipped.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import { apifyStatusToRunStatus, getDatasetItems, getRun } from './apify'
import { getMapper } from './mappers'
import { actualCostFromItemCount, isPricedSource } from './pricing'
import type { Database, Tables } from '@/types/db'
import type { CanonicalLeadInsert, RunStatus } from '@/types/domain'

type Db = SupabaseClient<Database>

/** Raw dataset items fetched per Apify request. */
const DATASET_PAGE_SIZE = 1000
/** Raw items resolved against the DB per lookup+write cycle, and the cursor step. */
const BATCH_SIZE = 500
/** After this many items in one invocation, hand off rather than risk the 300s limit. */
const MAX_ITEMS_PER_INVOCATION = 2000
/**
 * Character budget for a PostgREST `or=` filter. Comfortably under the ~8KB
 * request-line limit that sits in front of PostgREST; past it we fall back to
 * chunked per-column lookups.
 */
const OR_FILTER_BUDGET = 3000

/** Postgres unique-violation. */
const UNIQUE_VIOLATION = '23505'

/** An `ingesting` run is only presumed stuck after this long without an update. */
export const STUCK_INGEST_MS = 5 * 60_000

/**
 * PostgREST `or=` filter that makes taking over a stalled ingestion exclusive.
 *
 * Claiming with `status IN ('ingesting','ingest_failed')` alone is NOT
 * exclusive: a row already in `ingesting` matches, so the update is a no-op
 * that still returns the row and every caller believes it won — two workers
 * then ingest the same dataset, double-counting and duplicating lead_sources.
 *
 * Pairing the status filter with this one means a healthy in-flight ingestion
 * is excluded (its `updated_at` is recent, bumped by the `runs_set_updated_at`
 * trigger on every batch), and of two racing takeovers only the first commits:
 * the second re-evaluates against the row the winner just touched, whose
 * `updated_at` is now fresh, and matches nothing.
 */
export function resumeClaimFilter(now: number = Date.now()): string {
  const cutoff = new Date(now - STUCK_INGEST_MS).toISOString()
  return `status.eq.ingest_failed,updated_at.lt.${cutoff}`
}

/**
 * Columns a merge may fill.
 *
 * Deliberately excludes `source` and `source_payload` (provenance of the FIRST
 * sighting is preserved; later sightings live in `lead_sources`), `kind`, and
 * every verification column — only the verification pipeline writes those, and
 * a scrape must never quietly downgrade a verified email.
 */
export const MERGEABLE_COLUMNS = [
  'first_name',
  'last_name',
  'full_name',
  'title',
  'email',
  'phone',
  'company',
  'company_domain',
  'company_size',
  'industry',
  'linkedin_url',
  'location',
  'email_norm',
  'linkedin_slug',
  'name_company_key',
] as const

export type MergeableColumn = (typeof MERGEABLE_COLUMNS)[number]

export type KeyColumn = 'email_norm' | 'linkedin_slug' | 'name_company_key'

type KeySpec = {
  column: KeyColumn
  /**
   * The display column that must travel with this key. Dropping `email_norm`
   * while keeping `email` yields a lead nothing can ever dedupe against.
   */
  companion: MergeableColumn | null
  /** Partial unique index backing this key, used to read a 23505 back. */
  constraint: string | null
}

/** Match/claim priority is the order of this list: email, then LinkedIn, then name+domain. */
export const KEY_SPECS: KeySpec[] = [
  { column: 'email_norm', companion: 'email', constraint: 'leads_email_norm_uq' },
  { column: 'linkedin_slug', companion: 'linkedin_url', constraint: 'leads_linkedin_slug_uq' },
  // name_company_key is indexed but NOT unique: it is a heuristic, so two rows
  // may legitimately share it. It still participates in ownership so routing
  // stays stable within a batch.
  { column: 'name_company_key', companion: null, constraint: null },
]

/** Only these can raise a 23505 on `leads`. */
const UNIQUE_KEY_SPECS = KEY_SPECS.filter((spec) => spec.constraint !== null)

export type ExistingLeadRow = Pick<Tables<'leads'>, 'id' | MergeableColumn>

export type LeadPatch = Partial<Pick<CanonicalLeadInsert, MergeableColumn>>

/**
 * Written out as a literal, not joined from MERGEABLE_COLUMNS: supabase-js
 * parses the select string at the type level, and a runtime-built string
 * degrades the result to `GenericStringError[]`.
 *
 * `scripts/check-phase2.ts` asserts this stays in sync with MERGEABLE_COLUMNS.
 */
export const LEAD_LOOKUP_SELECT =
  'id, first_name, last_name, full_name, title, email, phone, company, company_domain, company_size, industry, linkedin_url, location, email_norm, linkedin_slug, name_company_key'

export type PlannedInsert = {
  /** The row to create, already absorbing any same-batch duplicates. */
  row: CanonicalLeadInsert
  /** Indexes into the mapped array of every item that resolved to this row. */
  itemIndexes: number[]
}

export type PlannedMerge = {
  leadId: string
  /** Fill-null-only. Empty when the existing row already has everything. */
  patch: LeadPatch
  itemIndexes: number[]
}

export type BatchPlan = {
  inserts: PlannedInsert[]
  merges: PlannedMerge[]
}

export type IngestResult = {
  runId: string
  status: RunStatus
  /** Raw items read from the dataset during THIS invocation. */
  itemsProcessed: number
  /** New lead ROWS created. */
  leadsNew: number
  /** ITEMS that attached to an existing or same-batch lead. */
  leadsMerged: number
  /** Items the mapper could not turn into a lead. */
  skipped: number
  /** Items that could not be stored at all (lost a race and then vanished). */
  lost: number
  /** Items skipped because a previous invocation had already ingested them. */
  replayed: number
  cursor: number
  /** True when work was handed to /api/ingest/continue. */
  continued: boolean
  note?: string
  error?: string
}

// ---------------------------------------------------------------------------
// planning (pure)
// ---------------------------------------------------------------------------

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === ''
}

/**
 * Which columns the incoming item can contribute without overwriting anything.
 * This is the whole merge safety story: a non-null value is never replaced.
 */
export function fillNullPatch(
  current: Partial<Record<MergeableColumn, unknown>>,
  incoming: CanonicalLeadInsert,
): LeadPatch {
  const patch: LeadPatch = {}

  for (const column of MERGEABLE_COLUMNS) {
    if (!isEmpty(current[column])) continue

    const value = incoming[column]
    if (isEmpty(value)) continue

    // Safe: both sides are the same column of the same table.
    ;(patch as Record<string, unknown>)[column] = value
  }

  return patch
}

/** value -> target id, per key column. A target is `existing:<id>` or `insert:<n>`. */
type KeyMaps = Record<KeyColumn, Map<string, string>>

function emptyKeyMaps(): KeyMaps {
  return {
    email_norm: new Map(),
    linkedin_slug: new Map(),
    name_company_key: new Map(),
  }
}

function keyOwner(maps: KeyMaps, column: KeyColumn, value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  return maps[column].get(value) ?? null
}

/** Match priority: email beats LinkedIn beats name+domain. */
function findMatch(item: CanonicalLeadInsert, maps: KeyMaps): string | null {
  for (const spec of KEY_SPECS) {
    const owner = keyOwner(maps, spec.column, item[spec.column])
    if (owner) return owner
  }
  return null
}

/**
 * Registers key values against a target, but NEVER steals one that another
 * target already owns.
 *
 * The unconditional version of this was the source of a data-corrupting bug:
 * an item matching lead A by email would donate lead B's linkedin_slug to A and
 * rebind the slug to A, after which slug-only items belonging to B were routed
 * into A — and A's write carried B's slug, hitting the unique index.
 */
function claimKeys(
  maps: KeyMaps,
  target: string,
  values: Partial<Record<MergeableColumn, unknown>>,
): void {
  for (const spec of KEY_SPECS) {
    const value = values[spec.column]
    if (typeof value !== 'string' || !value) continue
    if (maps[spec.column].has(value)) continue
    maps[spec.column].set(value, target)
  }
}

/**
 * Removes key columns the target may not take, because a different lead (or a
 * different pending insert) already owns that value.
 *
 * The companion column goes with it: donating `linkedin_url` while dropping
 * `linkedin_slug` would point one person's row at another person's profile.
 */
function dropConflictingKeys(
  patch: LeadPatch,
  maps: KeyMaps,
  target: string,
): LeadPatch {
  const out: LeadPatch = { ...patch }

  for (const spec of KEY_SPECS) {
    const value = out[spec.column]
    if (typeof value !== 'string' || !value) continue

    const owner = keyOwner(maps, spec.column, value)
    if (!owner || owner === target) continue

    delete out[spec.column]
    if (spec.companion) delete out[spec.companion]
  }

  return out
}

/**
 * Last line of defence before a multi-row insert: if two planned inserts still
 * carry the same unique key, null it (and its companion) on the later one.
 *
 * Should be unreachable given `claimKeys`/`dropConflictingKeys`, but a single
 * escaped duplicate turns into a 23505 whose recovery merges two different
 * people, so it is worth the cheap sweep.
 */
function dedupeInsertKeys(inserts: PlannedInsert[]): number {
  let stripped = 0

  for (const spec of UNIQUE_KEY_SPECS) {
    const seen = new Set<string>()

    for (const planned of inserts) {
      const value = planned.row[spec.column]
      if (typeof value !== 'string' || !value) continue

      if (seen.has(value)) {
        ;(planned.row as Record<string, unknown>)[spec.column] = null
        if (spec.companion) {
          ;(planned.row as Record<string, unknown>)[spec.companion] = null
        }
        stripped += 1
        continue
      }

      seen.add(value)
    }
  }

  return stripped
}

/**
 * Splits a mapped batch into inserts and merges — pure, so the merge rules are
 * directly testable.
 *
 * Handles three cases:
 *   1. matches an existing lead      -> merge (fill-null patch)
 *   2. matches an earlier item in the same batch -> collapse onto that pending
 *      insert, so a batch containing the same person twice cannot self-conflict
 *   3. no match (including keyless items) -> insert
 *
 * State evolves as it goes: once an item contributes an email to a lead, a
 * later item in the same batch carrying that email matches it too — but only
 * ever for keys that lead legitimately owns.
 */
export function planBatch(
  mapped: CanonicalLeadInsert[],
  existing: ExistingLeadRow[],
): BatchPlan {
  const maps = emptyKeyMaps()

  /** Current column values per target, so repeated fills see earlier ones. */
  const state = new Map<string, Record<string, unknown>>()
  const merges = new Map<string, PlannedMerge>()
  const inserts: PlannedInsert[] = []

  for (const row of existing) {
    const target = `existing:${row.id}`
    state.set(target, { ...row })
    claimKeys(maps, target, row)
  }

  mapped.forEach((item, index) => {
    const matched = findMatch(item, maps)

    if (matched) {
      const current = state.get(matched) ?? {}
      const patch = dropConflictingKeys(fillNullPatch(current, item), maps, matched)

      if (matched.startsWith('existing:')) {
        const leadId = matched.slice('existing:'.length)
        const planned = merges.get(leadId) ?? { leadId, patch: {}, itemIndexes: [] }
        planned.patch = { ...planned.patch, ...patch }
        planned.itemIndexes.push(index)
        merges.set(leadId, planned)
      } else {
        const insertIndex = Number(matched.slice('insert:'.length))
        Object.assign(inserts[insertIndex].row, patch)
        inserts[insertIndex].itemIndexes.push(index)
      }

      Object.assign(current, patch)
      state.set(matched, current)
      claimKeys(maps, matched, patch)
      return
    }

    const target = `insert:${inserts.length}`
    const row = { ...item }

    inserts.push({ row, itemIndexes: [index] })
    state.set(target, { ...row })
    claimKeys(maps, target, row)
  })

  dedupeInsertKeys(inserts)

  return { inserts, merges: [...merges.values()] }
}

// ---------------------------------------------------------------------------
// lookup
// ---------------------------------------------------------------------------

function uniqueStrings(values: (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((v): v is string => Boolean(v)))]
}

/** PostgREST quoting for a value inside `in.(...)`. */
function pgQuote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function orClause(column: string, values: string[]): string {
  return `${column}.in.(${values.map(pgQuote).join(',')})`
}

/** Splits values so each chunk's rendered filter stays inside the budget. */
function chunkByLength(values: string[], budget: number): string[][] {
  const chunks: string[][] = []
  let current: string[] = []
  let length = 0

  for (const value of values) {
    const cost = value.length + 4
    if (current.length > 0 && length + cost > budget) {
      chunks.push(current)
      current = []
      length = 0
    }
    current.push(value)
    length += cost
  }

  if (current.length) chunks.push(current)
  return chunks
}

/**
 * Every existing lead that could match anything in this batch.
 *
 * Fast path is the single `or(...)` select the design calls for. A 500-item
 * batch can render a filter tens of kilobytes long, though, and PostgREST is
 * reached over a URL — so when the filter would exceed the budget it degrades
 * to a handful of chunked per-column lookups instead of failing with a 414.
 */
export async function fetchExistingLeads(
  db: Db,
  mapped: CanonicalLeadInsert[],
): Promise<ExistingLeadRow[]> {
  const emails = uniqueStrings(mapped.map((m) => m.email_norm))
  const slugs = uniqueStrings(mapped.map((m) => m.linkedin_slug))
  const nameKeys = uniqueStrings(mapped.map((m) => m.name_company_key))

  if (!emails.length && !slugs.length && !nameKeys.length) return []

  const clauses: string[] = []
  if (emails.length) clauses.push(orClause('email_norm', emails))
  if (slugs.length) clauses.push(orClause('linkedin_slug', slugs))
  if (nameKeys.length) clauses.push(orClause('name_company_key', nameKeys))

  const combined = clauses.join(',')
  const byId = new Map<string, ExistingLeadRow>()

  const collect = (rows: ExistingLeadRow[] | null) => {
    for (const row of rows ?? []) byId.set(row.id, row)
  }

  if (combined.length <= OR_FILTER_BUDGET) {
    const { data, error } = await db.from('leads').select(LEAD_LOOKUP_SELECT).or(combined)

    if (error) throw new Error(`Lead lookup failed: ${error.message}`)
    collect(data)
    return [...byId.values()]
  }

  const lookups: { column: KeyColumn; values: string[] }[] = []
  for (const [column, values] of [
    ['email_norm', emails],
    ['linkedin_slug', slugs],
    ['name_company_key', nameKeys],
  ] as const) {
    for (const chunk of chunkByLength(values, OR_FILTER_BUDGET)) {
      lookups.push({ column, values: chunk })
    }
  }

  for (const lookup of lookups) {
    const { data, error } = await db
      .from('leads')
      .select(LEAD_LOOKUP_SELECT)
      .in(lookup.column, lookup.values)

    if (error) throw new Error(`Lead lookup failed: ${error.message}`)
    collect(data)
  }

  return [...byId.values()]
}

// ---------------------------------------------------------------------------
// writing
// ---------------------------------------------------------------------------

type DbError = { code?: string; message?: string; details?: string | null; hint?: string | null }

function isUniqueViolation(error: DbError | null): boolean {
  return error?.code === UNIQUE_VIOLATION
}

/**
 * Which key columns to drop after a 23505, read from the constraint name in the
 * error.
 *
 * Stripping every key indiscriminately was a bug: a collision on
 * `linkedin_slug` would also drop `email_norm` while keeping `email`, leaving a
 * lead with an address that no future dedupe could ever match. Each key is
 * dropped WITH its companion, and only the key that actually collided.
 */
export function collidingKeyColumns(error: DbError): MergeableColumn[] {
  const text = [error.message, error.details, error.hint]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  const hits = UNIQUE_KEY_SPECS.filter(
    (spec) => spec.constraint && text.includes(spec.constraint),
  )

  // Unrecognised constraint: fall back to dropping both keys, still atomically
  // with their companions.
  const specs = hits.length ? hits : UNIQUE_KEY_SPECS

  return specs.flatMap((spec) =>
    spec.companion ? [spec.column, spec.companion] : [spec.column],
  )
}

async function applyMerge(db: Db, leadId: string, patch: LeadPatch): Promise<void> {
  if (Object.keys(patch).length === 0) return

  const { error } = await db.from('leads').update(patch).eq('id', leadId)
  if (!error) return

  if (!isUniqueViolation(error)) {
    throw new Error(`Lead merge failed (${leadId}): ${error.message}`)
  }

  // Filling a key collided with another lead that already owns it. The
  // non-key columns are still worth having, so retry without the colliding key.
  const safePatch: LeadPatch = { ...patch }
  for (const column of collidingKeyColumns(error)) delete safePatch[column]
  if (Object.keys(safePatch).length === 0) return

  const { error: retryError } = await db.from('leads').update(safePatch).eq('id', leadId)

  if (retryError) {
    throw new Error(`Lead merge retry failed (${leadId}): ${retryError.message}`)
  }
}

/**
 * Resolves an insert that lost a race (23505) by finding the row that now owns
 * the key and merging into it instead. Runs at most once per item.
 */
async function mergeConflictedInsert(
  db: Db,
  planned: PlannedInsert,
): Promise<string | null> {
  const existing = await fetchExistingLeads(db, [planned.row])
  const plan = planBatch([planned.row], existing)

  const merge = plan.merges[0]
  if (!merge) return null

  await applyMerge(db, merge.leadId, merge.patch)
  return merge.leadId
}

type BatchOutcome = {
  /** New lead rows created. */
  leadsNew: number
  /** Items that attached to an existing or same-batch lead. */
  leadsMerged: number
  /** Items that could not be stored at all. */
  lost: number
  /** itemIndex -> lead id, for the lead_sources rows. */
  leadIdByItem: Map<number, string>
}

async function persistPlan(
  db: Db,
  plan: BatchPlan,
  context: { runId: string; segmentId: string | null },
): Promise<BatchOutcome> {
  const leadIdByItem = new Map<number, string>()
  let leadsNew = 0
  let leadsMerged = 0
  let lost = 0

  // --- inserts ------------------------------------------------------------
  // Ids are generated here rather than read back, so every row's id is known
  // without depending on the order PostgREST returns inserted rows in.
  const withIds = plan.inserts.map((planned) => ({ planned, id: crypto.randomUUID() }))

  const recordInsert = (planned: PlannedInsert, id: string) => {
    leadsNew += 1
    // The first item created the row; any others collapsed onto it, which is a
    // merge. This keeps leadsNew + leadsMerged + skipped + lost === items.
    leadsMerged += planned.itemIndexes.length - 1
    for (const index of planned.itemIndexes) leadIdByItem.set(index, id)
  }

  if (withIds.length) {
    const rows = withIds.map(({ planned, id }) => ({
      ...planned.row,
      id,
      run_id: context.runId,
      segment_id: context.segmentId,
    }))

    const { error } = await db.from('leads').insert(rows)

    if (!error) {
      for (const { planned, id } of withIds) recordInsert(planned, id)
    } else if (isUniqueViolation(error)) {
      // A concurrent run inserted one of these first. Retry row by row so a
      // single conflict cannot discard the whole batch.
      for (const { planned, id } of withIds) {
        const { error: rowError } = await db.from('leads').insert({
          ...planned.row,
          id,
          run_id: context.runId,
          segment_id: context.segmentId,
        })

        if (!rowError) {
          recordInsert(planned, id)
          continue
        }

        if (!isUniqueViolation(rowError)) {
          throw new Error(`Lead insert failed: ${rowError.message}`)
        }

        const mergedId = await mergeConflictedInsert(db, planned)

        if (mergedId) {
          leadsMerged += planned.itemIndexes.length
          for (const index of planned.itemIndexes) leadIdByItem.set(index, mergedId)
        } else {
          // The row that won the race is gone again (deleted between the
          // conflict and the re-read). Never silent: these items have no lead
          // and get no lead_sources row.
          lost += planned.itemIndexes.length
          console.error(
            `[ingest] run ${context.runId}: lost ${planned.itemIndexes.length} item(s) — ` +
              `insert hit 23505 but no owning lead could be found on re-read ` +
              `(email_norm=${JSON.stringify(planned.row.email_norm)}, ` +
              `linkedin_slug=${JSON.stringify(planned.row.linkedin_slug)}).`,
          )
        }
      }
    } else {
      throw new Error(`Lead insert failed: ${error.message}`)
    }
  }

  // --- merges -------------------------------------------------------------
  for (const merge of plan.merges) {
    await applyMerge(db, merge.leadId, merge.patch)
    leadsMerged += merge.itemIndexes.length
    for (const index of merge.itemIndexes) leadIdByItem.set(index, merge.leadId)
  }

  return { leadsNew, leadsMerged, lost, leadIdByItem }
}

/**
 * Provenance for every ingested item, merged or not.
 *
 * `item_index` is the item's absolute offset in the dataset, which makes the
 * write idempotent: replaying a batch after a crash upserts onto the same
 * (run_id, item_index, lead_id) and changes nothing. Requires migration
 * 0004_pipeline.sql to be applied.
 */
async function writeLeadSources(
  db: Db,
  mapped: CanonicalLeadInsert[],
  itemIndexes: number[],
  outcome: BatchOutcome,
  context: { runId: string },
): Promise<void> {
  const rows = mapped
    .map((item, index) => {
      const leadId = outcome.leadIdByItem.get(index)
      if (!leadId) return null
      return {
        lead_id: leadId,
        run_id: context.runId,
        source: item.source,
        source_payload: item.source_payload ?? {},
        item_index: itemIndexes[index] ?? null,
      }
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)

  if (!rows.length) return

  const { error } = await db
    .from('lead_sources')
    .upsert(rows, { onConflict: 'run_id,item_index,lead_id', ignoreDuplicates: true })

  if (error) throw new Error(`lead_sources insert failed: ${error.message}`)
}

/**
 * Dataset offsets this run has already recorded provenance for.
 *
 * Makes a replayed batch a no-op even for leads that carry NO dedupe key: a
 * keyless lead cannot be found by `fetchExistingLeads`, so re-processing its
 * batch would insert a second copy. `lead_sources.item_index` is the only
 * durable record that a given dataset offset was already handled.
 *
 * Only the first batch of an invocation can be a replay (the cursor is written
 * after every batch, so anything later in this pass is definitionally new),
 * which keeps this to one indexed lookup per resume rather than per batch.
 */
async function fetchIngestedItemIndexes(
  db: Db,
  runId: string,
  fromIndex: number,
  toIndex: number,
): Promise<Set<number>> {
  const { data, error } = await db
    .from('lead_sources')
    .select('item_index')
    .eq('run_id', runId)
    .gte('item_index', fromIndex)
    .lt('item_index', toIndex)

  if (error) {
    // Not fatal: worst case a replayed batch re-inserts, which is the old
    // behaviour. Better to ingest than to stall.
    console.warn(`[ingest] could not read replay markers for run ${runId}:`, error.message)
    return new Set()
  }

  const seen = new Set<number>()
  for (const row of data ?? []) {
    if (typeof row.item_index === 'number') seen.add(row.item_index)
  }
  return seen
}

// ---------------------------------------------------------------------------
// orchestration
// ---------------------------------------------------------------------------

async function markIngestFailed(db: Db, runId: string, message: string): Promise<void> {
  // The cursor is deliberately left alone so a retry resumes where this stopped.
  await db
    .from('runs')
    .update({ status: 'ingest_failed', error: message.slice(0, 2000) })
    .eq('id', runId)
}

/**
 * Asks the continuation route to pick up where this invocation stopped.
 *
 * The route answers immediately and does its work in `after()`, so this call
 * returns in milliseconds. If it fails, the run simply stays `ingesting` with a
 * valid cursor and the Runs page's "Sync now" resumes it.
 */
async function requestContinuation(runId: string): Promise<boolean> {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL
  const secret = process.env.INTERNAL_API_SECRET

  if (!baseUrl || !secret) {
    console.warn(
      `[ingest] cannot continue run ${runId}: NEXT_PUBLIC_APP_URL or INTERNAL_API_SECRET is unset.`,
    )
    return false
  }

  try {
    await fetch(`${baseUrl.replace(/\/$/, '')}/api/ingest/continue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-secret': secret },
      body: JSON.stringify({ runId }),
      signal: AbortSignal.timeout(10_000),
    })
    return true
  } catch (error) {
    console.error(`[ingest] continuation request failed for run ${runId}:`, error)
    return false
  }
}

/**
 * Ingests (or resumes ingesting) one run's dataset.
 *
 * Requires the run to be in `ingesting` — the caller claims it first, which is
 * what makes duplicate webhook deliveries and webhook-vs-poll races harmless.
 */
export async function ingestRun(db: Db, runId: string): Promise<IngestResult> {
  const base: IngestResult = {
    runId,
    status: 'ingesting',
    itemsProcessed: 0,
    leadsNew: 0,
    leadsMerged: 0,
    skipped: 0,
    lost: 0,
    replayed: 0,
    cursor: 0,
    continued: false,
  }

  const { data: run, error: runError } = await db
    .from('runs')
    .select('*')
    .eq('id', runId)
    .maybeSingle()

  if (runError) throw new Error(`Run lookup failed: ${runError.message}`)
  if (!run) throw new Error(`Run ${runId} not found.`)

  base.cursor = run.ingest_cursor

  if (run.status !== 'ingesting') {
    return {
      ...base,
      status: run.status as RunStatus,
      note: `Run is "${run.status}", not "ingesting" — another worker owns it.`,
    }
  }

  let cursor = run.ingest_cursor
  let itemCount = run.item_count
  let leadsNew = run.leads_new
  let leadsMerged = run.leads_merged
  let skippedTotal = run.items_skipped ?? 0

  let processedThisInvocation = 0
  let newThisInvocation = 0
  let mergedThisInvocation = 0
  let skipped = 0
  let lost = 0
  let replayed = 0

  try {
    const mapper = getMapper(run.source)

    let datasetId = run.apify_dataset_id
    if (!datasetId) {
      if (!run.apify_run_id) {
        throw new Error('Run has neither apify_dataset_id nor apify_run_id.')
      }
      const apifyRun = await getRun(run.apify_run_id)
      datasetId = apifyRun.defaultDatasetId
    }

    // Records which mapper produced these leads, so a later mapper fix can be
    // replayed over the archived payloads selectively.
    await db
      .from('runs')
      .update({ apify_dataset_id: datasetId, mapper_version: mapper.version })
      .eq('id', runId)

    let datasetTotal: number | null = null
    let complete = false

    while (processedThisInvocation < MAX_ITEMS_PER_INVOCATION) {
      // clean:false — with clean on, `items.length`, the cursor and `total`
      // live in three different spaces and the cursor cannot be exact. Empty
      // items are cheap to fetch and the mapper skips them anyway.
      const page = await getDatasetItems(datasetId, {
        offset: cursor,
        limit: DATASET_PAGE_SIZE,
        clean: false,
      })

      datasetTotal = page.total

      if (page.items.length === 0) {
        complete = true
        break
      }

      const pageStart = cursor

      for (let start = 0; start < page.items.length; start += BATCH_SIZE) {
        const chunk = page.items.slice(start, start + BATCH_SIZE)
        const baseIndex = pageStart + start

        // Only the first batch of an invocation can be a replay of work that
        // already landed but whose cursor write did not commit.
        const alreadyDone =
          processedThisInvocation === 0
            ? await fetchIngestedItemIndexes(
                db,
                run.id,
                baseIndex,
                baseIndex + chunk.length,
              )
            : new Set<number>()

        const mapped: CanonicalLeadInsert[] = []
        const itemIndexes: number[] = []

        chunk.forEach((raw, offset) => {
          const itemIndex = baseIndex + offset
          if (alreadyDone.has(itemIndex)) {
            replayed += 1
            return
          }

          const lead = mapper.mapItem(raw)
          if (lead) {
            mapped.push(lead)
            itemIndexes.push(itemIndex)
          } else {
            skipped += 1
          }
        })

        if (mapped.length) {
          const existing = await fetchExistingLeads(db, mapped)
          const plan = planBatch(mapped, existing)
          const outcome = await persistPlan(db, plan, {
            runId: run.id,
            segmentId: run.segment_id,
          })
          await writeLeadSources(db, mapped, itemIndexes, outcome, { runId: run.id })

          leadsNew += outcome.leadsNew
          leadsMerged += outcome.leadsMerged
          newThisInvocation += outcome.leadsNew
          mergedThisInvocation += outcome.leadsMerged
          lost += outcome.lost
        }

        // Cursor advances by RAW items consumed, per BATCH — a crash mid-page
        // resumes at this boundary instead of replaying up to 1000 items.
        cursor = baseIndex + chunk.length
        itemCount += chunk.length
        processedThisInvocation += chunk.length

        await db
          .from('runs')
          .update({
            item_count: itemCount,
            leads_new: leadsNew,
            leads_merged: leadsMerged,
            items_skipped: skippedTotal + skipped,
            ingest_cursor: cursor,
          })
          .eq('id', runId)
      }

      if (datasetTotal !== null && cursor >= datasetTotal) {
        complete = true
        break
      }

      // A short page means the dataset is exhausted (exact, because clean:false).
      if (page.items.length < DATASET_PAGE_SIZE) {
        complete = true
        break
      }
    }

    skippedTotal += skipped

    if (!complete) {
      const continued = await requestContinuation(runId)
      return {
        ...base,
        status: 'ingesting',
        itemsProcessed: processedThisInvocation,
        leadsNew: newThisInvocation,
        leadsMerged: mergedThisInvocation,
        skipped,
        lost,
        replayed,
        cursor,
        continued,
        note: continued
          ? 'Handed off to /api/ingest/continue.'
          : 'Continuation could not be requested; resume with Sync now.',
      }
    }

    // --- finalize ---------------------------------------------------------
    // The final status comes from Apify, not from the caller: a failed or
    // aborted run still ingests whatever partial data it produced.
    let finalStatus: RunStatus = 'ingested'
    let costActual: number | null = null
    let error: string | null = null
    let apifyStatusConfirmed = true

    if (run.apify_run_id) {
      try {
        const apifyRun = await getRun(run.apify_run_id)
        const mappedStatus = apifyStatusToRunStatus(apifyRun.status)

        if (mappedStatus !== 'succeeded' && mappedStatus !== 'running') {
          finalStatus = mappedStatus
          error = `Apify run ${apifyRun.status}. Ingested ${itemCount} partial item(s): ${leadsNew} new, ${leadsMerged} merged.`
        }

        costActual = apifyRun.usageTotalUsd
      } catch (apifyError) {
        apifyStatusConfirmed = false
        console.warn(
          `[ingest] could not read Apify run ${run.apify_run_id} for final status/cost:`,
          apifyError,
        )
      }
    }

    if (!apifyStatusConfirmed) {
      // Defaulting to 'ingested' here would present a FAILED Apify run as a
      // clean success. Stay `ingesting` with the reason recorded; sync's
      // stale-takeover picks it up and retries the finalize.
      const note =
        'Items ingested, but the Apify run could not be read to confirm its final status. Left ingesting for sync to re-check.'

      await db
        .from('runs')
        .update({
          item_count: itemCount,
          leads_new: leadsNew,
          leads_merged: leadsMerged,
          items_skipped: skippedTotal,
          ingest_cursor: cursor,
          error: note,
        })
        .eq('id', runId)

      return {
        ...base,
        status: 'ingesting',
        itemsProcessed: processedThisInvocation,
        leadsNew: newThisInvocation,
        leadsMerged: mergedThisInvocation,
        skipped,
        lost,
        replayed,
        cursor,
        continued: false,
        note,
      }
    }

    if (costActual === null && isPricedSource(run.source)) {
      const billable =
        datasetTotal !== null ? Math.max(itemCount, datasetTotal) : itemCount
      costActual = actualCostFromItemCount(run.source, billable)
    }

    await db
      .from('runs')
      .update({
        status: finalStatus,
        ingested_at: new Date().toISOString(),
        item_count: itemCount,
        leads_new: leadsNew,
        leads_merged: leadsMerged,
        items_skipped: skippedTotal,
        ingest_cursor: cursor,
        cost_actual: costActual,
        error,
      })
      .eq('id', runId)

    if (skipped > 0) {
      console.warn(`[ingest] run ${runId}: skipped ${skipped} unmappable item(s).`)
    }
    if (lost > 0) {
      console.error(`[ingest] run ${runId}: LOST ${lost} item(s) — see errors above.`)
    }
    if (replayed > 0) {
      console.log(`[ingest] run ${runId}: skipped ${replayed} already-ingested item(s) on resume.`)
    }

    return {
      ...base,
      status: finalStatus,
      itemsProcessed: processedThisInvocation,
      leadsNew: newThisInvocation,
      leadsMerged: mergedThisInvocation,
      skipped,
      lost,
      replayed,
      cursor,
      continued: false,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[ingest] run ${runId} failed:`, error)

    try {
      await markIngestFailed(db, runId, message)
    } catch (updateError) {
      console.error(`[ingest] could not mark run ${runId} failed:`, updateError)
    }

    return {
      ...base,
      status: 'ingest_failed',
      itemsProcessed: processedThisInvocation,
      leadsNew: newThisInvocation,
      leadsMerged: mergedThisInvocation,
      skipped,
      lost,
      replayed,
      cursor,
      continued: false,
      error: message,
    }
  }
}
