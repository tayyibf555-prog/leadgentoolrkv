/**
 * Typed client for the Apify REST API v2.
 *
 * Deliberately hand-rolled over `fetch` rather than pulling in `apify-client`:
 * we use four endpoints, and this keeps the serverless bundle small and the
 * failure modes visible.
 *
 * Two conventions worth knowing:
 *   - The token goes in an `Authorization: Bearer` header, never `?token=`, so
 *     it cannot leak through request logs or error messages.
 *   - Most endpoints wrap their payload in `{ data: ... }`; the dataset items
 *     endpoint returns a bare array. `requestJson` handles the former,
 *     `getDatasetItems` reads the raw body itself because it also needs headers.
 */

import type { RunStatus } from '@/types/domain'

const APIFY_BASE_URL = 'https://api.apify.com/v2'

/** Apify's own run lifecycle vocabulary. */
export type ApifyRunStatus =
  | 'READY'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'TIMING-OUT'
  | 'TIMED-OUT'
  | 'ABORTING'
  | 'ABORTED'

/** The subset of the Apify run object this app relies on. */
export type ApifyRun = {
  id: string
  actId: string
  status: ApifyRunStatus
  defaultDatasetId: string
  startedAt: string | null
  finishedAt: string | null
  /** Real billed cost. Absent while a run is still in flight. */
  usageTotalUsd: number | null
}

export type ApifyDatasetPage = {
  items: unknown[]
  /**
   * `x-apify-pagination-total` — documented as "the total number of items in
   * the dataset", i.e. the RAW count, unaffected by `clean`/`skipEmpty`.
   *
   * **null when the header is absent.** It must never be guessed from
   * `offset + items.length`: on a full page that equals the cursor's next
   * position, so a caller would conclude it had reached the end and silently
   * truncate the dataset. A null total means "page until an empty page".
   */
  total: number | null
}

/** Non-2xx from Apify. Carries the body so failures are diagnosable from logs. */
export class ApifyError extends Error {
  readonly status: number
  readonly body: string

  constructor(message: string, status: number, body: string) {
    super(message)
    this.name = 'ApifyError'
    this.status = status
    this.body = body
  }
}

export function isApifyError(error: unknown): error is ApifyError {
  return error instanceof ApifyError
}

/**
 * Read at call time, not module scope: importing this module must not throw in
 * an environment that has no token (mirrors lib/supabase/admin.ts).
 */
function getApifyToken(): string {
  const token = process.env.APIFY_TOKEN
  if (!token) {
    throw new Error(
      'APIFY_TOKEN is not set. Add it to .env.local (and the Vercel project env) before starting actor runs.',
    )
  }
  return token
}

/** Apify addresses actors as `username~actor-name` in URLs. */
export function toActorPathId(actorId: string): string {
  return encodeURIComponent(actorId.replace('/', '~'))
}

/** Portable base64 — Buffer under Node, btoa elsewhere. */
function toBase64(value: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(value, 'utf8').toString('base64')
  }
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504])
const MAX_ATTEMPTS = 3
const REQUEST_TIMEOUT_MS = 60_000

