'use client'

import * as React from 'react'
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  Loader2Icon,
  SearchIcon,
  ShieldCheckIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react'
import Link from 'next/link'
import { toast } from 'sonner'

import type { LeadRow } from '@/lib/demo-data'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
} from '@/components/ui/select'

import { GridCheckbox, SampleDataChip, sourceLabel, emailStatusLabel } from './cells'
import { GUTTER_WIDTH, LEAD_COLUMNS } from './columns'
import { downloadLeadsCsv } from './csv'
import { LeadDetailSheet } from './lead-sheet'
import { useLeads } from './use-leads'

const ROW_HEIGHT = 32

const VERIFICATION_OPTIONS = ['verified', 'verifying', 'unverified', 'mismatch']
const SOURCE_OPTIONS = [
  'leads_finder',
  'linkedin_search',
  'google_places',
  'instagram',
]
const EMAIL_OPTIONS = ['valid', 'risky', 'catch_all', 'invalid', 'unknown']

function countBy(rows: LeadRow[], key: (row: LeadRow) => string): Map<string, number> {
  const out = new Map<string, number>()
  for (const row of rows) {
    const k = key(row)
    out.set(k, (out.get(k) ?? 0) + 1)
  }
  return out
}

/** A filter dropdown that shows how many rows sit behind each option. */
function FilterSelect({
  label,
  value,
  onChange,
  options,
  counts,
  total,
  renderLabel,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: string[]
  counts: Map<string, number>
  total: number
  renderLabel: (option: string) => string
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      {/* The trigger is rendered directly rather than via <SelectValue>: the
          menu items carry their row counts, and echoing those into the trigger
          would both bloat the toolbar and drag the count into the label. */}
      <SelectTrigger size="sm" className="h-7 gap-1 text-[12px]" aria-label={label}>
        <span className="text-muted-foreground">{label}:</span>
        <span>{value === 'all' ? 'all' : renderLabel(value)}</span>
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        <SelectGroup>
          <SelectItem value="all" className="text-[12px]">
            {label}: all
            <span className="ml-1 text-muted-foreground tabular-nums">{total}</span>
          </SelectItem>
          {options.map((option) => (
            <SelectItem key={option} value={option} className="text-[12px]">
              {renderLabel(option)}
              <span className="ml-1 text-muted-foreground tabular-nums">
                {counts.get(option) ?? 0}
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

export function LeadsGrid() {
  const { data, isPending } = useLeads()

  const [search, setSearch] = React.useState('')
  const [verification, setVerification] = React.useState('all')
  const [source, setSource] = React.useState('all')
  const [emailStatus, setEmailStatus] = React.useState('all')
  const [sorting, setSorting] = React.useState<SortingState>([])
  const [selected, setSelected] = React.useState<Set<string>>(new Set())
  const [removedIds, setRemovedIds] = React.useState<Set<string>>(new Set())
  const [activeLead, setActiveLead] = React.useState<LeadRow | null>(null)

  const scrollRef = React.useRef<HTMLDivElement>(null)
  // Anchor for shift-click range selection, in *rendered* row order.
  const lastClickedIndex = React.useRef<number | null>(null)

  const isDemo = data?.isDemo ?? false

  /** Everything loaded, minus rows deleted in this session. */
  const clearFilters = React.useCallback(() => {
    setSearch('')
    setVerification('all')
    setSource('all')
    setEmailStatus('all')
  }, [])

  const baseRows = React.useMemo(() => {
    const rows = data?.rows ?? []
    return removedIds.size === 0 ? rows : rows.filter((row) => !removedIds.has(row.id))
  }, [data?.rows, removedIds])

  const filteredRows = React.useMemo(() => {
    const needle = search.trim().toLowerCase()

    return baseRows.filter((row) => {
      if (verification !== 'all' && row.verification_status !== verification) return false
      if (source !== 'all' && row.source !== source) return false
      if (emailStatus !== 'all' && row.email_status !== emailStatus) return false

      if (!needle) return true

      const haystack = `${row.full_name ?? ''} ${row.first_name ?? ''} ${row.last_name ?? ''} ${row.company ?? ''} ${row.email ?? ''}`
      return haystack.toLowerCase().includes(needle)
    })
  }, [baseRows, search, verification, source, emailStatus])

  const table = useReactTable({
    data: filteredRows,
    columns: LEAD_COLUMNS,
    state: { sorting },
    onSortingChange: setSorting,
    getRowId: (row) => row.id,
    columnResizeMode: 'onChange',
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  })

  const rows = table.getRowModel().rows
  const totalWidth = GUTTER_WIDTH + table.getTotalSize()

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  })

  // --- counts for the filter dropdowns (always over the unfiltered set) -----
  const verificationCounts = React.useMemo(
    () => countBy(baseRows, (r) => r.verification_status),
    [baseRows],
  )
  const sourceCounts = React.useMemo(() => countBy(baseRows, (r) => r.source), [baseRows])
  const emailCounts = React.useMemo(
    () => countBy(baseRows, (r) => r.email_status),
    [baseRows],
  )

  // --- selection -----------------------------------------------------------
  const selectedRows = React.useMemo(
    () => baseRows.filter((row) => selected.has(row.id)),
    [baseRows, selected],
  )

  const visibleIds = React.useMemo(() => rows.map((r) => r.original.id), [rows])
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id))
  const someVisibleSelected = !allVisibleSelected && visibleIds.some((id) => selected.has(id))

  const toggleAllVisible = React.useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (visibleIds.every((id) => next.has(id))) {
        for (const id of visibleIds) next.delete(id)
      } else {
        for (const id of visibleIds) next.add(id)
      }
      return next
    })
  }, [visibleIds])

  /** Plain click toggles one row; shift-click extends from the last click. */
  const handleRowCheckbox = React.useCallback(
    (index: number, shiftKey: boolean) => {
      // Read the anchor *before* queueing the update: the updater below runs
      // during render, by which point `lastClickedIndex` has already moved to
      // this row — reading it in there would always compare a row with itself
      // and silently collapse every range to a single toggle.
      const anchor = lastClickedIndex.current

      setSelected((prev) => {
        const next = new Set(prev)
        const id = visibleIds[index]

        if (shiftKey && anchor !== null && anchor !== index) {
          const [from, to] = anchor < index ? [anchor, index] : [index, anchor]
          const turningOn = !next.has(id)
          for (let i = from; i <= to; i++) {
            if (turningOn) next.add(visibleIds[i])
            else next.delete(visibleIds[i])
          }
        } else if (next.has(id)) {
          next.delete(id)
        } else {
          next.add(id)
        }

        return next
      })
      lastClickedIndex.current = index
    },
    [visibleIds],
  )

  const clearSelection = React.useCallback(() => {
    setSelected(new Set())
    lastClickedIndex.current = null
  }, [])

  // --- bulk actions --------------------------------------------------------
  const handleExport = React.useCallback(
    (rowsToExport: LeadRow[]) => {
      if (rowsToExport.length === 0) {
        toast.error('Nothing to export')
        return
      }
      downloadLeadsCsv(rowsToExport)
      toast.success(`Exported ${rowsToExport.length} lead${rowsToExport.length === 1 ? '' : 's'}`)
    },
    [],
  )

  const handleVerify = React.useCallback(() => {
    if (isDemo) {
      toast.info('Verification queues once keys are connected')
      return
    }
    toast.info('Verification runs start from the co-pilot chat')
  }, [isDemo])

  const handleDelete = React.useCallback(async () => {
    const ids = Array.from(selected)
    if (ids.length === 0) return

    setRemovedIds((prev) => new Set([...prev, ...ids]))
    clearSelection()
    toast.success(`Deleted ${ids.length} lead${ids.length === 1 ? '' : 's'}`)

    // Demo rows exist only in memory; real rows get a best-effort delete so the
    // grid stays truthful the moment Supabase starts returning data.
    if (isDemo) return
    try {
      await createClient().from('leads').delete().in('id', ids)
    } catch {
      toast.error('Could not delete on the server — removed locally only')
    }
  }, [selected, clearSelection, isDemo])

  const isFiltered =
    search.trim() !== '' ||
    verification !== 'all' ||
    source !== 'all' ||
    emailStatus !== 'all'

  const virtualRows = rowVirtualizer.getVirtualItems()

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* ---- toolbar ---- */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-2">
        <div className="flex items-center gap-2 pr-1">
          <span className="text-[13px] font-medium tabular-nums whitespace-nowrap">
            {isPending ? (
              <span className="text-muted-foreground">Loading…</span>
            ) : isFiltered ? (
              <>
                {filteredRows.length.toLocaleString()}
                <span className="text-muted-foreground">
                  {' '}
                  of {baseRows.length.toLocaleString()} leads
                </span>
              </>
            ) : (
              <>
                {baseRows.length.toLocaleString()} lead{baseRows.length === 1 ? '' : 's'}
              </>
            )}
          </span>
          {isDemo ? <SampleDataChip /> : null}
        </div>

        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name, company, email"
            aria-label="Search leads"
            className="h-7 w-56 pl-7 text-[12px]"
          />
        </div>

        <FilterSelect
          label="Verification"
          value={verification}
          onChange={setVerification}
          options={VERIFICATION_OPTIONS}
          counts={verificationCounts}
          total={baseRows.length}
          renderLabel={(option) => option.charAt(0).toUpperCase() + option.slice(1)}
        />
        <FilterSelect
          label="Source"
          value={source}
          onChange={setSource}
          options={SOURCE_OPTIONS}
          counts={sourceCounts}
          total={baseRows.length}
          renderLabel={sourceLabel}
        />
        <FilterSelect
          label="Email"
          value={emailStatus}
          onChange={setEmailStatus}
          options={EMAIL_OPTIONS}
          counts={emailCounts}
          total={baseRows.length}
          renderLabel={emailStatusLabel}
        />

        {isFiltered ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-[12px]"
            onClick={() => {
              setSearch('')
              setVerification('all')
              setSource('all')
              setEmailStatus('all')
            }}
          >
            Clear
          </Button>
        ) : null}

        <div className="ml-auto">
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-[12px]"
            disabled={(selected.size > 0 ? selectedRows : filteredRows).length === 0}
            onClick={() => handleExport(selected.size > 0 ? selectedRows : filteredRows)}
          >
            <DownloadIcon className="size-3.5" />
            Export CSV
          </Button>
        </div>
      </div>

      {/* ---- grid ---- */}
      {/* `select-none`: shift-clicking a range must extend the selection, not
          paint a native text highlight across every row it crosses. */}
      <div
        ref={scrollRef}
        className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-none select-none"
      >
        <div style={{ width: totalWidth }} className="relative">
          {/* header */}
          <div className="sticky top-0 z-20 flex h-8 w-full bg-muted text-[12px] font-medium text-muted-foreground">
            <button
              type="button"
              role="checkbox"
              aria-checked={allVisibleSelected ? true : someVisibleSelected ? 'mixed' : false}
              aria-label="Select all filtered leads"
              onClick={toggleAllVisible}
              className="sticky left-0 z-10 flex h-8 shrink-0 items-center gap-1.5 border-r border-b bg-inherit px-2 text-left"
              style={{ width: GUTTER_WIDTH }}
            >
              <span className="w-4 text-[10px] tabular-nums opacity-60">#</span>
              <GridCheckbox
                checked={allVisibleSelected}
                indeterminate={someVisibleSelected}
              />
            </button>

            {table.getHeaderGroups().map((headerGroup) =>
              headerGroup.headers.map((header) => {
                const sortDir = header.column.getIsSorted()
                return (
                  <div
                    key={header.id}
                    style={{ width: header.getSize() }}
                    className="group/header relative flex h-8 shrink-0 items-center border-r border-b bg-inherit"
                  >
                    <button
                      type="button"
                      onClick={header.column.getToggleSortingHandler()}
                      className="flex h-full min-w-0 flex-1 items-center gap-1 px-2 text-left hover:text-foreground"
                    >
                      <span className="truncate">
                        {flexRender(header.column.columnDef.header, header.getContext())}
                      </span>
                      {sortDir === 'asc' ? (
                        <ChevronUpIcon className="size-3 shrink-0" />
                      ) : sortDir === 'desc' ? (
                        <ChevronDownIcon className="size-3 shrink-0" />
                      ) : (
                        <ChevronDownIcon className="size-3 shrink-0 opacity-0 transition-opacity group-hover/header:opacity-30" />
                      )}
                    </button>

                    {/* resize handle */}
                    <div
                      role="presentation"
                      onMouseDown={header.getResizeHandler()}
                      onTouchStart={header.getResizeHandler()}
                      onClick={(event) => event.stopPropagation()}
                      className={cn(
                        'absolute top-0 right-0 h-full w-1.5 cursor-col-resize touch-none select-none',
                        'hover:bg-primary/50',
                        header.column.getIsResizing() && 'bg-primary',
                      )}
                    />
                  </div>
                )
              }),
            )}
          </div>

          {/* body */}
          {isPending ? (
            <div className="flex h-32 items-center justify-center gap-2 text-[12px] text-muted-foreground">
              <Loader2Icon className="size-3.5 animate-spin" />
              Loading leads…
            </div>
          ) : rows.length === 0 ? (
            <div className="sticky left-0 flex h-32 w-[calc(100vw-16rem)] items-center justify-center">
              {baseRows.length === 0 ? (
                // Nothing has ever landed here — tell them how to change that
                // rather than implying a filter is hiding something.
                <div className="flex flex-col items-center gap-2 text-center">
                  <p className="text-[12px] font-medium">No leads yet</p>
                  <p className="text-[11px] text-muted-foreground">
                    Approve a search plan in the co-pilot and results will appear here.
                  </p>
                  <Button asChild size="sm" className="mt-1">
                    <Link href="/chat">Open Co-Pilot</Link>
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 text-center">
                  <p className="text-[12px] text-muted-foreground">
                    No leads match these filters.
                  </p>
                  <Button size="sm" variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div style={{ height: rowVirtualizer.getTotalSize() }} className="relative">
              {virtualRows.map((virtualRow) => {
                const row = rows[virtualRow.index]
                const lead = row.original
                const isSelected = selected.has(lead.id)

                return (
                  <div
                    key={row.id}
                    data-selected={isSelected}
                    onClick={() => setActiveLead(lead)}
                    className={cn(
                      'absolute top-0 left-0 flex cursor-default items-stretch text-[13px]',
                      'bg-background hover:bg-muted',
                      'data-[selected=true]:bg-blue-50 dark:data-[selected=true]:bg-blue-950',
                      'data-[selected=true]:hover:bg-blue-100 dark:data-[selected=true]:hover:bg-blue-900',
                    )}
                    style={{
                      height: ROW_HEIGHT,
                      width: totalWidth,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={`Select ${lead.full_name ?? 'lead'}`}
                      className="sticky left-0 z-10 flex shrink-0 items-center gap-1.5 border-r border-b bg-inherit px-2 text-left"
                      style={{ width: GUTTER_WIDTH }}
                      onClick={(event) => {
                        // The gutter drives selection; it must not open the sheet.
                        event.stopPropagation()
                        handleRowCheckbox(virtualRow.index, event.shiftKey)
                      }}
                    >
                      <span className="w-4 shrink-0 text-right text-[10px] text-muted-foreground tabular-nums">
                        {virtualRow.index + 1}
                      </span>
                      <GridCheckbox checked={isSelected} />
                    </button>

                    {row.getVisibleCells().map((cell) => (
                      <div
                        key={cell.id}
                        style={{ width: cell.column.getSize() }}
                        className="flex min-w-0 shrink-0 items-center overflow-hidden border-r border-b px-2 whitespace-nowrap"
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </span>
                      </div>
                    ))}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* ---- bulk bar ---- */}
      {selected.size > 0 ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-30 flex justify-center">
          <div className="pointer-events-auto flex items-center gap-1 rounded-lg border bg-popover px-1.5 py-1.5 shadow-lg ring-1 ring-foreground/5">
            <span className="px-1.5 text-[12px] font-medium tabular-nums">
              {selected.size} selected
            </span>
            <div className="mx-0.5 h-4 w-px bg-border" />
            <Button variant="ghost" size="sm" className="h-7 text-[12px]" onClick={handleVerify}>
              <ShieldCheckIcon className="size-3.5" />
              Verify
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-[12px]"
              onClick={() => handleExport(selectedRows)}
            >
              <DownloadIcon className="size-3.5" />
              Export selected
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-[12px] text-destructive hover:text-destructive"
              onClick={handleDelete}
            >
              <Trash2Icon className="size-3.5" />
              Delete
            </Button>
            <div className="mx-0.5 h-4 w-px bg-border" />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Clear selection"
              onClick={clearSelection}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        </div>
      ) : null}

      <LeadDetailSheet
        lead={activeLead}
        open={activeLead !== null}
        onOpenChange={(open) => {
          if (!open) setActiveLead(null)
        }}
      />
    </div>
  )
}
