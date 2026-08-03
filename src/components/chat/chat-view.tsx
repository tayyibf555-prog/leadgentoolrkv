'use client'

/**
 * The co-pilot conversation.
 *
 * **The client owns the history.** Every request carries the full prior
 * content-block array, and the server replays exactly what it is sent. That is
 * why `historyRef` holds raw Anthropic blocks — thinking blocks included and
 * unmodified — rather than the prettier shape this component renders from: the
 * API rejects edited thinking blocks, and dropping them breaks the next turn.
 *
 * Consequence worth stating out loud for the demo: a page refresh loses the
 * conversation. Persistence exists on the server but is best-effort in this
 * environment, so the durable transcript is not wired to the UI yet.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangleIcon, CheckCircle2Icon, SparklesIcon } from 'lucide-react'

import { Composer, type ComposerHandle } from '@/components/chat/composer'
import { Markdown } from '@/components/chat/markdown'
import { PlanCard, type PlanInput, type PlanResult } from '@/components/chat/plan-card'
import { cn } from '@/lib/utils'

// --- wire types ------------------------------------------------------------

type ContentBlock = {
  type: string
  text?: string
  id?: string
  name?: string
  input?: unknown
  [key: string]: unknown
}

type ApiMessage = { role: 'user' | 'assistant'; content: ContentBlock[] }

type UiMessage =
  | { id: string; role: 'user'; text: string }
  | { id: string; role: 'assistant'; blocks: ContentBlock[] }

const STARTERS = [
  'SaaS founders in the UK, 10–50 employees',
  'Dentists in Manchester with websites',
  'Marketing agencies in London using HubSpot',
]

const TOOL_STATUS: Record<string, string> = {
  propose_search_plan: 'Putting a plan together…',
  estimate_cost: 'Sizing the batch…',
  start_run: 'Getting started…',
  get_run_status: 'Checking progress…',
}

let messageCounter = 0
function nextId(prefix: string) {
  messageCounter += 1
  return `${prefix}-${messageCounter}`
}

/**
 * Rebuild the render model from a stored transcript.
 *
 * Tool-result turns carry no prose, so they are folded into `toolResults`
 * rather than rendered — that map is what lets a persisted plan card show its
 * server-assigned segment id and priced batch after a reload.
 */
function hydrate(history: ApiMessage[]): {
  messages: UiMessage[]
  toolResults: Record<string, PlanResult>
} {
  const messages: UiMessage[] = []
  const toolResults: Record<string, PlanResult> = {}

  for (const entry of history) {
    const blocks: ContentBlock[] = Array.isArray(entry.content)
      ? (entry.content as ContentBlock[])
      : [{ type: 'text', text: String(entry.content ?? '') }]

    if (entry.role === 'user') {
      const results = blocks.filter((block) => block.type === 'tool_result')
      if (results.length > 0) {
        for (const result of results) {
          try {
            toolResults[String(result.tool_use_id)] = JSON.parse(
              String(result.content ?? '{}'),
            ) as PlanResult
          } catch {
            // Not a JSON payload — nothing this view can project.
          }
        }
        continue
      }

      const text = blocks
        .filter((block) => block.type === 'text')
        .map((block) => block.text ?? '')
        .join('')
      if (text.trim()) messages.push({ id: nextId('u'), role: 'user', text })
      continue
    }

    messages.push({ id: nextId('a'), role: 'assistant', blocks })
  }

  return { messages, toolResults }
}

