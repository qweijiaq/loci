import type { Anchor } from './desk.js'
type TextBlock = { passage: string; text: string }

// Prefer the original position. If content moved, only mark a unique match.
export function locate(blocks: TextBlock[], quote: string, anchor?: Anchor) {
  if (!quote) return
  let best = 0,
    clash = false,
    match: { block: number; offset: number } | undefined
  for (const [block, row] of blocks.entries()) {
    for (
      let offset = row.text.indexOf(quote);
      offset !== -1;
      offset = row.text.indexOf(quote, offset + 1)
    ) {
      let score = 1
      if (anchor) {
        const same = anchor.passage ? anchor.passage === row.passage : anchor.block === block
        if (same) score += 2
        if (same && anchor.offset === offset) score++
        if (anchor.before && row.text.slice(0, offset).endsWith(anchor.before)) score += 3
        if (anchor.after && row.text.startsWith(anchor.after, offset + quote.length)) score += 3
      }
      if (score > best) {
        best = score
        match = { block, offset }
        clash = false
      } else if (score === best) clash = true
    }
  }
  return clash ? undefined : match
}
