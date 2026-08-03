'use client'

import * as React from 'react'
import type { ColumnDef } from '@tanstack/react-table'

import type { LeadRow } from '@/lib/demo-data'

import {
  EmailStatusDot,
  SourceBadge,
  VerificationChip,
  relativeTime,
} from './cells'

/** Ranking for the Verification column so sorting reads worst → best. */
const VERIFICATION_RANK: Record<string, number> = {
  mismatch: 0,
  unverified: 1,
  verifying: 2,
  verified: 3,
}

function displayName(lead: LeadRow): string {
  const composed = [lead.first_name, lead.last_name].filter(Boolean).join(' ').trim()
  return lead.full_name?.trim() || composed || '—'
}

/** One line of text clipped to the column width — the Sheets default. */
const Truncated = React.memo(function Truncated({
  value,
  className,
}: {
  value: string | null | undefined
  className?: string
}) {
  const text = value?.trim() ? value : '—'
  return (
    <span className={className} title={text === '—' ? undefined : text}>
      {text}
    </span>
  )
})

export const LEAD_COLUMNS: ColumnDef<LeadRow>[] = [
  {
    id: 'name',
    accessorFn: displayName,
    header: 'Name',
    size: 190,
    minSize: 110,
    cell: ({ getValue }) => (
      <Truncated value={getValue<string>()} className="font-medium" />
    ),
  },
  {
    id: 'title',
    accessorFn: (row) => row.title ?? '',
    header: 'Title',
    size: 180,
    minSize: 100,
    cell: ({ row }) => <Truncated value={row.original.title} />,
  },
  {
    id: 'company',
    accessorFn: (row) => row.company ?? '',
    header: 'Company',
    size: 180,
    minSize: 100,
    cell: ({ row }) => <Truncated value={row.original.company} />,
  },
  {
    id: 'company_domain',
    accessorFn: (row) => row.company_domain ?? '',
    header: 'Company domain',
    size: 165,
    minSize: 100,
    cell: ({ row }) => (
      <Truncated
        value={row.original.company_domain}
        className="font-mono text-[12px] text-muted-foreground"
      />
    ),
  },
  {
    id: 'email',
    accessorFn: (row) => row.email ?? '',
    header: 'Email',
    size: 245,
    minSize: 120,
    cell: ({ row }) => (
      <span className="flex min-w-0 items-center gap-1.5">
        <EmailStatusDot status={row.original.email_status} />
        <Truncated value={row.original.email} className="truncate" />
      </span>
    ),
  },
  {
    id: 'linkedin',
    accessorFn: (row) => row.linkedin_slug ?? row.linkedin_url ?? '',
    header: 'LinkedIn',
    size: 150,
    minSize: 100,
    cell: ({ row }) => {
      const url = row.original.linkedin_url
      if (!url) return <span className="text-muted-foreground">—</span>
      const label =
        row.original.linkedin_slug
          ? `in/${row.original.linkedin_slug}`
          : url.replace(/^https?:\/\/(www\.)?/, '')
      return (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={url}
          className="block truncate font-mono text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {label}
        </a>
      )
    },
  },
  {
    id: 'verification',
    accessorFn: (row) => VERIFICATION_RANK[row.verification_status] ?? 0,
    header: 'Verification',
    size: 130,
    minSize: 100,
    cell: ({ row }) => (
      <VerificationChip
        status={row.original.verification_status}
        score={row.original.verification_score}
      />
    ),
  },
  {
    id: 'source',
    accessorFn: (row) => row.source,
    header: 'Source',
    size: 115,
    minSize: 90,
    cell: ({ row }) => <SourceBadge source={row.original.source} />,
  },
  {
    id: 'location',
    accessorFn: (row) => row.location ?? '',
    header: 'Location',
    size: 165,
    minSize: 100,
    cell: ({ row }) => (
      <Truncated value={row.original.location} className="text-muted-foreground" />
    ),
  },
  {
    id: 'created_at',
    accessorFn: (row) => new Date(row.created_at).getTime(),
    header: 'Added',
    size: 100,
    minSize: 80,
    cell: ({ row }) => (
      <span className="text-muted-foreground tabular-nums">
        {relativeTime(row.original.created_at)}
      </span>
    ),
  },
]

/** Width of the sticky row-number + checkbox gutter, in px. */
export const GUTTER_WIDTH = 68
