'use client'

/**
 * The plan card — the approval gate as the user experiences it.
 *
 * It is a projection of two things: the `propose_search_plan` tool input (what
 * the model asked for) and the tool result (what the server priced and what id
 * it assigned). Costs are read exclusively from the result — the model's own
 * numbers never reach this component, because the server is the only thing
 * allowed to state a price.
 *
 * Until the result arrives the card renders in a pricing state rather than
 * showing a zero, so the demo never flashes a wrong number.
 */

import { useState } from 'react'
import {
  CameraIcon,
  CheckIcon,
  DatabaseIcon,
  LoaderIcon,
  MapPinIcon,
  UsersIcon,
  type LucideIcon,
} from 'lucide-react'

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
  total_estimated_cost?: number
  status?: string
  sources?: {
    source: string
    expected_leads: number
    estimated_cost_usd: number
  }[]
}

const SOURCE_META: Record<string, { label: string; icon: LucideIcon }> = {
  leads_finder: { label: 'B2B contact database', icon: DatabaseIcon },
  linkedin_search: { label: 'LinkedIn people search', icon: UsersIcon },
  google_places: { label: 'Google Maps local', icon: MapPinIcon },
  instagram: { label: 'Instagram profiles', icon: CameraIcon },
}

/** The ICP rows worth showing. Empty groups are dropped, not rendered blank. */
const ICP_GROUPS: { key: keyof NonNullable<PlanInput['icp']>; label: string }[] = [
  { key: 'titles', label: 'Titles' },
  { key: 'seniority', label: 'Seniority' },
  { key: 'locations', label: 'Location' },
  { key: 'company_sizes', label: 'Size' },
  { key: 'industries', label: 'Industry' },
  { key: 'keywords', label: 'Signals' },
  { key: 'exclusions', label: 'Exclude' },
]

function formatUsd(value: number): string {
  return value < 1 ? `$${value.toFixed(2)}` : `$${value.toFixed(2)}`
}

export function PlanCard({
  input,
  result,
  onApprove,
  onRequestChanges,
}: {
  input: PlanInput
  result?: PlanResult
  onApprove: (segmentId: string, stage: string) => Promise<void>
  onRequestChanges: () => void
}) {
  const [state, setState] = useState<'idle' | 'approving' | 'approved'>('idle')

  const stage = result?.stage ?? input.stage ?? 'test'
  const segmentId = result?.segment_id
  const priced = result?.sources ?? []
  const icp = input.icp ?? {}

  const chips = ICP_GROUPS.flatMap(({ key, label }) => {
    const values = icp[key]
    if (!Array.isArray(values) || values.length === 0) return []
    return [{ label, values }]
  })

  async function handleApprove() {
    if (!segmentId || state !== 'idle') return
    setState('approving')
    try {
      await onApprove(segmentId, stage)
      setState('approved')
    } catch {
      setState('idle')
    }
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="flex items-start gap-3 border-b bg-muted/40 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-[13px] font-semibold tracking-tight">
              {input.name || 'Proposed search plan'}
            </h3>
            <span
              className={cn(
                'shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium uppercase tracking-wide',
                stage === 'test'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
              )}
            >
              {stage === 'test' ? 'Test batch' : 'Full run'}
            </span>
          </div>
          {input.rationale ? (
            <p className="mt-1 text-[12px] leading-snug text-muted-foreground">
              {input.rationale}
            </p>
          ) : null}
        </div>
      </div>

      {chips.length > 0 ? (
        <div className="space-y-1.5 border-b px-4 py-3">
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
                    {value}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="px-4 py-3">
        {priced.length === 0 ? (
          <div className="flex items-center gap-2 py-1 text-[12px] text-muted-foreground">
            <LoaderIcon className="size-3.5 animate-spin" />
            Pricing the plan…
          </div>
        ) : (
          <>
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  <th className="pb-1.5 text-left font-medium">Source</th>
                  <th className="pb-1.5 text-right font-medium tabular-nums">Leads</th>
                  <th className="pb-1.5 text-right font-medium tabular-nums">Est. cost</th>
                </tr>
              </thead>
              <tbody>
                {priced.map((row) => {
                  const meta = SOURCE_META[row.source] ?? {
                    label: row.source,
                    icon: DatabaseIcon,
                  }
                  const Icon = meta.icon
                  return (
                    <tr key={row.source} className="border-t">
                      <td className="py-1.5">
                        <span className="flex items-center gap-1.5">
                          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate">{meta.label}</span>
                        </span>
                      </td>
                      <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                        {row.expected_leads}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {formatUsd(row.estimated_cost_usd)}
                      </td>
                    </tr>
                  )
                })}
                <tr className="border-t">
                  <td className="py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    Total
                  </td>
                  <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                    {priced.reduce((sum, row) => sum + row.expected_leads, 0)}
                  </td>
                  <td className="py-1.5 text-right text-[13px] font-semibold tabular-nums">
                    {formatUsd(result?.total_estimated_cost ?? 0)}
                  </td>
                </tr>
              </tbody>
            </table>

            <p className="mt-2 text-[11px] text-muted-foreground">
              Estimate includes a 1.2× buffer. Nothing runs until you approve.
            </p>
          </>
        )}
      </div>

      <div className="flex items-center gap-2 border-t bg-muted/30 px-4 py-2.5">
        <Button
          size="sm"
          onClick={handleApprove}
          disabled={!segmentId || state !== 'idle'}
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
            <>Approve {stage === 'test' ? 'test batch' : 'full run'}</>
          )}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={onRequestChanges}
          disabled={state !== 'idle'}
        >
          Ask for changes
        </Button>
      </div>
    </div>
  )
}
