import { locate } from '../../shared/anchors.js'
import type { Anchor } from '../../shared/desk.js'
import { useEffect, useState } from 'react'
import type { NoteSummary } from '../../shared/models.js'

// Read the saved quotation, so editing or removing the note also updates its highlight.
const selector = '.item-passage-text,.item-passage-translation,.transcript-clean-para'
function passageId(block: Element) {
  return block.closest('[data-passage-id]')?.getAttribute('data-passage-id') || ''
}

export function captureAnchor(sourceId: string, quote: string): Anchor | undefined {
  const selection = window.getSelection()
  if (!quote || !selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  const element =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as Element)
      : range.startContainer.parentElement
  const holder = element?.closest(selector)
  if (!holder || !holder.contains(range.endContainer)) return
  const prefix = document.createRange()
  prefix.selectNodeContents(holder)
  prefix.setEnd(range.startContainer, range.startOffset)
  const offset = prefix.toString().length + range.toString().indexOf(quote)
  const text = holder.textContent ?? ''
  return {
    sourceId,
    noteId: '',
    quote,
    passage: passageId(holder),
    block: Array.from(document.querySelectorAll(selector)).indexOf(holder),
    offset,
    before: text.slice(Math.max(0, offset - 32), offset),
    after: text.slice(offset + quote.length, offset + quote.length + 32),
  }
}

function quoteRange(block: Element, quote: string, start: number) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  const range = new Range()
  let offset = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + (node.textContent?.length || 0)
    if (start >= offset && start < next) range.setStart(node, start - offset)
    if (start + quote.length <= next) {
      range.setEnd(node, start + quote.length - offset)
      return range
    }
    offset = next
  }
}

export function useHighlights(id: string, enabled: boolean, revision: string, content: unknown) {
  const [anchors, setAnchors] = useState<Anchor[]>([])
  const [notes, setNotes] = useState<NoteSummary[]>([])
  useEffect(() => {
    if (!enabled) return
    let live = true
    void Promise.all([window.kg.notes(id), window.kg.work('anchors', id)])
      .then(([rows, marks]) => {
        if (live) {
          setNotes(rows)
          setAnchors(marks)
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [id, enabled, revision])
  useEffect(() => {
    if (!enabled || !notes.length || !CSS.highlights) return
    const blocks = Array.from(document.querySelectorAll(selector))
    const texts = blocks.map((b) => ({ text: b.textContent ?? '', passage: passageId(b) }))
    const marked = new Highlight()
    for (const note of notes) {
      if (!note.sourceIds.includes(id)) continue
      const saved = anchors.filter((a) => a.noteId === note.id && a.sourceId === id)
      for (const line of note.body.split('\n')) {
        if (!line.startsWith('> ')) continue
        const quote = line.slice(2).trim()
        if (quote.length < 2) continue
        const pos = locate(
          texts,
          quote,
          saved.find((a) => a.quote === quote),
        )
        if (!pos) continue
        const range = quoteRange(blocks[pos.block]!, quote, pos.offset)
        if (range) marked.add(range)
      }
    }
    CSS.highlights.set('excerpt', marked)
    return () => {
      CSS.highlights.delete('excerpt')
    }
  }, [notes, enabled, content, revision, anchors, id])
  return notes
}
