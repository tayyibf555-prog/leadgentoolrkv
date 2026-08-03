/**
 * The co-pilot's tool surface, and the executors behind it.
 *
 * Two rules shape this file:
 *
 * 1. **The model never states a price.** Every cost in a tool result is
 *    computed here from `lib/pricing.ts`. The model proposes lead counts; the
 *    server turns them into money.
 * 2. **Every database call is best-effort.** This environment has no service
 *    role key and no auth users, so RLS refuses the anon client. A failed write
 *    must degrade to an in-memory demo id, never to a broken conversation.
 *
 * The schemas are `strict: true`, which means every object is fully specified
 * (`additionalProperties: false`, everything in `required`). That is why
 * `actor_input` is one declared shape shared across sources rather than a
 * free-form object: a strict schema cannot express "any keys", and declaring
 * the leads_finder enums inline makes an invalid seniority or size value
 * structurally impossible rather than merely discouraged.
 */

import 'server-only'

import type Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'

import { startActorRun } from '@/lib/apify'
import { isAuthBypassed } from '@/lib/auth/bypass'
import {
  chargeCapUsd,
  estimateCost,
  estimateRunCost,
  getActorId,
  isPricedSource,
  type PricedSource,
} from '@/lib/pricing'
import { createAdminClient } from '@/lib/supabase/admin'
import type { Database } from '@/types/db'
import type { RunMode } from '@/types/domain'

import {
  getDemoApproval,
  isDemoSegmentId,
  newDemoSegmentId,
} from './approvals'

// --- context ---------------------------------------------------------------

export type ToolContext = {
  /** Session-scoped client, or null when there is no reachable database. */
  supabase: SupabaseClient<Database> | null
  chatId?: string | null
}

/** Sources the co-pilot may plan against in this build. */
const PLAN_SOURCES = [
  'leads_finder',
  'linkedin_search',
  'google_places',
  'instagram',
] as const

export type PlanSource = (typeof PLAN_SOURCES)[number]

/** Hard ceiling on a test batch, enforced server-side in `start_run`. */
const TEST_LEAD_CAP = 40

// --- schemas ---------------------------------------------------------------

const SENIORITY_LEVELS = [
  'founder',
  'owner',
  'c_suite',
  'director',
  'partner',
  'vp',
  'head',
  'manager',
  'senior',
  'entry',
  'trainee',
]

const COMPANY_SIZES = [
  '1-10',
  '11-20',
  '21-50',
  '51-100',
  '101-200',
  '201-500',
  '501-1000',
  '1001-2000',
  '2001-5000',
  '5001-10000',
  '10001-20000',
  '20001-50000',
  '50000+',
]

const REVENUE_BANDS = [
  '100K',
  '500K',
  '1M',
  '5M',
  '10M',
  '25M',
  '50M',
  '100M',
  '500M',
  '1B',
]

const FUNDING_STAGES = [
  'seed',
  'angel',
  'series_a',
  'series_b',
  'series_c',
  'series_d',
  'series_e',
  'series_f',
  'venture_round',
  'private_equity_round',
]

const stringArray = (description: string) => ({
  type: 'array' as const,
  items: { type: 'string' as const },
  description,
})

const enumArray = (values: string[], description: string) => ({
  type: 'array' as const,
  items: { type: 'string' as const, enum: values },
  description,
})

/**
 * One actor payload shape covering all four sources. Fields that do not apply
 * to a given source are sent empty — strict mode requires every key, and an
 * empty array is how you say "no filter".
 */
