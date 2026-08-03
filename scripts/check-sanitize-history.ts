/**
 * Regression for `sanitizeHistory` in `src/lib/anthropic/history.ts`.
 *
 * The API rejects a history where an assistant message with `tool_use` blocks
 * is not followed immediately by one user message answering every id. That 400
 * is fatal rather than transient: the client resends the same history forever,
 * so the conversation never recovers.
 *
 * Three shapes have to hold, and the partial one is the regression that matters
 * — an earlier fix backfilled a *separate* synthetic message, which then
 * shadowed the real partial results behind it and reproduced the same 400.
 *
 * Run: pnpm exec tsx scripts/check-sanitize-history.ts
 */

import assert from 'node:assert/strict'

import { sanitizeHistory } from '../src/lib/anthropic/history'

type Block = {
  type: string
  id?: string
  tool_use_id?: string
  text?: string
  content?: unknown
}
type Message = { role: 'user' | 'assistant'; content: Block[] | string }

const assistantWithTools = (...ids: string[]): Message => ({
  role: 'assistant',
  content: ids.map((id) => ({ type: 'tool_use', id, name: 'propose_search_plan' })),
})

const resultsFor = (...ids: string[]): Message => ({
  role: 'user',
  content: ids.map((id) => ({ type: 'tool_result', tool_use_id: id, content: '{}' })),
})

/** Every assistant tool round must be answered by exactly one following user turn. */
function assertReplayable(messages: Message[], label: string) {
  messages.forEach((message, index) => {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) return
    const ids = message.content
      .filter((block) => block.type === 'tool_use')
      .map((block) => block.id as string)
    if (ids.length === 0) return

    const next = messages[index + 1]
    assert.ok(next, `${label}: tool round at ${index} has no following message`)
    assert.equal(next.role, 'user', `${label}: message after tool round is not a user turn`)
    assert.ok(Array.isArray(next.content), `${label}: answering turn is not block content`)

    const answered = (next.content as Block[])
      .filter((block) => block.type === 'tool_result')
      .map((block) => block.tool_use_id)

    for (const id of ids) {
      assert.ok(answered.includes(id), `${label}: ${id} has no tool_result immediately after`)
    }
  })
}

const cases: { label: string; input: Message[]; expectRealResults: string[] }[] = [
  {
    label: 'full — every tool answered',
    input: [
      { role: 'user', content: [{ type: 'text', text: 'find leads' }] },
      assistantWithTools('t1', 't2'),
      resultsFor('t1', 't2'),
      { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
    ],
    expectRealResults: ['t1', 't2'],
  },
  {
    label: 'zero — round cut before any result (the original 400)',
    input: [
      { role: 'user', content: [{ type: 'text', text: 'find leads' }] },
      assistantWithTools('t1'),
      { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
    ],
    expectRealResults: [],
  },
  {
    label: 'partial — 2 tools, only 1 answered (Stop mid-round)',
    input: [
      { role: 'user', content: [{ type: 'text', text: 'find leads' }] },
      assistantWithTools('t1', 't2'),
      resultsFor('t1'),
      { role: 'user', content: [{ type: 'text', text: 'carry on' }] },
    ],
    expectRealResults: ['t1'],
  },
]

let failures = 0

for (const testCase of cases) {
  try {
    const out = sanitizeHistory(testCase.input as never) as unknown as Message[]
    assertReplayable(out, testCase.label)

    // The real results must survive — backfill must never shadow them.
    const round = out.find(
      (message) =>
        message.role === 'user' &&
        Array.isArray(message.content) &&
        message.content.some((block) => block.type === 'tool_result'),
    )
    for (const id of testCase.expectRealResults) {
      const block = (round?.content as Block[] | undefined)?.find(
        (candidate) => candidate.tool_use_id === id,
      )
      assert.ok(block, `${testCase.label}: real result ${id} was dropped`)
      assert.notEqual(
        block?.content,
        '(result delivered in an earlier turn of this session)',
        `${testCase.label}: real result ${id} was replaced by a placeholder`,
      )
    }

    console.log(`PASS  ${testCase.label}`)
  } catch (error) {
    failures += 1
    console.error(`FAIL  ${testCase.label}`)
    console.error(`      ${(error as Error).message}`)
  }
}

if (failures > 0) {
  console.error(`\n${failures} of ${cases.length} shapes failed.`)
  process.exit(1)
}
console.log(`\nAll ${cases.length} tool-round shapes replay cleanly.`)
