'use client'

/**
 * Dev-only form for starting a small, capped leads-finder run.
 *
 * Exists to exercise Apify -> webhook/sync -> ingest before the co-pilot is
 * built. Every run started here costs real money, so the form states the
 * estimate up front and the server caps `fetch_count` independently of whatever
 * this component posts.
 */

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useMutation } from '@tanstack/react-query'
import { Loader2Icon, PlayIcon } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  COUNTRY_OPTIONS,
  DEFAULT_DEV_FETCH_COUNT,
  MAX_DEV_FETCH_COUNT,
} from '@/lib/leads-finder-options'
import { estimateRunCost } from '@/lib/pricing'

type StartResponse = {
  ok?: boolean
  apifyRunId?: string
  costEstimated?: number
  webhookAttached?: boolean
  error?: string
  detail?: string
  hint?: string
}

export function DevRunForm() {
  const router = useRouter()

  const [fetchCount, setFetchCount] = useState(String(DEFAULT_DEV_FETCH_COUNT))
  const [jobTitle, setJobTitle] = useState('founder, ceo')
  const [country, setCountry] = useState<string>('united kingdom')
  const [keywords, setKeywords] = useState('software, saas')
  const [result, setResult] = useState<StartResponse | null>(null)

  const parsedCount = Math.min(
    MAX_DEV_FETCH_COUNT,
    Math.max(1, Number.parseInt(fetchCount, 10) || DEFAULT_DEV_FETCH_COUNT),
  )
  const estimate = estimateRunCost('leads_finder', parsedCount)

  const start = useMutation({
    mutationFn: async (): Promise<StartResponse> => {
      const response = await fetch('/api/dev/start-run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fetch_count: parsedCount,
          job_title: jobTitle,
          country,
          keywords,
        }),
      })

      const payload = (await response.json().catch(() => null)) as StartResponse | null

      if (!response.ok) {
        throw new Error(
          [payload?.detail, payload?.hint].filter(Boolean).join(' — ') ||
            payload?.error ||
            `Start failed (${response.status})`,
        )
      }
      return payload ?? {}
    },
    onSuccess: (payload) => {
      setResult(payload)
      toast.success(`Run started (${payload.apifyRunId ?? 'no id'})`)
      router.refresh()
    },
    onError: (error: Error) => {
      setResult({ error: error.message })
      toast.error(error.message)
    },
  })

  return (
    <div className="flex-1 overflow-auto p-6">
      <div className="mx-auto max-w-lg space-y-5">
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          This starts a <strong>real</strong> Apify run and spends real credits. It
          bypasses the approval gate and is unavailable in production.
        </div>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            start.mutate()
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="fetch_count">Leads to fetch</Label>
            <Input
              id="fetch_count"
              type="number"
              min={1}
              max={MAX_DEV_FETCH_COUNT}
              value={fetchCount}
              onChange={(event) => setFetchCount(event.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">
              Capped at {MAX_DEV_FETCH_COUNT} by the server. Estimated cost{' '}
              <span className="tabular-nums">${estimate.toFixed(3)}</span> for{' '}
              {parsedCount} leads (includes the 1.2x buffer).
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="job_title">Job titles</Label>
            <Input
              id="job_title"
              value={jobTitle}
              placeholder="founder, ceo"
              onChange={(event) => setJobTitle(event.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">Comma separated.</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="country">Country</Label>
            <Select value={country} onValueChange={setCountry}>
              <SelectTrigger id="country" className="w-full">
                <SelectValue placeholder="Select a country" />
              </SelectTrigger>
              <SelectContent>
                {COUNTRY_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option} className="capitalize">
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="keywords">Company keywords</Label>
            <Input
              id="keywords"
              value={keywords}
              placeholder="software, saas"
              onChange={(event) => setKeywords(event.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">Comma separated.</p>
          </div>

          <Button type="submit" disabled={start.isPending} className="w-full">
            {start.isPending ? (
              <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
            ) : (
              <PlayIcon className="size-3.5" aria-hidden />
            )}
            Start run (~${estimate.toFixed(3)})
          </Button>
        </form>

        {result ? (
          <pre className="overflow-auto rounded-lg border bg-muted/40 p-3 text-[11px] leading-relaxed">
            {JSON.stringify(result, null, 2)}
          </pre>
        ) : null}

        {result?.ok && result.webhookAttached === false ? (
          <p className="text-[11px] text-muted-foreground">
            No webhook was attached because NEXT_PUBLIC_APP_URL points at localhost,
            which Apify cannot reach. Use <strong>Sync now</strong> on the Runs page to
            pull the result in.
          </p>
        ) : null}
      </div>
    </div>
  )
}
