import type { LeadRow } from '@/lib/demo-data'
import { sourceLabel } from '@/components/grid/cells'

/** Column order of the export, matching the grid left-to-right. */
const COLUMNS: Array<[header: string, get: (lead: LeadRow) => string | number | null]> = [
  ['First name', (l) => l.first_name],
  ['Last name', (l) => l.last_name],
  ['Full name', (l) => l.full_name],
  ['Title', (l) => l.title],
  ['Company', (l) => l.company],
  ['Company domain', (l) => l.company_domain],
  ['Email', (l) => l.email],
  ['Email status', (l) => l.email_status],
  ['Phone', (l) => l.phone],
  ['LinkedIn URL', (l) => l.linkedin_url],
  ['Location', (l) => l.location],
  ['Industry', (l) => l.industry],
  ['Company size', (l) => l.company_size],
  ['Source', (l) => sourceLabel(l.source)],
  ['Verification status', (l) => l.verification_status],
  ['Verification score', (l) => l.verification_score],
  ['Verified at', (l) => l.verified_at],
  ['Added', (l) => l.created_at],
]

/**
 * RFC 4180 field escaping: quote whenever the value contains a comma, quote,
 * CR or LF, and double any embedded quotes.
 */
function escapeField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`
  return str
}

/** Builds the CSV body (CRLF line endings, per RFC 4180). */
export function leadsToCsv(leads: LeadRow[]): string {
  const lines: string[] = [COLUMNS.map(([header]) => escapeField(header)).join(',')]

  for (const lead of leads) {
    lines.push(COLUMNS.map(([, get]) => escapeField(get(lead))).join(','))
  }

  return lines.join('\r\n')
}

export function csvFilename(now = new Date()): string {
  const yyyy = now.getFullYear()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return `leads-${yyyy}-${mm}-${dd}.csv`
}

/**
 * Triggers a client-side download. The UTF-8 BOM is what makes Excel read
 * accented names correctly instead of mangling them to Latin-1.
 */
export function downloadLeadsCsv(leads: LeadRow[]): void {
  const blob = new Blob(['﻿', leadsToCsv(leads)], {
    type: 'text/csv;charset=utf-8;',
  })

  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = csvFilename()
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}