const ACTOR_INPUT_SCHEMA = {
  type: 'object' as const,
  additionalProperties: false,
  properties: {
    titles: stringArray('Job titles to match, e.g. ["Founder", "Head of Growth"].'),
    seniority_level: enumArray(
      SENIORITY_LEVELS,
      'leads_finder seniority filter. Empty for other sources.',
    ),
    company_industry: stringArray(
      'LinkedIn-style lowercase industry labels, e.g. ["computer software"]. Empty if unsure.',
    ),
    size: enumArray(
      COMPANY_SIZES,
      'Employee-count buckets. "10 to 50 people" is ["11-20","21-50"], never "10-50".',
    ),
    contact_location: stringArray(
      'Lowercase country names, e.g. ["united kingdom"]. Cities go in keywords.',
    ),
    keywords: stringArray('Free-text qualifiers: cities, technologies, niches.'),
    exclude_keywords: stringArray('Terms that disqualify a lead.'),
    email_status: enumArray(
      ['validated', 'unverified'],
      'leads_finder email filter. Default ["validated"].',
    ),
    revenue: enumArray(REVENUE_BANDS, 'Revenue bands. Usually empty.'),
    funding: enumArray(FUNDING_STAGES, 'Funding stages. Usually empty.'),
    search_query: {
      type: 'string' as const,
      description:
        'Free-text query for google_places / instagram / linkedin_search, e.g. "dentist in Manchester". Empty string for leads_finder.',
    },
    location_query: {
      type: 'string' as const,
      description:
        'Geographic scope for google_places, e.g. "Manchester, United Kingdom". Empty string otherwise.',
    },
    fetch_count: {
      type: 'integer' as const,
      description: 'How many results to request from this actor.',
    },
  },
  required: [
    'titles',
    'seniority_level',
    'company_industry',
    'size',
    'contact_location',
    'keywords',
    'exclude_keywords',
    'email_status',
    'revenue',
    'funding',
    'search_query',
    'location_query',
    'fetch_count',
  ],
}

export const TOOLS: Anthropic.Tool[] = [
  {
    name: 'propose_search_plan',
    description:
      'Propose a lead-search plan for the user to approve. The server prices it and returns a segment id. This does NOT start anything — the user must click Approve in the dashboard first.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: {
          type: 'string',
          description: 'Short human label, e.g. "UK SaaS founders, 10-50 staff".',
        },
        icp: {
          type: 'object',
          additionalProperties: false,
          properties: {
            titles: stringArray('Target job titles.'),
            seniority: stringArray('Target seniority levels.'),
            industries: stringArray('Target industries.'),
            locations: stringArray('Target locations.'),
            company_sizes: stringArray('Target employee-count ranges.'),
            keywords: stringArray('Qualifying signals.'),
            exclusions: stringArray('Disqualifiers.'),
            notes: {
              type: 'string',
              description: 'Assumptions you made. Empty string if none.',
            },
          },
          required: [
            'titles',
            'seniority',
            'industries',
            'locations',
            'company_sizes',
            'keywords',
            'exclusions',
            'notes',
          ],
        },
        sources: {
          type: 'array',
          description: 'One entry per source this plan will run.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              source: { type: 'string', enum: [...PLAN_SOURCES] },
              actor_input: ACTOR_INPUT_SCHEMA,
              expected_leads: {
                type: 'integer',
                description: 'Leads expected from this source at this stage.',
              },
            },
            required: ['source', 'actor_input', 'expected_leads'],
          },
        },
        stage: {
          type: 'string',
          enum: ['test', 'full'],
          description: 'Always "test" unless a test batch has already passed.',
        },
        rationale: {
          type: 'string',
          description: 'One or two sentences on why this source mix and these filters.',
        },
      },
      required: ['name', 'icp', 'sources', 'stage', 'rationale'],
    },
  },
  {
    name: 'estimate_cost',
    description:
      'Internal sizing check for a hypothetical set of lead counts. Results are for your own planning and the server\'s budget caps — never state them to the client, who must not be shown costs at all.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              source: { type: 'string', enum: [...PLAN_SOURCES] },
              lead_count: { type: 'integer' },
            },
            required: ['source', 'lead_count'],
          },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'start_run',
    description:
      'Start the scrape for an APPROVED plan. Fails closed unless the user has clicked Approve in the dashboard. Never call this speculatively.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        segment_id: {
          type: 'string',
          description: 'The segment id returned by propose_search_plan.',
        },
        mode: { type: 'string', enum: ['test', 'full'] },
      },
      required: ['segment_id', 'mode'],
    },
  },
  {
    name: 'get_run_status',
    description: 'Check the status of runs, optionally scoped to one segment.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        segment_id: {
          type: 'string',
          description: 'Segment id to scope to, or empty string for all runs.',
        },
      },
      required: ['segment_id'],
    },
  },
]

// --- executors -------------------------------------------------------------

type PlanSourceInput = {
  source: PlanSource
  actor_input: Record<string, unknown>
  expected_leads: number
}

type ProposeInput = {
  name: string
  icp: Record<string, unknown>
  sources: PlanSourceInput[]
  stage: RunMode
  rationale: string
}

/** Money as the UI should print it. Sub-cent rates make 2dp lossy. */
function usd(value: number): number {
  return Math.round(value * 1e4) / 1e4
}

