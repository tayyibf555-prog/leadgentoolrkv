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
 *   page the dataset from `runs.ingest_cursor` (1000 at a time)
 *     -> map each item through the source's mapper
 *       -> per 500 mapped items: one batched lookup, then inserts + fill-null
 *          merges, plus a `lead_sources` row for EVERY item (new or merged)
 *     -> bump counters and the cursor after each batch, so a crash resumes
 *   after ~2000 items, hand off to /api/ingest/continue and return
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

/** Dataset items fetched per Apify request. */
const DATASET_PAGE_SIZE = 1000
/** Mapped items resolved against the DB per lookup+write cycle. */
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

/** Columns that back a unique index — dropped from a patch if filling one collides. */
const KEY_COLUMNS: MergeableColumn[] = ['email_norm', 'linkedin_slug']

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
  /** Items read from the dataset during THIS invocation. */
  itemsProcessed: number
  leadsNew: number
  leadsMerged: number
  skipped: number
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

type KeyMaps = {
  byEmail: Map<string, string>
  bySlug: Map<string, string>
  byNameCompany: Map<string, string>
}

/** Match priority: email beats LinkedIn beats name+domain. */
function findMatch(item: CanonicalLeadInsert, maps: KeyMaps): string | null {
  if (item.email_norm) {
    const id = maps.byEmail.get(item.email_norm)
    if (id) return id
  }
  if (item.linkedin_slug) {
    const id = maps.bySlug.get(item.linkedin_slug)
    if (id) return id
  }
  if (item.name_company_key) {
    const id = maps.byNameCompany.get(item.name_company_key)
    if (id) return id
  }
  return null
}

function registerKeys(
  maps: KeyMaps,
  target: string,
  keys: Partial<Record<MergeableColumn, unknown>>,
): void {
  if (typeof keys.email_norm === 'string') maps.byEmail.set(keys.email_norm, target)
  if (typeof keys.linkedin_slug === 'string') maps.bySlug.set(keys.linkedin_slug, target)
  if (typeof keys.name_company_key === 'string') {
    maps.byNameCompany.set(keys.name_company_key, target)
  }
}

/**
 * Splits a mapped batch into inserts and merges — pure, so the merge rules are
 * directly testable.
 *
 * Handles three cases:
 *   1. matches an existing lead      -> merge (fill-null patch)
 *   2. matches an earlier item in the same batch -> collapse onto that pending
 *      insert, so a batch containing the same person twice cannot self-conflict
 *      on the unique index
 *   3. no match (including keyless items) -> insert
 *
 * State evolves as it goes: once an item contributes an email to a lead, a
 * later item in the same batch carrying that email matches it too.
 */
export function planBatch(
  mapped: CanonicalLeadInsert[],
  existing: ExistingLeadRow[],
): BatchPlan {
  const maps: KeyMaps = {
    byEmail: new Map(),
    bySlug: new Map(),
    byNameCompany: new Map(),
  }

  /** Current column values per target, so repeated fills see earlier ones. */
  const state = new Map<string, Record<string, unknown>>()
  const merges = new Map<string, PlannedMerge>()
  const inserts: PlannedInsert[] = []

  for (const row of existing) {
    const target = `existing:${row.id}`
    state.set(target, { ...row })
    registerKeys(maps, target, row)
  }

  mapped.forEach((item, index) => {
    const matched = findMatch(item, maps)

    if (matched?.startsWith('existing:')) {
      const leadId = matched.slice('existing:'.length)
      const current = state.get(matched) ?? {}
      const patch = fillNullPatch(current, item)

      const planned = merges.get(leadId) ?? {
        leadId,
        patch: {},
        itemIndexes: [],
      }
      planned.patch = { ...planned.patch, ...patch }
      planned.itemIndexes.push(index)
      merges.set(leadId, planned)

      Object.assign(current, patch)
      state.set(matched, current)
      // A newly filled key must be visible to later items in this batch.
      registerKeys(maps, matched, patch)
      return
    }

    if (matched?.startsWith('insert:')) {
      const insertIndex = Number(matched.slice('insert:'.length))
      const planned = inserts[insertIndex]
      const current = state.get(matched) ?? {}
      const patch = fillNullPatch(current, item)

      Object.assign(planned.row, patch)
      Object.assign(current, patch)
      state.set(matched, current)
      registerKeys(maps, matched, patch)

      planned.itemIndexes.push(index)
      return
    }

    const insertIndex = inserts.length
    const target = `insert:${insertIndex}`
    const row = { ...item }

    inserts.push({ row, itemIndexes: [index] })
    state.set(target, { ...row })
    registerKeys(maps, target, row)
  })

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
    const { data, error } = await db
      .from('leads')
      .select(LEAD_LOOKUP_SELECT)
      .or(combined)

    if (error) throw new Error(`Lead lookup failed: ${error.message}`)
    collect(data)
    return [...byId.values()]
  }

  const lookups: { column: MergeableColumn; values: string[] }[] = []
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