export function ChatView({
  chatId,
  initialHistory,
  segmentStatuses,
  initialDraft = '',
}: {
  chatId: string | null
  /** Prefilled composer text, e.g. an example prompt from the dashboard. */
  initialDraft?: string
  /** The stored transcript, in the same content-block shape the API replays. */
  initialHistory: { role: 'user' | 'assistant'; content: unknown }[]
  /** Live status per segment, so a reloaded card knows it was already approved. */
  segmentStatuses: Record<string, string>
}) {
  const seed = useMemo(
    () => hydrate(initialHistory as ApiMessage[]),
    [initialHistory],
  )

  const [messages, setMessages] = useState<UiMessage[]>(seed.messages)
  const [toolResults, setToolResults] = useState<Record<string, PlanResult>>(
    seed.toolResults,
  )
  const [streamingText, setStreamingText] = useState('')
  const [activeTool, setActiveTool] = useState<string | null>(null)
  const [isStreaming, setIsStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Seeded from the database, then owned by the client exactly as before —
  // the replay protocol is unchanged, only its starting point.
  const historyRef = useRef<ApiMessage[]>(initialHistory as ApiMessage[])
  // Tool results for the iteration currently in flight. The API requires that
  // an assistant message containing `tool_use` blocks is followed *immediately*
  // by a user message carrying a `tool_result` for every one of those ids, and
  // all of them in a single user turn — so results are buffered here and
  // flushed as one message rather than appended as they arrive.
  const pendingToolResultsRef = useRef<ContentBlock[]>([])
  const abortRef = useRef<AbortController | null>(null)
  /** Mirrors `isStreaming` for synchronous reads inside callbacks. */
  const isStreamingRef = useRef(false)
  const composerRef = useRef<ComposerHandle>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pinnedToBottomRef = useRef(true)

  // Auto-scroll, but only while the user is already at the bottom. Yanking the
  // viewport back down while someone is reading earlier output is the single
  // most irritating thing a chat UI can do.
  useEffect(() => {
    const node = scrollRef.current
    if (!node || !pinnedToBottomRef.current) return
    node.scrollTop = node.scrollHeight
  }, [messages, streamingText, activeTool])

  const handleScroll = useCallback(() => {
    const node = scrollRef.current
    if (!node) return
    const distanceFromBottom =
      node.scrollHeight - node.scrollTop - node.clientHeight
    pinnedToBottomRef.current = distanceFromBottom < 80
  }, [])

  /** Closes the open tool round, if any, as a single user turn. */
  const flushPendingToolResults = useCallback(() => {
    if (pendingToolResultsRef.current.length === 0) return
    historyRef.current = [
      ...historyRef.current,
      { role: 'user', content: pendingToolResultsRef.current },
    ]
    pendingToolResultsRef.current = []
  }, [])

  const runTurn = useCallback(async () => {
    const controller = new AbortController()
    abortRef.current = controller
    isStreamingRef.current = true
    setIsStreaming(true)
    setError(null)
    setNotice(null)

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: historyRef.current, chatId }),
        signal: controller.signal,
      })

      if (!response.ok || !response.body) {
        throw new Error(`The co-pilot is unreachable (${response.status}).`)
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const frames = buffer.split('\n\n')
        buffer = frames.pop() ?? ''

        for (const frame of frames) {
          const line = frame.trim()
          if (!line.startsWith('data:')) continue

          let event: Record<string, unknown>
          try {
            event = JSON.parse(line.slice(5).trim())
          } catch {
            continue
          }

          switch (event.type) {
            case 'text_delta':
              setStreamingText((current) => current + String(event.text ?? ''))
              break

            case 'tool_call':
              setActiveTool(String(event.tool ?? ''))
              break

            case 'tool_result': {
              const id = String(event.tool_use_id ?? '')
              const result = event.result ?? {}
              setToolResults((current) => ({
                ...current,
                [id]: result as PlanResult,
              }))
              // Mirror exactly what the server fed the model this turn, so the
              // history we replay next round is byte-equivalent to the one that
              // produced this answer.
              pendingToolResultsRef.current.push({
                type: 'tool_result',
                tool_use_id: id,
                content: JSON.stringify(result),
              })
              setActiveTool(null)
              break
            }

            case 'assistant_message': {
              const blocks = (event.content ?? []) as ContentBlock[]
              // Verbatim into the API history — this is the payload the next
              // request replays. The UI copy is the same array, read-only.
              // Results from the previous iteration must land *before* this
              // assistant turn, or the tool_use blocks above them are orphaned.
              flushPendingToolResults()
              historyRef.current = [
                ...historyRef.current,
                { role: 'assistant', content: blocks },
              ]
              setStreamingText('')
              setMessages((current) => [
                ...current,
                { id: nextId('a'), role: 'assistant', blocks },
              ])
              break
            }

            case 'truncated':
              setNotice(
                String(event.message ?? 'Response was cut short — ask me to continue.'),
              )
              break

            case 'error':
              // Raw API errors are diagnostics, not conversation. The user gets
              // one calm line; the payload goes to the console.
              if (event.detail) console.error('[chat]', event.detail)
              setError(String(event.message ?? 'Something went wrong — try again.'))
              break

            default:
              break
          }
        }
      }
    } catch (caught) {
      if ((caught as Error)?.name !== 'AbortError') {
        console.error('[chat]', caught)
        setError('Something went wrong — try again.')
      }
    } finally {
      // A turn that ended mid-tool-round would otherwise leave the assistant's
      // tool_use blocks unanswered and poison the next request.
      flushPendingToolResults()
      isStreamingRef.current = false
      setIsStreaming(false)
      setActiveTool(null)
      setStreamingText('')
      abortRef.current = null
      // Hand the caret back so a follow-up can be typed immediately.
      composerRef.current?.focus()
    }
  }, [flushPendingToolResults, chatId])

  const send = useCallback(
    (text: string) => {
      // A turn already in flight owns abortRef and the pending buffer; starting
      // a second one orphans the live stream. The composer and the plan card
      // both disable while streaming, so this is the last line of defence.
      if (isStreamingRef.current) return

      pinnedToBottomRef.current = true
      // Close any open tool round *before* this turn is appended. Otherwise the
      // new user message jumps ahead of buffered tool_results and the model
      // reads a backfilled placeholder instead of the real segment id.
      flushPendingToolResults()
      historyRef.current = [
        ...historyRef.current,
        { role: 'user', content: [{ type: 'text', text }] },
      ]
      setMessages((current) => [
        ...current,
        { id: nextId('u'), role: 'user', text },
      ])
      void runTurn()
    },
    [runTurn, flushPendingToolResults],
  )

  const handleApprove = useCallback(
    async (segmentId: string, stage: string) => {
      const response = await fetch(
        `/api/segments/${encodeURIComponent(segmentId)}/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stage }),
        },
      )

      if (!response.ok) throw new Error('Approval failed.')

      // The marker is what unlocks `start_run` server-side. It goes through the
      // normal message path so the model sees it in history, exactly as it
      // would any other user turn.
      send(
        `[APPROVED stage=${stage} segment=${segmentId}] Approved via the dashboard — proceed.`,
      )
    },
    [send],
  )

  const focusComposer = useCallback(() => composerRef.current?.focus(), [])

  const stop = useCallback(() => abortRef.current?.abort(), [])

  /**
   * Only the newest proposal is actionable.
   *
   * A conversation that refines a plan leaves earlier cards on screen, each
   * with a live Approve button pointing at its own segment. Approving a stale
   * one spends money on targeting the user already moved away from — so every
   * card but the last is rendered inert.
   */
  const latestPlanId = useMemo(() => {
    let latest: string | null = null
    for (const message of messages) {
      if (message.role !== 'assistant') continue
      for (const block of message.blocks) {
        if (block.type === 'tool_use' && block.name === 'propose_search_plan') {
          latest = String(block.id)
        }
      }
    }
    return latest
  }, [messages])

  const isEmpty = messages.length === 0

  return (
    // `min-h-0` is what lets the transcript scroll instead of growing: the
    // shell is clamped to the viewport in the root layout, so every region
    // below it must be allowed to shrink below its content height.
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-3xl px-4 py-6">
          {isEmpty ? (
            <div className="pt-10">
              <div className="mb-4 flex items-center gap-2">
                <div
                  aria-hidden
                  className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground"
                >
                  <SparklesIcon className="size-4" />
                </div>
                <h2 className="text-[15px] font-semibold tracking-tight">
                  What kind of leads do you need?
                </h2>
              </div>
              <p className="mb-5 max-w-lg text-[13px] leading-relaxed text-muted-foreground">
                Describe them in plain English. I&apos;ll turn that into a
                structured profile and a clear search plan — and nothing runs
                until you approve it.
              </p>
              <div className="flex flex-wrap gap-2">
                {STARTERS.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    onClick={() => send(starter)}
                    className="rounded-full border bg-card px-3 py-1.5 text-[12.5px] text-foreground/80 transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
                  >
                    {starter}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {messages.map((message) =>
                message.role === 'user' ? (
                  <UserTurn key={message.id} text={message.text} />
                ) : (
                  <AssistantTurn
                    key={message.id}
                    blocks={message.blocks}
                    toolResults={toolResults}
                    onApprove={handleApprove}
                    onRequestChanges={focusComposer}
                    isStreaming={isStreaming}
                    segmentStatuses={segmentStatuses}
                    latestPlanId={latestPlanId}
                  />
                ),
              )}

              {streamingText ? (
                <div className="text-[13.5px]">
                  <Markdown>{streamingText}</Markdown>
                  <span className="ml-0.5 inline-block h-3.5 w-[2px] translate-y-0.5 animate-pulse bg-foreground/70 align-middle" />
                </div>
              ) : null}

              {activeTool ? (
                <div className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
                  <span className="size-1.5 animate-pulse rounded-full bg-foreground/40" />
                  {TOOL_STATUS[activeTool] ?? 'Working…'}
                </div>
              ) : null}

              {isStreaming && !streamingText && !activeTool ? (
                <div className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
                  <span className="size-1.5 animate-pulse rounded-full bg-foreground/40" />
                  Thinking…
                </div>
              ) : null}

              {notice ? (
                <div className="rounded-lg border bg-muted/50 px-3 py-2 text-[12.5px] text-muted-foreground">
                  {notice}
                </div>
              ) : null}

              {error ? (
                <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12.5px] text-destructive">
                  <AlertTriangleIcon className="mt-px size-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <Composer
        ref={composerRef}
        initialDraft={initialDraft}
        onSend={send}
        onStop={stop}
        isStreaming={isStreaming}
      />
    </div>
  )
}

/** Approval markers are machine text; showing the raw string would look broken. */
function UserTurn({ text }: { text: string }) {
  if (text.startsWith('[APPROVED')) {
    return (
      <div className="flex justify-end">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
          <CheckCircle2Icon className="size-3.5" />
          Plan approved in the dashboard
        </span>
      </div>
    )
  }

  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-muted px-3.5 py-2 text-[13.5px] leading-relaxed">
        {text}
      </div>
    </div>
  )
}

function AssistantTurn({
  blocks,
  toolResults,
  onApprove,
  onRequestChanges,
  isStreaming,
  segmentStatuses,
  latestPlanId,
}: {
  blocks: ContentBlock[]
  toolResults: Record<string, PlanResult>
  onApprove: (segmentId: string, stage: string) => Promise<void>
  onRequestChanges: () => void
  isStreaming: boolean
  segmentStatuses: Record<string, string>
  latestPlanId: string | null
}) {
  return (
    <div className={cn('space-y-1')}>
      {blocks.map((block, index) => {
        if (block.type === 'text' && block.text?.trim()) {
          return <Markdown key={index}>{block.text}</Markdown>
        }

        if (block.type === 'tool_use' && block.name === 'propose_search_plan') {
          const result = toolResults[String(block.id)]
          const status = result?.segment_id
            ? segmentStatuses[result.segment_id]
            : undefined
          return (
            <PlanCard
              key={index}
              input={block.input as PlanInput}
              result={result}
              // Anything past 'proposed' means this plan was already approved;
              // offering the button again invites a second approval on work
              // that is already under way.
              initialApproved={Boolean(status && status !== 'proposed')}
              isSuperseded={
                latestPlanId !== null && String(block.id) !== latestPlanId
              }
              onApprove={onApprove}
              onRequestChanges={onRequestChanges}
              isStreaming={isStreaming}
            />
          )
        }

        // thinking blocks and other tool calls carry no user-facing content —
        // they still live in the API history, they just do not render.
        return null
      })}
    </div>
  )
}