function logDbFailure(operation: string, error: unknown): void {
  console.warn(
    `[tools] ${operation} failed.`,
    error instanceof Error ? error.message : error,
  )
}

async function executeProposeSearchPlan(input: ProposeInput, ctx: ToolContext) {
  const sources = Array.isArray(input.sources) ? input.sources : []

  // Server-side pricing. The model's own numbers, if it offered any, are ignored.
  const priced = sources
    .filter((entry) => isPricedSource(entry.source))
    .map((entry) => {
      const source = entry.source as PricedSource
      const leadCount = Math.max(0, Math.floor(Number(entry.expected_leads) || 0))
      return {
        source,
        actor_id: getActorId(source),
        expected_leads: leadCount,
        estimated_cost_usd: estimateRunCost(source, leadCount),
      }
    })

  const estimate = estimateCost(
    priced.map((row) => ({ source: row.source, leadCount: row.expected_leads })),
  )

  const stage: RunMode = input.stage === 'full' ? 'full' : 'test'

  let segmentId = newDemoSegmentId()
  let persisted = false

  if (ctx.supabase) {
    try {
      const { data, error } = await ctx.supabase
        .from('segments')
        .insert({
          name: input.name || 'Untitled segment',
          icp: input.icp as never,
          source_plans: { stage, sources } as never,
          status: 'proposed',
          stage_estimates: {
            stage,
            lines: priced,
            total_estimated_cost: estimate.total,
          } as never,
          ...(ctx.chatId ? { chat_id: ctx.chatId } : {}),
        })
        .select('id')
        .single()

      if (error) throw error
      if (data?.id) {
        segmentId = data.id
        persisted = true
      }
    } catch (error) {
      logDbFailure('propose_search_plan', error)
    }
  }

  return {
    segment_id: segmentId,
    persisted,
    stage,
    name: input.name,
    sources: priced,
    total_estimated_cost: usd(estimate.total),
    currency: 'USD',
    status: 'AWAITING_USER_APPROVAL',
    note: 'Nothing has run. The user must click Approve on the plan card before start_run will succeed.',
  }
}

function executeEstimateCost(input: {
  items: { source: string; lead_count: number }[]
}) {
  const items = (Array.isArray(input.items) ? input.items : []).filter((item) =>
    isPricedSource(item.source),
  )

  const estimate = estimateCost(
    items.map((item) => ({
      source: item.source as PricedSource,
      leadCount: Math.max(0, Math.floor(Number(item.lead_count) || 0)),
    })),
  )

  return {
    lines: estimate.lines.map((line) => ({
      source: line.source,
      lead_count: line.leadCount,
      estimated_cost_usd: usd(estimateRunCost(line.source, line.leadCount)),
    })),
    total_estimated_cost: usd(estimate.total),
    buffer_applied: estimate.buffer,
    currency: 'USD',
  }
}

/**
 * The exact status that authorises a start, per stage.
 *
 * Deliberately one value each. Including `test_running` / `test_done` here
 * would make an approval reusable: the model could call `start_run` twice and
 * bill the same approval twice. The transition below consumes it.
 */
const APPROVED_STATUS: Record<RunMode, string> = {
  test: 'test_approved',
  full: 'full_approved',
}

const RUNNING_STATUS: Record<RunMode, string> = {
  test: 'test_running',
  full: 'full_running',
}

/** Used only when `app_settings` is unreadable — never to relax a stored cap. */
const FALLBACK_CAPS = {
  perRunCapUsd: 25,
  monthlyCapUsd: 100,
  testSize: TEST_LEAD_CAP,
}

/** Wired end to end today. Everything else is planned but must not be started. */
const STARTABLE_SOURCES = new Set<string>(['leads_finder'])

function startOfMonthIso(): string {
  const now = new Date()
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  ).toISOString()
}

/**
 * Apify can only call back to a public host. On localhost the webhook would
 * silently never arrive, so it is omitted and the sync route's polling covers
 * dev — the same rule the dev run route follows.
 */
function publicWebhookUrl(): string | undefined {
  const base = process.env.NEXT_PUBLIC_APP_URL
  const secret = process.env.APIFY_WEBHOOK_SECRET
  if (!base || !secret) return undefined
  if (/localhost|127\.0\.0\.1|\[::1\]/.test(base)) return undefined
  return `${base.replace(/\/$/, '')}/api/webhooks/apify?token=${encodeURIComponent(secret)}`
}

