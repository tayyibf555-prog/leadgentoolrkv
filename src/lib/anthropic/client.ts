/**
 * Anthropic API client.
 *
 * A module-level singleton on purpose: the SDK holds a connection pool and is
 * stateless per request, so one instance per server process is both correct and
 * cheaper than constructing one per chat turn.
 *
 * The key is read from `ANTHROPIC_API_KEY` by the SDK itself — never pass it in
 * from a caller, and never import this from a client component.
 */

import 'server-only'

import Anthropic from '@anthropic-ai/sdk'

/** The only model this app talks to. Kept here so the id is stated once. */
export const CHAT_MODEL = 'claude-opus-5'

/**
 * `claude-opus-5` specifics that bite if forgotten:
 * - `temperature` / `top_p` / `top_k` are removed — sending any of them 400s.
 * - `thinking.budget_tokens` is removed — 400s. Thinking is ON by default, so
 *   the `thinking` parameter is omitted entirely (adaptive is the default).
 * - Depth is controlled with `output_config.effort` instead. 'medium' keeps the
 *   demo snappy; raise it if plan quality matters more than latency.
 */
/**
 * Thinking shares this ceiling on `claude-opus-5`, and the route streams (so
 * HTTP timeouts are not the constraint). 16k left multi-source plans finishing
 * mid-sentence on `max_tokens`.
 */
export const CHAT_MAX_TOKENS = 32000
export const CHAT_EFFORT = 'medium' as const

let cached: Anthropic | null = null

export function getAnthropic(): Anthropic {
  if (!cached) cached = new Anthropic()
  return cached
}