async function request(
  path: string,
  init: RequestInit & {
    searchParams?: Record<string, string | undefined>
    /**
     * Whether this call is safe to repeat. Defaults to true for GET only.
     *
     * Retrying a POST /runs after a timeout or a 502 can start — and bill — a
     * SECOND actor run whose id we never learn. Apify's REST API exposes no
     * idempotency key for run creation, so the only safe behaviour is to
     * surface the error and let the caller decide.
     */
    idempotent?: boolean
  } = {},
): Promise<Response> {
  const { searchParams, idempotent, ...requestInit } = init
  const method = requestInit.method ?? 'GET'
  const canRetry = idempotent ?? method === 'GET'
  const token = getApifyToken()

  const url = new URL(`${APIFY_BASE_URL}${path}`)
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value)
  }

  let lastError: unknown

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...requestInit,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(requestInit.body ? { 'Content-Type': 'application/json' } : {}),
          ...requestInit.headers,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        cache: 'no-store',
      })

      if (response.ok) return response

      const body = await response.text().catch(() => '')

      if (canRetry && RETRYABLE_STATUSES.has(response.status) && attempt < MAX_ATTEMPTS) {
        await sleep(backoffMs(attempt))
        continue
      }

      const trimmed = body.slice(0, 2000)
      throw new ApifyError(
        // The body carries the actual reason (rental required, quota, bad
        // input). Putting it in the message means a failure is diagnosable
        // straight from a log line.
        `Apify ${method} ${path} failed with ${response.status}${
          trimmed ? `: ${trimmed}` : ''
        }`,
        response.status,
        trimmed,
      )
    } catch (error) {
      // A thrown ApifyError is the final answer; only transport faults retry.
      if (isApifyError(error)) throw error
      lastError = error
      // A timed-out POST may well have been received and acted on.
      if (!canRetry || attempt >= MAX_ATTEMPTS) break
      await sleep(backoffMs(attempt))
    }
  }

  throw new ApifyError(
    `Apify ${method} ${path} failed: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
    0,
    '',
  )
}

function backoffMs(attempt: number): number {
  return 500 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function requestJson<T>(
  path: string,
  init?: RequestInit & {
    searchParams?: Record<string, string | undefined>
    idempotent?: boolean
  },
): Promise<T> {
  const response = await request(path, init)
  const payload = (await response.json()) as { data?: T }
  return (payload?.data ?? payload) as T
}

/** Narrows the raw API object down to the fields this app depends on. */
function toApifyRun(raw: Record<string, unknown>): ApifyRun {
  const usage = raw.usageTotalUsd
  return {
    id: String(raw.id ?? ''),
    actId: String(raw.actId ?? ''),
    status: raw.status as ApifyRunStatus,
    defaultDatasetId: String(raw.defaultDatasetId ?? ''),
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null,
    usageTotalUsd: typeof usage === 'number' && Number.isFinite(usage) ? usage : null,
  }
}

export const RUN_TERMINAL_EVENT_TYPES = [
  'ACTOR.RUN.SUCCEEDED',
  'ACTOR.RUN.FAILED',
  'ACTOR.RUN.TIMED_OUT',
  'ACTOR.RUN.ABORTED',
] as const

/**
 * Header carrying the webhook shared secret.
 *
 * Apify's webhook docs recommend either a token in the URL or a `headersTemplate`;
 * the header is preferable because a URL travels through request logs, browser
 * history and error reports, while a header does not.
 */
export const APIFY_WEBHOOK_SECRET_HEADER = 'x-apify-webhook-secret'

/**
 * Starts an actor run and, when `webhookUrl` is given, attaches an ad-hoc
 * webhook for the four terminal events.
 *
 * Apify takes ad-hoc webhooks as a **standard Base64**-encoded JSON array in the
 * `webhooks` query parameter (per the REST reference). `URLSearchParams`
 * percent-encodes the `+`, `/` and `=` that standard Base64 produces, so no
 * base64url variant is needed.
 *
 * `maxTotalChargeUsd` is a hard spending ceiling, not a charge — the run still
 * bills only the events it actually consumes. Pay-per-event actors publish a
 * `minimalMaxTotalChargeUsd` (leads-finder: $0.50) and **reject the run with
 * 403 unless the cap is set at or above it**, so this is required, not
 * optional, for every PPE actor. It doubles as the per-run budget enforcement
 * the approval flow promises.
 */
export async function startActorRun(
  actorId: string,
  input: Record<string, unknown>,
  opts: {
    webhookUrl?: string
    /** Sent as a request header on the webhook, not in its URL. */
    webhookSecret?: string
    memoryMbytes?: number
    timeoutSecs?: number
    /** Hard ceiling on what this run may bill (pay-per-event actors). */
    maxTotalChargeUsd?: number
    /** Hard ceiling on dataset items (pay-per-result actors). */
    maxItems?: number
  } = {},
): Promise<ApifyRun> {
  const searchParams: Record<string, string | undefined> = {
    memory: opts.memoryMbytes ? String(opts.memoryMbytes) : undefined,
    timeout: opts.timeoutSecs ? String(opts.timeoutSecs) : undefined,
    maxTotalChargeUsd:
      opts.maxTotalChargeUsd !== undefined ? String(opts.maxTotalChargeUsd) : undefined,
    maxItems: opts.maxItems !== undefined ? String(opts.maxItems) : undefined,
  }

  if (opts.webhookUrl) {
    searchParams.webhooks = toBase64(
      JSON.stringify([
        {
          eventTypes: RUN_TERMINAL_EVENT_TYPES,
          requestUrl: opts.webhookUrl,
          ...(opts.webhookSecret
            ? {
                // headersTemplate is a JSON-like string, not an object.
                headersTemplate: JSON.stringify({
                  [APIFY_WEBHOOK_SECRET_HEADER]: opts.webhookSecret,
                }),
              }
            : {}),
        },
      ]),
    )
  }

  const raw = await requestJson<Record<string, unknown>>(
    `/acts/${toActorPathId(actorId)}/runs`,
    {
      method: 'POST',
      body: JSON.stringify(input),
      searchParams,
      // Never auto-retried: a repeat could start a second billed run.
      idempotent: false,
    },
  )

  return toApifyRun(raw)
}

/**
 * The source of truth for a run's state. The webhook payload is never trusted —
 * anyone who learns the webhook URL could post one, so every handler re-reads
 * the run through this call.
 */
export async function getRun(runId: string): Promise<ApifyRun> {
  const raw = await requestJson<Record<string, unknown>>(
    `/actor-runs/${encodeURIComponent(runId)}`,
  )
  return toApifyRun(raw)
}

export async function abortRun(runId: string): Promise<ApifyRun> {
  const raw = await requestJson<Record<string, unknown>>(
    `/actor-runs/${encodeURIComponent(runId)}/abort`,
    // Safe to repeat: aborting an already-aborted run changes nothing, unlike
    // starting one.
    { method: 'POST', idempotent: true },
  )
  return toApifyRun(raw)
}

/**
 * One page of dataset items.
 *
 * `clean: true` maps to Apify's `clean=1` (skips empty items and hidden `#`
 * fields). It filters *after* offset/limit are applied, while `total` counts
 * raw items — so with `clean` on, `items.length`, the cursor and `total` live
 * in three subtly different spaces and cursor arithmetic cannot be made exact.
 *
 * Ingestion therefore pages with `clean: false` and advances its cursor by
 * `items.length`, which is then exact. Prefer that for anything cursor-based;
 * `clean: true` is for eyeballing data.
 */
