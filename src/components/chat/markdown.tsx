/**
 * A deliberately tiny Markdown renderer.
 *
 * The co-pilot writes short prose with the occasional bold phrase, list, or
 * inline code span. That is the whole grammar, so a full Markdown pipeline
 * would be ~40kb of dependency to render four constructs. This handles those
 * four and treats everything else as plain text.
 *
 * Nothing here uses `dangerouslySetInnerHTML` — every token becomes a React
 * node, so model output can never inject markup.
 */

import { Fragment, type ReactNode } from 'react'

/** Splits on `**bold**` and `` `code` `` without regex backtracking surprises. */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let index = 0

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }

    const token = match[0]
    const key = `${keyPrefix}-i${index}`
    index += 1

    if (token.startsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>,
      )
    } else {
      nodes.push(
        <code
          key={key}
          className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground"
        >
          {token.slice(1, -1)}
        </code>,
      )
    }

    lastIndex = match.index + token.length
  }

  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

type Block =
  | { kind: 'p'; lines: string[] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }

function parse(source: string): Block[] {
  const blocks: Block[] = []

  for (const rawLine of source.split('\n')) {
    const line = rawLine.trimEnd()
    const previous = blocks[blocks.length - 1]

    if (!line.trim()) {
      // A blank line closes whatever was open.
      if (previous) blocks.push({ kind: 'p', lines: [] })
      continue
    }

    const bullet = /^\s*[-*]\s+(.*)$/.exec(line)
    if (bullet) {
      if (previous?.kind === 'ul') previous.items.push(bullet[1])
      else blocks.push({ kind: 'ul', items: [bullet[1]] })
      continue
    }

    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (numbered) {
      if (previous?.kind === 'ol') previous.items.push(numbered[1])
      else blocks.push({ kind: 'ol', items: [numbered[1]] })
      continue
    }

    // Headings are stripped to plain emphasis — short replies should not have
    // section headers, and a stray `##` should not render as one.
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line)
    const content = heading ? `**${heading[1]}**` : line

    if (previous?.kind === 'p' && previous.lines.length > 0) previous.lines.push(content)
    else blocks.push({ kind: 'p', lines: [content] })
  }

  return blocks.filter(
    (block) =>
      (block.kind === 'p' && block.lines.length > 0) ||
      (block.kind !== 'p' && block.items.length > 0),
  )
}

export function Markdown({ children }: { children: string }) {
  const blocks = parse(children)

  return (
    <div className="space-y-2.5 text-[13.5px] leading-[1.65] text-foreground/90">
      {blocks.map((block, blockIndex) => {
        if (block.kind === 'ul' || block.kind === 'ol') {
          const ListTag = block.kind === 'ul' ? 'ul' : 'ol'
          return (
            <ListTag
              key={blockIndex}
              className={
                block.kind === 'ul'
                  ? 'ml-4 list-disc space-y-1 marker:text-muted-foreground'
                  : 'ml-4 list-decimal space-y-1 marker:text-muted-foreground'
              }
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex} className="pl-0.5">
                  {renderInline(item, `${blockIndex}-${itemIndex}`)}
                </li>
              ))}
            </ListTag>
          )
        }

        return (
          <p key={blockIndex}>
            {block.lines.map((line, lineIndex) => (
              <Fragment key={lineIndex}>
                {lineIndex > 0 ? <br /> : null}
                {renderInline(line, `${blockIndex}-${lineIndex}`)}
              </Fragment>
            ))}
          </p>
        )
      })}
    </div>
  )
}
