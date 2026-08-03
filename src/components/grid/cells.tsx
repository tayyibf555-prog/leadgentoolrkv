/**
 * Shared cell primitives for the leads grid.
 *
 * These chips are the canonical rendering of `email_status`, `verification_status`,
 * `runs.source` and `runs.status` for the whole app — the chat's run cards and the
 * runs page should import from here rather than growing their own colour maps.
 */

import * as React from 'react'

import { cn } from '@/lib/utils'

// --- email status -----------------------------------------------------------

const EMAIL_DOT_CLASS: Record<string, string> = {
  valid: 'bg-emerald-500',
  risky: 'bg-amber-500',
  catch_all: 'bg-amber-500',
  invalid: 'bg-red-500',
  unknown: 'bg-muted-foreground/40',
}

const EMAIL_LABEL: Record<string, string> = {
  valid: 'Valid',
  risky: 'Risky',
  catch_all: 'Catch-all',
  invalid: 'Invalid',
  unknown: 'Unknown',
}

export function emailStatusLabel(status: string): string {
  return EMAIL_LABEL[status] ?? status
}

/** The tiny colour dot that sits to the left of an address in the Email column. */
export function EmailStatusDot({
  status,
  className,
}: {
  status: string
  className?: string
}) {
  return (
    <span
      aria-hidden
      title={emailStatusLabel(status)}
      className={cn(
        'size-1.5 shrink-0 rounded-full',
        EMAIL_DOT_CLASS[status] ?? EMAIL_DOT_CLASS.unknown,
        className,
      )}
    />
  )
}

// --- verification -----------------------------------------------------------

const CHIP_BASE =
  'inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] leading-none font-medium whitespace-nowrap'

export function VerificationChip({
  status,
  score,
  className,
}: {
  status: string
  score?: number | null
  className?: string
}) {
  if (status === 'verified') {
    return (
      <span
        className={cn(
          CHIP_BASE,
          'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
          className,
        )}
      >
        Verified
        {typeof score === 'number' ? (
          <span className="tabular-nums opacity-70">{score}</span>
        ) : null}
      </span>
    )
  }

  if (status === 'verifying') {
    return (
      <span
        className={cn(CHIP_BASE, 'bg-blue-500/10 text-blue-700 dark:text-blue-400', className)}
      >
        <span aria-hidden className="relative flex size-1.5">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-blue-500 opacity-75" />
          <span className="relative inline-flex size-1.5 rounded-full bg-blue-500" />
        </span>
        Verifying
      </span>
    )
  }

  if (status === 'mismatch') {
    return (
      <span className={cn(CHIP_BASE, 'bg-red-500/10 text-red-700 dark:text-red-400', className)}>
        Mismatch
        {typeof score === 'number' ? (
          <span className="tabular-nums opacity-70">{score}</span>
        ) : null}
      </span>
    )
  }

  return (
    <span
      className={cn(CHIP_BASE, 'border border-border text-muted-foreground', className)}
    >
      Unverified
    </span>
  )
}

// --- sources ----------------------------------------------------------------

const SOURCE_LABEL: Record<string, string> = {
  leads_finder: 'B2B Database',
  linkedin_search: 'LinkedIn',
  linkedin_employees: 'LinkedIn',
  google_places: 'Maps',
  instagram: 'Instagram',
  verify_email: 'Email check',
  verify_linkedin: 'LinkedIn check',
  verify_website: 'Site check',
}

const SOURCE_CLASS: Record<string, string> = {
  leads_finder: 'bg-violet-500/10 text-violet-700 dark:text-violet-400',
  linkedin_search: 'bg-sky-500/10 text-sky-700 dark:text-sky-400',
  linkedin_employees: 'bg-sky-500/10 text-sky-700 dark:text-sky-400',
  google_places: 'bg-teal-500/10 text-teal-700 dark:text-teal-400',
  instagram: 'bg-pink-500/10 text-pink-700 dark:text-pink-400',
}