export async function getDatasetItems(
  datasetId: string,
  {
    offset = 0,
    limit = 1000,
    clean = true,
  }: { offset?: number; limit?: number; clean?: boolean } = {},
): Promise<ApifyDatasetPage> {
  const response = await request(
    `/datasets/${encodeURIComponent(datasetId)}/items`,
    {
      searchParams: {
        offset: String(offset),
        limit: String(limit),
        clean: clean ? '1' : '0',
        format: 'json',
      },
    },
  )

  const body = (await response.json()) as unknown
  const items = Array.isArray(body) ? body : []

  const header = response.headers.get('x-apify-pagination-total')
  const parsed = header ? Number.parseInt(header, 10) : Number.NaN

  return { items, total: Number.isFinite(parsed) ? parsed : null }
}

/** True once Apify will not change this run's status again. */
export function isTerminalApifyStatus(status: ApifyRunStatus): boolean {
  return (
    status === 'SUCCEEDED' ||
    status === 'FAILED' ||
    status === 'TIMED-OUT' ||
    status === 'ABORTED'
  )
}

/**
 * Maps Apify's vocabulary onto `runs.status`.
 *
 * The transitional states (TIMING-OUT, ABORTING) map to 'running': the run is
 * still moving, and committing to a final status early would let a webhook
 * arrive and find the row already terminal.
 */
export function apifyStatusToRunStatus(status: ApifyRunStatus): RunStatus {
  switch (status) {
    case 'SUCCEEDED':
      return 'succeeded'
    case 'FAILED':
      return 'failed'
    case 'TIMED-OUT':
      return 'timed_out'
    case 'ABORTED':
      return 'aborted'
    default:
      return 'running'
  }
}
