import { memo, useRef } from 'react'

import type { ClaimEvidence } from '../../shared/models.js'

type Block =
  | { type: 'h1' | 'h2' | 'h3' | 'quote' | 'hr'; text?: string }
  | { type: 'p'; text: string }
  | { type: 'ul' | 'ol'; items: string[] }

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let paragraph: string[] = []
  let list: { type: 'ul' | 'ol'; items: string[] } | null = null

  const flushParagraph = () => {
    if (paragraph.length === 0) return
    blocks.push({ type: 'p', text: paragraph.join(' ') })
    paragraph = []
  }
  const flushList = () => {
    if (!list) return
    blocks.push(list)
    list = null
  }

  for (const raw of lines) {
    const line = raw.trimEnd()
    if (!line.trim()) {
      flushParagraph()
      flushList()
      continue
    }
    if (/^#\s+/.test(line)) {
      flushParagraph()
      flushList()
      blocks.push({ type: 'h1', text: line.replace(/^#\s+/, '') })
      continue
    }
    if (/^##\s+/.test(line)) {
      flushParagraph()
      flushList()
      blocks.push({ type: 'h2', text: line.replace(/^##\s+/, '') })
      continue
    }
    if (/^###\s+/.test(line)) {
      flushParagraph()
      flushList()
      blocks.push({ type: 'h3', text: line.replace(/^###\s+/, '') })
      continue
    }
    if (/^>\s?/.test(line)) {
      flushParagraph()
      flushList()
      blocks.push({ type: 'quote', text: line.replace(/^>\s?/, '') })
      continue
    }
    if (/^-{3,}$/.test(line.trim())) {
      flushParagraph()
      flushList()
      blocks.push({ type: 'hr' })
      continue
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    if (bullet) {
      flushParagraph()
      if (!list || list.type !== 'ul') {
        flushList()
        list = { type: 'ul', items: [] }
      }
      list.items.push(bullet[1] ?? '')
      continue
    }
    const ordered = /^\d+\.\s+(.*)$/.exec(line)
    if (ordered) {
      flushParagraph()
      if (!list || list.type !== 'ol') {
        flushList()
        list = { type: 'ol', items: [] }
      }
      list.items.push(ordered[1] ?? '')
      continue
    }
    flushList()
    paragraph.push(line.trim())
  }

  flushParagraph()
  flushList()
  return blocks
}

/** 短文本（引语/摘录）的内联渲染：去掉行首列表符，处理加粗/行内代码。 */
export function InlineText({ text }: { text: string }) {
  const cleaned = text.replace(/^\s*[-•*]\s*/, '').replace(/\s*\n\s*/g, ' ')
  return <>{inline(cleaned, new Map(), [], () => {}, 'it')}</>
}

function inline(
  text: string,
  claimIndex: Map<string, number>,
  claims: ClaimEvidence[],
  onCite: (claim: ClaimEvidence) => void,
  keyPrefix: string,
) {
  const pieces = text.split(/(\[claim:[A-Za-z0-9_-]+\])/g)
  return pieces.map((piece, index) => {
    const key = `${keyPrefix}-${index}`
    const citation = /^\[claim:([A-Za-z0-9_-]+)\]$/.exec(piece)
    if (citation) {
      const id = citation[1] ?? ''
      const number = claimIndex.get(id)
      const claim = claims.find((item) => item.claimId === id)
      if (!number || !claim) return null
      return (
        <button key={key} className="cite" onClick={() => onCite(claim)} data-tip={claim.quote}>
          {number}
        </button>
      )
    }
    return <span key={key}>{emphasis(piece, key)}</span>
  })
}

function emphasis(text: string, keyPrefix: string) {
  const pieces = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return pieces.map((piece, index) => {
    const key = `${keyPrefix}-${index}`
    if (/^\*\*[^*]+\*\*$/.test(piece)) {
      return <strong key={key}>{piece.slice(2, -2)}</strong>
    }
    if (/^`[^`]+`$/.test(piece)) {
      return <code key={key}>{piece.slice(1, -1)}</code>
    }
    return <span key={key}>{piece}</span>
  })
}

/** 极简 Markdown：标题、段落、列表、引用、加粗、行内代码、引用标记。 */
export const MarkdownAnswer = memo(function MarkdownAnswer({
  text,
  claims,
  onCite,
}: {
  text: string
  claims: ClaimEvidence[]
  onCite: (claim: ClaimEvidence) => void
}) {
  const claimIndex = new Map(claims.map((claim, index) => [claim.claimId, index + 1]))
  // 流式输出时只重解析最后一个空行之后的增量，已完成块复用缓存
  const cacheRef = useRef<{ head: string; blocks: Block[] } | null>(null)
  const cut = text.lastIndexOf('\n\n')
  let blocks: Block[]
  if (cut > 0) {
    const head = text.slice(0, cut)
    const cached = cacheRef.current
    if (cached && cached.head === head) {
      blocks = [...cached.blocks, ...parseBlocks(text.slice(cut))]
    } else {
      const headBlocks = parseBlocks(head)
      cacheRef.current = { head, blocks: headBlocks }
      blocks = [...headBlocks, ...parseBlocks(text.slice(cut))]
    }
  } else {
    blocks = parseBlocks(text)
  }

  return (
    <>
      {blocks.map((block, index) => {
        const key = `b-${index}`
        if (block.type === 'hr') return <hr key={key} />
        if (block.type === 'h1') {
          return <h2 key={key}>{inline(block.text ?? '', claimIndex, claims, onCite, key)}</h2>
        }
        if (block.type === 'h2') {
          return <h3 key={key}>{inline(block.text ?? '', claimIndex, claims, onCite, key)}</h3>
        }
        if (block.type === 'h3') {
          return <h4 key={key}>{inline(block.text ?? '', claimIndex, claims, onCite, key)}</h4>
        }
        if (block.type === 'quote') {
          return (
            <blockquote key={key}>
              {inline(block.text ?? '', claimIndex, claims, onCite, key)}
            </blockquote>
          )
        }
        if (block.type === 'ul' || block.type === 'ol') {
          const List = block.type === 'ul' ? 'ul' : 'ol'
          return (
            <List key={key}>
              {block.items.map((item, itemIndex) => (
                <li key={`${key}-${itemIndex}`}>
                  {inline(item, claimIndex, claims, onCite, `${key}-${itemIndex}`)}
                </li>
              ))}
            </List>
          )
        }
        if (block.type === 'p') {
          return <p key={key}>{inline(block.text, claimIndex, claims, onCite, key)}</p>
        }
        return null
      })}
    </>
  )
})
