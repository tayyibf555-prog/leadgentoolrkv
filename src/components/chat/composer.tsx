'use client'

/**
 * The message composer.
 *
 * Enter sends, Shift+Enter breaks the line — the convention every chat product
 * shares, and the one users will try first. While a turn is streaming the input
 * is locked and the send button becomes a stop button, so the only thing you
 * can do mid-stream is abort, never queue a second turn into the same history.
 *
 * The box auto-grows **without measuring anything**. An invisible replica of
 * the text shares one CSS grid cell with the textarea: the replica is a normal
 * block element, so it sizes itself, and the textarea stretches to the cell.
 * The usual `scrollHeight` dance is deliberately avoided — `scrollHeight` on a
 * textarea is not dependable across engines (it reported 1149px for an empty
 * one here), and a composer that silently pins itself open at max height is a
 * bad thing to discover in front of a client.
 */

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import { ArrowUpIcon, SquareIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'

export type ComposerHandle = { focus: () => void }

/** Typography must match between the textarea and its replica, or they drift. */
const FIELD_TYPOGRAPHY =
  'px-1.5 py-1 text-[13.5px] leading-relaxed font-sans'

export const Composer = forwardRef<
  ComposerHandle,
  {
    onSend: (text: string) => void
    onStop: () => void
    isStreaming: boolean
    /** Prefilled text the user is expected to edit before sending. */
    initialDraft?: string
  }
>(function Composer({ onSend, onStop, isStreaming, initialDraft = '' }, ref) {
  const [value, setValue] = useState(initialDraft)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
  }))

  // A prefilled prompt arrives from elsewhere in the app, so the caret has to
  // be put where the user can act on it. Deliberately not auto-sent: the point
  // of an example is that it is a starting point to edit.
  useEffect(() => {
    if (!initialDraft) return
    const node = textareaRef.current
    if (!node) return
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
  }, [initialDraft])

  function submit() {
    const text = value.trim()
    if (!text || isStreaming) return
    setValue('')
    onSend(text)
  }

  return (
    <div className="border-t bg-background/80 backdrop-blur-sm">
      <div className="mx-auto w-full max-w-3xl px-4 py-3">
        <div className="flex items-end gap-2 rounded-xl border bg-card p-2 shadow-sm focus-within:ring-3 focus-within:ring-ring/30">
          <div className="grid max-h-40 min-w-0 flex-1 overflow-y-auto">
            {/* Sizes the cell. The trailing space keeps a trailing newline
                from collapsing, so the box grows as you press Enter. */}
            <div
              aria-hidden
              className={`invisible col-start-1 row-start-1 whitespace-pre-wrap break-words ${FIELD_TYPOGRAPHY}`}
            >
              {value + ' '}
            </div>

            <textarea
              ref={textareaRef}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  submit()
                }
              }}
              disabled={isStreaming}
              rows={1}
              placeholder={
                isStreaming
                  ? 'Working…'
                  : 'Describe the leads you want — role, industry, size, location.'
              }
              aria-label="Message the co-pilot"
              className={`col-start-1 row-start-1 resize-none overflow-hidden bg-transparent outline-none placeholder:text-muted-foreground disabled:opacity-60 ${FIELD_TYPOGRAPHY}`}
            />
          </div>

          {isStreaming ? (
            <Button
              size="icon"
              variant="secondary"
              onClick={onStop}
              aria-label="Stop generating"
            >
              <SquareIcon className="size-3.5" />
            </Button>
          ) : (
            <Button
              size="icon"
              onClick={submit}
              disabled={!value.trim()}
              aria-label="Send message"
            >
              <ArrowUpIcon className="size-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
})
