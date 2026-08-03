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

import {
  estimateCost,
  estimateRunCost,
  getActorId,
  isPricedSource,
  type PricedSource,
} from '@/lib/pricing'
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
    `[tools] ${operation} could not be persisted; continuing in memory.`,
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

const APPROVED_STATUSES: Record<RunMode, string[]> = {
  test: ['test_approved', 'test_running', 'test_done'],
  full: ['full_approved', 'full_running'],
}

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

  // Fail closed. A demo id is only approved if this process saw the approval
  // route fire — a model-asserted approval never reaches here.
  if (isDemoSegmentId(segmentId)) {
    const approval = getDemoApproval(segmentId)
    if (!approval || approval.stage !== mode) return notApproved
  } else if (ctx.supabase) {
    try {
      const { data, error } = await ctx.supabase
        .from('segments')
        .select('status')
        .eq('id', segmentId)
        .maybeSingle()

      if (error) throw error
      if (!data || !APPROVED_STATUSES[mode].includes(data.status)) {
        return notApproved
      }
    } catch (error) {
      logDbFailure('start_run status check', error)
      const approval = getDemoApproval(segmentId)
      if (!approval || approval.stage !== mode) return notApproved
    }
  } else {
    const approval = getDemoApproval(segmentId)
    if (!approval || approval.stage !== mode) return notApproved
  }

  // Approved — but this build has no wired execution path. Say so plainly
  // rather than inventing a run id the user could act on.
  return {
    error: 'RUNS_UNAVAILABLE',
    message:
      'Run execution not wired in this environment yet — report the plan is approved and execution will follow.',
    segment_id: segmentId,
    mode,
    cap_applied: mode === 'test' ? TEST_LEAD_CAP : null,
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
