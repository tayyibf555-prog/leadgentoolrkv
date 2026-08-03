'use client'

/**
 * The plan card — the approval gate as the client experiences it.
 *
 * This is a **client-facing** surface, so it shows targeting and nothing else:
 * who will be found, and roughly how many. Costs, per-source breakdowns, actor
 * names, and the model's reasoning are all deliberately absent. The server
 * still computes and stores every cost for budget caps — see the
 * `propose_search_plan` executor — this component simply never renders them.
 *
 * The batch size prefers the server's echoed plan and falls back to the
 * proposed input, so the card reads correctly the instant it appears rather
 * than waiting on the tool result.
 */

import { useState } from 'react'
import { CheckIcon, LoaderIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type PlanInput = {
  name?: string
  stage?: string
  rationale?: string
  icp?: {
    titles?: string[]
    seniority?: string[]
    industries?: string[]
    locations?: string[]
    company_sizes?: string[]
    keywords?: string[]
    exclusions?: string[]
    notes?: string
  }
  sources?: { source: string; expected_leads?: number }[]
}

export type PlanResult = {
  segment_id?: string
  stage?: string
  status?: string
  /** Computed and stored server-side for budget caps — never displayed here. */
  total_estimated_cost?: number
  sources?: {
    source: string
    expected_leads: number
    estimated_cost_usd: number
  }[]
}

/**
 * Chip values arrive as the actor's own vocabulary — `c_suite`, `11-20`. The
 * labels were already mapped for the client; the values are shown to the same
 * person and need the same treatment.
 */
const VALUE_OVERRIDES: Record<string, string> = {
  c_suite: 'C-suite',
  vp: 'VP',
  ceo: 'CEO',
  saas: 'SaaS',
}

function formatChipValue(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return trimmed

  const override = VALUE_OVERRIDES[trimmed.toLowerCase()]
  if (override) return override

  // Employee bands read as ranges, so they get a proper en dash.
  if (/^\d+\s*-\s*\d+$/.test(trimmed)) return trimmed.replace(/\s*-\s*/, '–')

  const spaced = trimmed.replace(/_/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/** Targeting criteria — these read as "who we're looking for", so they stay. */
const ICP_GROUPS: { key: keyof NonNullable<PlanInput['icp']>; label: string }[] = [
  { key: 'titles', label: 'Titles' },
  { key: 'seniority', label: 'Seniority' },
  { key: 'locations', label: 'Location' },
  { key: 'company_sizes', label: 'Size' },
  { key: 'industries', label: 'Industry' },
  { key: 'keywords', label: 'Signals' },
  { key: 'exclusions', label: 'Exclude' },
]

export function PlanCard({
  input,
  result,
  onApprove,
  onRequestChanges,
  isStreaming = false,
  initialApproved = false,
  isSuperseded = false,
}: {
  input: PlanInput
  result?: PlanResult
  onApprove: (segmentId: string, stage: string) => Promise<void>
  onRequestChanges: () => void
  /** A turn in flight owns the request; approving into it orphans the stream. */
  isStreaming?: boolean
  /** Set when a reloaded transcript shows this plan was already approved. */
  initialApproved?: boolean
  /**
   * A newer plan has replaced this one. Superseded cards stay visible as a
   * record of the conversation but must not be approvable — approving stale
   * targeting spends money on an ICP the user already moved away from.
   */
  isSuperseded?: boolean
}) {
  const [state, setState] = useState<'idle' | 'approving' | 'approved'>(
    initialApproved ? 'approved' : 'idle',
  )

  const stage = result?.stage ?? input.stage ?? 'test'
  const segmentId = result?.segment_id
  const icp = input.icp ?? {}

  const batch = result?.sources ?? input.sources ?? []
  const contactCount = batch.reduce(
    (sum, row) => sum + (Number(row.expected_leads) || 0),
    0,
  )

  const chips = ICP_GROUPS.flatMap(({ key, label }) => {
    const values = icp[key]
    if (!Array.isArray(values) || values.length === 0) return []
    return [{ label, values }]
  })

  async function handleApprove() {
    if (!segmentId || state !== 'idle' || isStreaming || isSuperseded) return
    setState('approving')
    try {
      await onApprove(segmentId, stage)
      setState('approved')
    } catch {
      setState('idle')
    }
  }

  return (
    <div
      className={cn(
        'my-3 overflow-hidden rounded-xl border bg-card shadow-sm',
        isSuperseded && 'opacity-60',
      )}
    >
      <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-3">
        <h3 className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-tight">
          {input.name || 'Proposed plan'}
        </h3>
        <span
          className={cn(
            'shrink-0 rounded-full border px-2 py-px text-[11px] font-medium',
            stage === 'test'
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
          )}
        >
          {stage === 'test' ? 'Test batch' : 'Full run'}
        </span>
      </div>

      {chips.length > 0 ? (
        <div className="space-y-1.5 px-4 py-3">
          {chips.map(({ label, values }) => (
            <div key={label} className="flex gap-2">
              <span className="w-14 shrink-0 pt-0.5 text-[11px] font-medium text-muted-foreground">
                {label}
              </span>
              <div className="flex flex-wrap gap-1">
                {values.map((value) => (
                  <span
                    key={value}
                    className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-foreground/80"
                  >
                    {formatChipValue(value)}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="border-t bg-muted/30 px-4 py-2.5">
        {contactCount > 0 ? (
          <p className="mb-2 text-[11.5px] text-muted-foreground">
            ≈{contactCount} contacts in this batch
          </p>
        ) : null}

        {isSuperseded ? (
          <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            Superseded
          </span>
        ) : (
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            onClick={handleApprove}
            disabled={!segmentId || state !== 'idle' || isStreaming}
          >
            {state === 'approved' ? (
              <>
                <CheckIcon className="size-3.5" />
                Approved
              </>
            ) : state === 'approving' ? (
              <>
                <LoaderIcon className="size-3.5 animate-spin" />
                Approving…
              </>
            ) : (
              <>Approve</>
            )}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onRequestChanges}
            disabled={state !== 'idle' || isStreaming}
          >
            Ask for changes
          </Button>
        </div>
        )}
      </div>
    </div>
  )
}