export function sourceLabel(source: string): string {
  return SOURCE_LABEL[source] ?? source
}

export function SourceBadge({
  source,
  className,
}: {
  source: string
  className?: string
}) {
  return (
    <span
      className={cn(
        CHIP_BASE,
        SOURCE_CLASS[source] ?? 'bg-muted text-muted-foreground',
        className,
      )}
    >
      {sourceLabel(source)}
    </span>
  )
}

// --- run status (exported for the runs page / chat run cards) ---------------

const RUN_STATUS_CLASS: Record<string, string> = {
  succeeded: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  ingested: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  running: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  ingesting: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  starting: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  failed: 'bg-red-500/10 text-red-700 dark:text-red-400',
  ingest_failed: 'bg-red-500/10 text-red-700 dark:text-red-400',
  timed_out: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  aborted: 'border border-border text-muted-foreground',
}

const RUN_STATUS_LABEL: Record<string, string> = {
  succeeded: 'Succeeded',
  ingested: 'Ingested',
  ingesting: 'Ingesting',
  running: 'Running',
  starting: 'Starting',
  failed: 'Failed',
  ingest_failed: 'Ingest failed',
  timed_out: 'Timed out',
  aborted: 'Aborted',
}

const ACTIVE_STATUSES = new Set(['starting', 'running', 'ingesting'])

export function RunStatusChip({
  status,
  className,
}: {
  status: string
  className?: string
}) {
  return (
    <span
      className={cn(
        CHIP_BASE,
        RUN_STATUS_CLASS[status] ?? 'bg-muted text-muted-foreground',
        className,
      )}
    >
      {ACTIVE_STATUSES.has(status) ? (
        <span aria-hidden className="relative flex size-1.5">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-75" />
          <span className="relative inline-flex size-1.5 rounded-full bg-current" />
        </span>
      ) : null}
      {RUN_STATUS_LABEL[status] ?? status}
    </span>
  )
}

// --- selection checkbox -----------------------------------------------------

/**
 * A presentational checkbox for grid rows.
 *
 * Deliberately not the Radix `Checkbox`: one Radix root per row costs real time
 * at 10k rows, and selection here is driven by a click handler on the whole
 * gutter cell (so shift-click ranges work), which means the control never needs
 * its own event wiring.
 */
export function GridCheckbox({
  checked,
  indeterminate,
  className,
}: {
  checked: boolean
  indeterminate?: boolean
  className?: string
}) {
  const active = checked || indeterminate

  return (
    <span
      aria-hidden
      className={cn(
        'grid size-3.5 shrink-0 place-items-center rounded-[3px] border transition-colors',
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-input bg-background',
        className,
      )}
    >
      {indeterminate ? (
        <span className="h-px w-2 rounded-full bg-current" />
      ) : checked ? (
        <svg
          viewBox="0 0 12 12"
          className="size-2.5"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.25}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M2.5 6.5 5 9l4.5-5.5" />
        </svg>
      ) : null}
    </span>
  )
}

// --- demo mode --------------------------------------------------------------

/**
 * Shown on every surface whose data came from `src/lib/demo-data.ts` rather than
 * Supabase. Deliberately amber and always visible — the demo must never be
 * mistaken for live data.
 */
export function SampleDataChip({ className }: { className?: string }) {
  return (
    <span
      title="Supabase returned no rows for the anon role. Live data appears here automatically once the service key and auth users are configured."
      className={cn(
        CHIP_BASE,
        'border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
        className,
      )}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-amber-500" />
      Sample data — live once keys connected
    </span>
  )
}

// --- formatting helpers -----------------------------------------------------

/** Compact relative time: "3m", "5h", "2d" — sized for a 32px grid row. */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—'
  const ms = now - new Date(iso).getTime()
  if (Number.isNaN(ms)) return '—'

  const mins = Math.floor(ms / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`

  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`

  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`

  const months = Math.floor(days / 30)
  return `${months}mo ago`
}

/** Long form for the detail sheet, where there is room for the real date. */
export function absoluteTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}
