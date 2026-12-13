import { useEffect, useState } from 'react'
import type { NoteSummary } from '../../shared/models.js'

// Read the saved quotation, so editing or removing the note also updates its highlight.
function quoteRange(block: Element, quote: string) {
  const text = block.textContent || ''
  const start = text.indexOf(quote)
  if (start < 0) return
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
  const [notes, setNotes] = useState<NoteSummary[]>([])
  useEffect(() => {
    if (!enabled) return
    let live = true
    void window.kg.notes(id).then(rows => {
      if (live) setNotes(rows)
    }).catch(() => {})
    return () => { live = false }
  }, [id, enabled, revision])
  useEffect(() => {
    if (!enabled || !notes.length || !CSS.highlights) return
    const blocks = document.querySelectorAll('.item-passage-text,.item-passage-translation,.transcript-clean-para')
    const marked = new Highlight()
    for (const note of notes) {
      for (const line of note.body.split('\n')) {
        if (!line.startsWith('> ')) continue
        const quote = line.slice(2).trim()
        if (quote.length < 2) continue
        for (const block of blocks) {
          const range = quoteRange(block, quote)
          if (range) { marked.add(range); break }
        }
      }
    }
    CSS.highlights.set('excerpt', marked)
    return () => { CSS.highlights.delete('excerpt') }
  }, [notes, enabled, content, revision])
  return notes
}