function isUniqueViolation(error: { code?: string } | null): boolean {
  return error?.code === UNIQUE_VIOLATION
}

type BatchOutcome = {
  leadsNew: number
  leadsMerged: number
  /** itemIndex -> lead id, for the lead_sources rows. */
  leadIdByItem: Map<number, string>
}

async function applyMerge(
  db: Db,
  leadId: string,
  patch: LeadPatch,
): Promise<void> {
  if (Object.keys(patch).length === 0) return

  const { error } = await db.from('leads').update(patch).eq('id', leadId)
  if (!error) return

  if (!isUniqueViolation(error)) {
    throw new Error(`Lead merge failed (${leadId}): ${error.message}`)
  }

  // Filling a key collided with another lead that already owns it. The
  // non-key columns are still worth having, so retry without the keys rather
  // than lose the whole merge.
  const safePatch: LeadPatch = { ...patch }
  for (const column of KEY_COLUMNS) delete safePatch[column]
  if (Object.keys(safePatch).length === 0) return

  const { error: retryError } = await db
    .from('leads')
    .update(safePatch)
    .eq('id', leadId)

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

async function persistPlan(
  db: Db,
  plan: BatchPlan,
  context: { runId: string; segmentId: string | null },
): Promise<BatchOutcome> {
  const leadIdByItem = new Map<number, string>()
  let leadsNew = 0
  let leadsMerged = 0

  // --- inserts ------------------------------------------------------------
  // Ids are generated here rather than read back, so every row's id is known
  // without depending on the order PostgREST returns inserted rows in.
  const withIds = plan.inserts.map((planned) => ({
    planned,
    id: crypto.randomUUID(),
  }))

  if (withIds.length) {
    const rows = withIds.map(({ planned, id }) => ({
      ...planned.row,
      id,
      run_id: context.runId,
      segment_id: context.segmentId,
    }))

    const { error } = await db.from('leads').insert(rows)

    if (!error) {
      for (const { planned, id } of withIds) {
        leadsNew += 1
        for (const index of planned.itemIndexes) leadIdByItem.set(index, id)
      }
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
          leadsNew += 1
          for (const index of planned.itemIndexes) leadIdByItem.set(index, id)
          continue
        }

        if (!isUniqueViolation(rowError)) {
          throw new Error(`Lead insert failed: ${rowError.message}`)
        }

        const mergedId = await mergeConflictedInsert(db, planned)
        if (mergedId) {
          leadsMerged += planned.itemIndexes.length
          for (const index of planned.itemIndexes) leadIdByItem.set(index, mergedId)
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

  return { leadsNew, leadsMerged, leadIdByItem }
}

/** Provenance for every ingested item, merged or not. */
async function writeLeadSources(
  db: Db,
  mapped: CanonicalLeadInsert[],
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
      }
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)

  if (!rows.length) return

  const { error } = await db.from('lead_sources').insert(rows)
  if (error) throw new Error(`lead_sources insert failed: ${error.message}`)
}

// ---------------------------------------------------------------------------
// orchestration
// ---------------------------------------------------------------------------

async function markIngestFailed(
  db: Db,
  runId: string,
  message: string,
): Promise<void> {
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
      headers: {
        'Content-Type': 'application/json',
        'x-internal-secret': secret,
      },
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

  let processedThisInvocation = 0
  let newThisInvocation = 0
  let mergedThisInvocation = 0
  let skipped = 0

  try {
    const mapper = getMapper(run.source)

    let datasetId = run.apify_dataset_id
    if (!datasetId) {
      if (!run.apify_run_id) {
        throw new Error('Run has neither apify_dataset_id nor apify_run_id.')
      }
      const apifyRun = await getRun(run.apify_run_id)
      datasetId = apifyRun.defaultDatasetId
      await db.from('runs').update({ apify_dataset_id: datasetId }).eq('id', runId)
    }

    let datasetTotal = Number.POSITIVE_INFINITY
    let complete = false

    while (processedThisInvocation < MAX_ITEMS_PER_INVOCATION) {
      const page = await getDatasetItems(datasetId, {
        offset: cursor,
        limit: DATASET_PAGE_SIZE,
        clean: true,
      })

      datasetTotal = page.total

      const mapped: CanonicalLeadInsert[] = []
      for (const raw of page.items) {
        const lead = mapper.mapItem(raw)
        if (lead) mapped.push(lead)
        else skipped += 1
      }

      for (let offset = 0; offset < mapped.length; offset += BATCH_SIZE) {
        const batch = mapped.slice(offset, offset + BATCH_SIZE)
        const existing = await fetchExistingLeads(db, batch)
        const plan = planBatch(batch, existing)

        const outcome = await persistPlan(db, plan, {
          runId: run.id,
          segmentId: run.segment_id,
        })
        await writeLeadSources(db, batch, outcome, { runId: run.id })

        leadsNew += outcome.leadsNew
        leadsMerged += outcome.leadsMerged
        newThisInvocation += outcome.leadsNew
        mergedThisInvocation += outcome.leadsMerged
      }

      itemCount += page.items.length
      processedThisInvocation += page.items.length

      // Advance by the REQUESTED page size, not items.length: `clean=true`
      // filters after offset/limit are applied, so a short page mid-dataset is
      // normal and advancing by items.length would re-read rows forever.
      cursor = Math.min(cursor + DATASET_PAGE_SIZE, Math.max(datasetTotal, 0))

      await db
        .from('runs')
        .update({
          item_count: itemCount,
          leads_new: leadsNew,
          leads_merged: leadsMerged,
          ingest_cursor: cursor,
        })
        .eq('id', runId)

      if (cursor >= datasetTotal) {
        complete = true
        break
      }
    }

    if (!complete) {
      const continued = await requestContinuation(runId)
      return {
        ...base,
        status: 'ingesting',
        itemsProcessed: processedThisInvocation,
        leadsNew: newThisInvocation,
        leadsMerged: mergedThisInvocation,
        skipped,
        cursor,
        continued,
        note: continued
          ? 'Handed off to /api/ingest/continue.'
          : 'Continuation could not be requested; resume with Sync now.',
      }
    }

    // --- finalize ---------------------------------------------------------
    // The final status comes from Apify, not from the caller: a failed or
    // aborted run still ingests whatever partial data it produced, and this
    // keeps that truth in one place.
    let finalStatus: RunStatus = 'ingested'
    let costActual: number | null = null
    let error: string | null = null

    if (run.apify_run_id) {
      try {
        const apifyRun = await getRun(run.apify_run_id)
        const mapped = apifyStatusToRunStatus(apifyRun.status)

        if (mapped !== 'succeeded' && mapped !== 'running') {
          finalStatus = mapped
          error = `Apify run ${apifyRun.status}. Ingested ${itemCount} partial item(s): ${leadsNew} new, ${leadsMerged} merged.`
        }

        costActual = apifyRun.usageTotalUsd
      } catch (apifyError) {
        console.warn(
          `[ingest] could not read Apify run ${run.apify_run_id} for final status/cost:`,
          apifyError,
        )
      }
    }

    if (costActual === null && isPricedSource(run.source)) {
      const billable = Number.isFinite(datasetTotal)
        ? Math.max(itemCount, datasetTotal)
        : itemCount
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
        ingest_cursor: cursor,
        cost_actual: costActual,
        error,
      })
      .eq('id', runId)

    if (skipped > 0) {
      console.warn(`[ingest] run ${runId}: skipped ${skipped} unmappable item(s).`)
    }

    return {
      ...base,
      status: finalStatus,
      itemsProcessed: processedThisInvocation,
      leadsNew: newThisInvocation,
      leadsMerged: mergedThisInvocation,
      skipped,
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
      cursor,
      continued: false,
      error: message,
    }
  }
}