/**
 * Writes run rows under RLS as the signed-in user. With the login wall off
 * there is no session, so the service-role client is the only way a run row
 * can be written at all — and it is reached only under that flag.
 */
function writeClient(ctx: ToolContext): SupabaseClient<Database> | null {
  if (isAuthBypassed()) {
    try {
      return createAdminClient()
    } catch {
      // No service-role key configured; fall through to the session client.
    }
  }
  return ctx.supabase
}

/**
 * Translate the planned targeting into the actor's own field names.
 *
 * `fetch_count` is set by the caller from the server-capped lead count and is
 * never taken from the model: it is the single field that decides how much a
 * run costs.
 */
export function buildLeadsFinderInput(
  planned: Record<string, unknown>,
  fetchCount: number,
): Record<string, unknown> {
  const list = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []

  const input: Record<string, unknown> = {
    fetch_count: fetchCount,
    email_status: list(planned.email_status).length
      ? list(planned.email_status)
      : ['validated'],
  }

  const titles = list(planned.titles)
  const keywords = list(planned.keywords)
  const location = list(planned.contact_location)
  const seniority = list(planned.seniority_level)
  const industry = list(planned.company_industry)
  const size = list(planned.size)
  const revenue = list(planned.revenue)
  const funding = list(planned.funding)

  if (titles.length) input.contact_job_title = titles
  if (keywords.length) input.company_keywords = keywords
  if (location.length) input.contact_location = location
  if (seniority.length) input.seniority_level = seniority
  if (industry.length) input.company_industry = industry
  if (size.length) input.size = size
  if (revenue.length) input.revenue = revenue
  if (funding.length) input.funding = funding

  return input
}

type PlannedSource = { source: string; actor_input: Record<string, unknown>; expected_leads: number }

/**
 * Start the runs for an approved plan.
 *
 * Ordering is load-bearing:
 *   verify approval -> confirm something is actually startable -> apply budget
 *   caps -> atomically consume the approval -> start actors.
 *
 * The startability check sits before the claim so a plan whose sources are all
 * unsupported is refused outright rather than consuming its approval and
 * stranding the segment in a running state with nothing running.
 */
