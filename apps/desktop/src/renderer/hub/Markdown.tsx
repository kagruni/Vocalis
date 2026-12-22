import type { ReactNode } from 'react'

/** Bold, italic, inline code and links within one line of text. */
function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    const token = match[0]
    const at = match.index
    if (at > cursor) nodes.push(text.slice(cursor, at))
    const key = `${at}`
    if (token.startsWith('**')) nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>)
    else if (token.startsWith('`')) nodes.push(<code key={key}>{token.slice(1, -1)}</code>)
    else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
      nodes.push(
        <a key={key} href={link?.[2]} target="_blank" rel="noreferrer">
          {link?.[1]}
        </a>,
      )
    } else nodes.push(<em key={key}>{token.slice(1, -1)}</em>)
    cursor = at + token.length
  }
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'paragraph'; text: string }

function parse(source: string): Block[] {
  const blocks: Block[] = []
  let paragraph: string[] = []
  const flush = (): void => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', text: paragraph.join(' ') })
    paragraph = []
  }
  for (const line of source.replace(/\r/g, '').split('\n')) {
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line)
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    const item = bullet?.[1] ?? numbered?.[1]
    if (heading?.[1] && heading[2] !== undefined) {
      flush()
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] })
    } else if (item !== undefined) {
      flush()
      const ordered = !bullet
      const last = blocks.at(-1)
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(item)
      else blocks.push({ kind: 'list', ordered, items: [item] })
    } else if (line.trim() === '') {
      flush()
    } else {
      paragraph.push(line.trim())
    }
  }
  flush()
  return blocks
}

/**
 * Renders the subset of Markdown that generated notes and chat answers use: headings, lists,
 * paragraphs and inline emphasis. Everything is built as elements, so nothing in the text can
 * inject markup.
 */
export function Markdown({ source }: { source: string }) {
  return (
    <div className="markdown">
      {parse(source).map((block, index) => {
        if (block.kind === 'heading') {
          const Tag = block.level <= 1 ? 'h3' : block.level === 2 ? 'h4' : 'h5'
          return <Tag key={index}>{inline(block.text)}</Tag>
        }
        if (block.kind === 'list') {
          const Tag = block.ordered ? 'ol' : 'ul'
          return (
            <Tag key={index}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{inline(item)}</li>
              ))}
            </Tag>
          )
        }
        return <p key={index}>{inline(block.text)}</p>
      })}
    </div>
  )
}
