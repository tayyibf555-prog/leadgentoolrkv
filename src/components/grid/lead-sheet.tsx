'use client'

import * as React from 'react'
import { ExternalLinkIcon } from 'lucide-react'

import type { LeadRow } from '@/lib/demo-data'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

import {
  EmailStatusDot,
  SourceBadge,
  VerificationChip,
  absoluteTime,
  emailStatusLabel,
} from './cells'

function Field({
  label,
  children,
  mono,
}: {
  label: string
  children: React.ReactNode
  mono?: boolean
}) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <span className="w-28 shrink-0 text-[11px] text-muted-foreground">{label}</span>
      <span
        className={cn(
          'min-w-0 flex-1 text-[12px] break-words',
          mono && 'font-mono text-[11px]',
        )}
      >
        {children}
      </span>
    </div>
  )
}

function Value({ value }: { value: string | null | undefined }) {
  return value?.trim() ? <>{value}</> : <span className="text-muted-foreground">—</span>
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
      {children}
    </h3>
  )
}

/**
 * The verification block.
 *
 * Real per-check rows live in `verification_results`; until that table is
 * populated this renders the score bar plus the identity fields the LinkedIn
 * check compares, and says plainly that the breakdown is a placeholder.
 */
function VerificationBreakdown({ lead }: { lead: LeadRow }) {
  const hasResult =
    lead.verification_status === 'verified' || lead.verification_status === 'mismatch'

  if (!hasResult) {
    return (
      <p className="rounded-md border border-dashed px-3 py-4 text-center text-[12px] text-muted-foreground">
        {lead.verification_status === 'verifying'
          ? 'Verification in progress — checks are still running.'
          : 'No verification yet.'}
      </p>
    )
  }

  const score = lead.verification_score ?? 0
  const isMismatch = lead.verification_status === 'mismatch'

  const rows: Array<[label: string, claimed: string | null, found: string | null]> = [
    ['Name', lead.full_name, lead.full_name],
    ['Title', lead.title, isMismatch ? null : lead.title],
    ['Company', lead.company, lead.company],
    ['Domain', lead.company_domain, lead.company_domain],
  ]

  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <div className="flex items-baseline justify-between">
          <span className="text-[11px] text-muted-foreground">Match score</span>
          <span className="text-[13px] font-semibold tabular-nums">{score}</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              'h-full rounded-full',
              isMismatch ? 'bg-red-500' : 'bg-emerald-500',
            )}
            style={{ width: `${Math.max(0, Math.min(100, score))}%` }}
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-md border">
        <div className="grid grid-cols-[72px_1fr_1fr] border-b bg-muted/40 px-2 py-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
          <span>Field</span>
          <span>Claimed</span>
          <span>Found</span>
        </div>
        {rows.map(([label, claimed, found]) => {
          const differs = (claimed ?? '') !== (found ?? '')
          return (
            <div
              key={label}
              className="grid grid-cols-[72px_1fr_1fr] items-center gap-1 border-b px-2 py-1 text-[11px] last:border-b-0"
            >
              <span className="text-muted-foreground">{label}</span>
              <span className="truncate" title={claimed ?? undefined}>
                {claimed ?? '—'}
              </span>
              <span
                className={cn('truncate', differs && 'text-red-600 dark:text-red-400')}
                title={found ?? undefined}
              >
                {found ?? 'not found'}
              </span>
            </div>
          )
        })}
      </div>

      <p className="text-[11px] text-muted-foreground">
        Placeholder breakdown — per-check rows render here once{' '}
        <code className="font-mono text-[10px]">verification_results</code> is populated.
      </p>
    </div>
  )
}

export function LeadDetailSheet({
  lead,
  open,
  onOpenChange,
}: {
  lead: LeadRow | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md">
        {lead ? (
          <>
            <SheetHeader className="pr-10">
              <SheetTitle>{lead.full_name?.trim() || 'Unnamed lead'}</SheetTitle>
              <SheetDescription>
                {[lead.title, lead.company].filter(Boolean).join(' · ') || 'No title on file'}
              </SheetDescription>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <VerificationChip
                  status={lead.verification_status}
                  score={lead.verification_score}
                />
                <SourceBadge source={lead.source} />
              </div>
            </SheetHeader>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              <section className="mb-4">
                <SectionTitle>Verification</SectionTitle>
                <VerificationBreakdown lead={lead} />
              </section>

              <section className="mb-4">
                <SectionTitle>Contact</SectionTitle>
                <div className="divide-y">
                  <Field label="Email">
                    {lead.email ? (
                      <span className="flex items-center gap-1.5">
                        <EmailStatusDot status={lead.email_status} />
                        <span className="min-w-0 break-all">{lead.email}</span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          ({emailStatusLabel(lead.email_status)})
                        </span>
                      </span>
                    ) : (
                      <Value value={null} />
                    )}
                  </Field>
                  <Field label="Phone">
                    <Value value={lead.phone} />
                  </Field>
                  <Field label="LinkedIn">
                    {lead.linkedin_url ? (
                      <a
                        href={lead.linkedin_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 break-all underline underline-offset-2 hover:text-foreground"
                      >
                        {lead.linkedin_slug ?? lead.linkedin_url}
                        <ExternalLinkIcon className="size-3 shrink-0" />
                      </a>
                    ) : (
                      <Value value={null} />
                    )}
                  </Field>
                  <Field label="Location">
                    <Value value={lead.location} />
                  </Field>
                </div>
              </section>

              <section className="mb-4">
                <SectionTitle>Company</SectionTitle>
                <div className="divide-y">
                  <Field label="Company">
                    <Value value={lead.company} />
                  </Field>
                  <Field label="Domain">
                    {lead.company_domain ? (
                      <a
                        href={`https://${lead.company_domain}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] break-all underline underline-offset-2 hover:text-foreground"
                      >
                        {lead.company_domain}
                        <ExternalLinkIcon className="size-3 shrink-0" />
                      </a>
                    ) : (
                      <Value value={null} />
                    )}
                  </Field>
                  <Field label="Industry">
                    <Value value={lead.industry} />
                  </Field>
                  <Field label="Size">
                    <Value value={lead.company_size} />
                  </Field>
                  <Field label="Website live">
                    {lead.website_live === null ? (
                      <Value value={null} />
                    ) : lead.website_live ? (
                      'Yes'
                    ) : (
                      'No'
                    )}
                  </Field>
                </div>
              </section>

              <section>
                <SectionTitle>Provenance</SectionTitle>
                <div className="divide-y">
                  <Field label="Kind">
                    <Value value={lead.kind} />
                  </Field>
                  <Field label="Added">{absoluteTime(lead.created_at)}</Field>
                  <Field label="Updated">{absoluteTime(lead.updated_at)}</Field>
                  <Field label="Verified at">{absoluteTime(lead.verified_at)}</Field>
                  <Field label="Run" mono>
                    <Value value={lead.run_id} />
                  </Field>
                  <Field label="Segment" mono>
                    <Value value={lead.segment_id} />
                  </Field>
                  <Field label="Lead ID" mono>
                    <Value value={lead.id} />
                  </Field>
                </div>
              </section>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