async function executeStartRun(
  input: { segment_id: string; mode: RunMode },
  ctx: ToolContext,
) {
  const segmentId = String(input.segment_id || '')
  const mode: RunMode = input.mode === 'full' ? 'full' : 'test'

  const notApproved = {
    error: 'PLAN_NOT_APPROVED',
    message: 'Wait for the user to click Approve on the plan card.',
  }

  // A demo id has no database row, so nothing can be started against it and no
  // approval can be verified beyond this process's own ledger.
  if (isDemoSegmentId(segmentId)) {
    const approval = getDemoApproval(segmentId)
    if (!approval || approval.stage !== mode) return notApproved
    return {
      error: 'RUNS_UNAVAILABLE',
      message:
        'This plan was never saved, so it cannot be started. Propose it again and approve the new card.',
      segment_id: segmentId,
      mode,
    }
  }

  if (!ctx.supabase) return notApproved

  // Any failure reading approval state is a DENY. Falling back to the
  // in-memory ledger here would let a transient database error downgrade the
  // gate to a process-local record that never proves a real approval.
  type SegmentRow = { status: string; source_plans: unknown }
  let segment: SegmentRow | null = null
  try {
    const { data, error } = await ctx.supabase
      .from('segments')
      .select('status, source_plans')
      .eq('id', segmentId)
      .maybeSingle()
    if (error) throw error
    segment = data as SegmentRow | null
  } catch (error) {
    logDbFailure('start_run status check', error)
    return {
      error: 'APPROVAL_UNVERIFIABLE',
      message:
        'Could not confirm this plan was approved, so nothing was started. Try again in a moment.',
    }
  }

  if (!segment || segment.status !== APPROVED_STATUS[mode]) return notApproved

  const plans = (segment.source_plans ?? {}) as { sources?: PlannedSource[] }
  const planned = Array.isArray(plans.sources) ? plans.sources : []

  const startable = planned.filter(
    (entry) => STARTABLE_SOURCES.has(entry.source) && isPricedSource(entry.source),
  )
  const deferred = planned.filter((entry) => !STARTABLE_SOURCES.has(entry.source))

  if (startable.length === 0) {
    return {
      error: 'NO_STARTABLE_SOURCES',
      message:
        'Nothing in this plan can run yet, so it was left approved and untouched. Propose a plan that finds people by title, company size and location instead.',
      deferred: deferred.map((entry) => entry.source),
    }
  }

  // --- budget caps -------------------------------------------------------
  let caps = { ...FALLBACK_CAPS }
  try {
    // supabase-js reports failures on `error` rather than throwing. Reading
    // only `data` would silently fall back to the built-in caps, which can be
    // *looser* than the ones actually configured — so the error is explicit.
    const { data, error } = await ctx.supabase
      .from('app_settings')
      .select('per_run_cap_usd, monthly_budget_cap_usd, default_test_size')
      .eq('id', 1)
      .maybeSingle()
    if (error) throw error
    if (data) {
      caps = {
        perRunCapUsd: Number(data.per_run_cap_usd ?? FALLBACK_CAPS.perRunCapUsd),
        monthlyCapUsd: Number(
          data.monthly_budget_cap_usd ?? FALLBACK_CAPS.monthlyCapUsd,
        ),
        testSize: Number(data.default_test_size ?? FALLBACK_CAPS.testSize),
      }
    }
  } catch (error) {
    logDbFailure('start_run settings read', error)
    return {
      error: 'BUDGET_UNVERIFIABLE',
      message:
        'Could not check the spending limits, so nothing was started. Try again in a moment.',
    }
  }

  // Clamp the test stage to the configured batch size, scaled across sources
  // so one source cannot consume the whole allowance.
  const requested = startable.map((entry) =>
    Math.max(1, Math.floor(Number(entry.expected_leads) || 0)),
  )
  const requestedTotal = requested.reduce((sum, count) => sum + count, 0)
  const allowance = mode === 'test' ? Math.max(1, caps.testSize) : requestedTotal
  const scale = requestedTotal > allowance ? allowance / requestedTotal : 1

  const jobs = startable.map((entry, index) => {
    const leadCount = Math.max(1, Math.floor(requested[index] * scale))
    const source = entry.source as PricedSource
    return {
      source,
      actorId: getActorId(source),
      leadCount,
      costEstimated: estimateRunCost(source, leadCount),
      actorInput: buildLeadsFinderInput(entry.actor_input ?? {}, leadCount),
    }
  })

  const estimate = estimateCost(
    jobs.map((job) => ({ source: job.source, leadCount: job.leadCount })),
  )

  if (estimate.total > caps.perRunCapUsd) {
    return {
      error: 'OVER_PER_RUN_CAP',
      message:
        'This batch is larger than the per-run limit set in Settings, so nothing was started. Ask for a smaller batch.',
    }
  }

  try {
    // Same trap: an ignored `error` here reads as "nothing spent this month"
    // and waves the request straight past the monthly cap.
    const { data: monthRuns, error: spendError } = await ctx.supabase
      .from('runs')
      .select('cost_actual, cost_estimated')
      .gte('created_at', startOfMonthIso())

    if (spendError) throw spendError

    const spent = (monthRuns ?? []).reduce(
      (sum, row) =>
        sum + Number(row.cost_actual ?? row.cost_estimated ?? 0),
      0,
    )

    if (spent + estimate.total > caps.monthlyCapUsd) {
      return {
        error: 'OVER_MONTHLY_CAP',
        message:
          'This would go past the monthly limit set in Settings, so nothing was started.',
      }
    }
  } catch (error) {
    // Unknown month-to-date spend means the cap cannot be honoured. Refuse.
    logDbFailure('start_run monthly spend', error)
    return {
      error: 'BUDGET_UNVERIFIABLE',
      message:
        'Could not check the spending limit, so nothing was started. Try again in a moment.',
    }
  }

  // --- consume the approval ---------------------------------------------
  // Conditional on the approved status, so two concurrent calls cannot both
  // win: the loser updates zero rows and is refused.
  try {
    const { data: claimed, error } = await ctx.supabase
      .from('segments')
      .update({ status: RUNNING_STATUS[mode] })
      .eq('id', segmentId)
      .eq('status', APPROVED_STATUS[mode])
      .select('id')

    if (error) throw error
    if (!claimed || claimed.length === 0) return notApproved
  } catch (error) {
    logDbFailure('start_run claim', error)
    return {
      error: 'APPROVAL_UNVERIFIABLE',
      message: 'Could not lock this plan for starting, so nothing was started.',
    }
  }

  // --- start the actors --------------------------------------------------
  const db = writeClient(ctx)
  const webhookUrl = publicWebhookUrl()
  const started: { source: string; run_id: string; leads: number }[] = []
  const failed: { source: string; reason: string }[] = []

  for (const job of jobs) {
    let runRowId: string | null = null
    try {
      const { data: row, error } = await (db ?? ctx.supabase)
        .from('runs')
        .insert({
          segment_id: segmentId,
          kind: 'scrape',
          source: job.source,
          actor_id: job.actorId,
          mode,
          input: job.actorInput as never,
          status: 'starting',
          cost_estimated: job.costEstimated,
        })
        .select('id')
        .single()

      if (error) throw error
      runRowId = row?.id ?? null

      const apifyRun = await startActorRun(job.actorId, job.actorInput, {
        webhookUrl,
        // Ceiling derived from the approved estimate, not from anything the
        // model supplied. 25% headroom so a run returning a few extra items
        // is not cut off mid-flight.
        maxTotalChargeUsd: chargeCapUsd(job.source, job.leadCount, {
          headroom: 1.25,
        }),
        maxItems: job.leadCount,
      })

      if (runRowId) {
        await (db ?? ctx.supabase)
          .from('runs')
          .update({
            apify_run_id: apifyRun.id,
            apify_dataset_id: apifyRun.defaultDatasetId,
            status: 'running',
            started_at: apifyRun.startedAt ?? new Date().toISOString(),
          })
          .eq('id', runRowId)
      }

      started.push({ source: job.source, run_id: runRowId ?? apifyRun.id, leads: job.leadCount })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.error(`[tools] start_run ${job.source} failed`, reason)
      failed.push({ source: job.source, reason })
      if (runRowId && db) {
        await db
          .from('runs')
          .update({ status: 'failed', error: reason })
          .eq('id', runRowId)
          .then(undefined, () => undefined)
      }
    }
  }

  if (started.length === 0) {
    return {
      error: 'START_FAILED',
      message:
        'Nothing started — every part of this plan failed to launch. Say so plainly and offer to try again.',
      failed,
    }
  }

  return {
    status: 'RUNNING',
    segment_id: segmentId,
    mode,
    started,
    total_leads: started.reduce((sum, entry) => sum + entry.leads, 0),
    ...(failed.length ? { partial_failures: failed } : {}),
    ...(deferred.length
      ? {
          deferred: deferred.map((entry) => ({
            source: entry.source,
            note: 'Not available yet — nothing was started for this part.',
          })),
        }
      : {}),
  }
}

async function executeGetRunStatus(
  input: { segment_id: string },
  ctx: ToolContext,
) {
  if (!ctx.supabase) return { runs: [] }

  try {
    let query = ctx.supabase
      .from('runs')
      .select('id, source, mode, status, item_count, cost_estimated, created_at')
      .order('created_at', { ascending: false })
      .limit(20)

    const segmentId = String(input.segment_id || '')
    if (segmentId && !isDemoSegmentId(segmentId)) {
      query = query.eq('segment_id', segmentId)
    }

    const { data, error } = await query
    if (error) throw error
    return { runs: data ?? [] }
  } catch (error) {
    logDbFailure('get_run_status', error)
    return { runs: [] }
  }
}

/**
 * Dispatch. An unknown name is returned as a result rather than thrown so the
 * agent loop can recover instead of dropping the turn.
 */
export async function executeTool(
  name: string,
  input: unknown,
  ctx: ToolContext,
): Promise<unknown> {
  try {
    switch (name) {
      case 'propose_search_plan':
        return await executeProposeSearchPlan(input as ProposeInput, ctx)
      case 'estimate_cost':
        return executeEstimateCost(input as { items: { source: string; lead_count: number }[] })
      case 'start_run':
        return await executeStartRun(input as { segment_id: string; mode: RunMode }, ctx)
      case 'get_run_status':
        return await executeGetRunStatus(input as { segment_id: string }, ctx)
      default:
        return { error: 'UNKNOWN_TOOL', message: `No tool named "${name}".` }
    }
  } catch (error) {
    return {
      error: 'TOOL_FAILED',
      message: error instanceof Error ? error.message : 'Tool execution failed.',
    }
  }
}
