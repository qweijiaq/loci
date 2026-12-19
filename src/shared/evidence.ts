import type { ClaimEvidence } from './models.js'

type SourceQuote = Pick<ClaimEvidence, 'claimId' | 'quote' | 'passageText' | 'sourceId' | 'kind'>

export function exactExcerpt(row: SourceQuote) {
  return !!row.quote.trim() && row.passageText.includes(row.quote)
}
export function citationSummary(answer: string, rows: SourceQuote[], conflicts = 0) {
  const ids = new Set(Array.from(answer.matchAll(/\[claim:([^\]]+)\]/g), (m) => m[1]))
  const cited = rows.filter((r) => ids.has(r.claimId))
  const found = cited.filter(exactExcerpt)
  const sources = new Set(found.map((r) => r.sourceId)).size
  const unknown = ids.size - new Set(found.map((r) => r.claimId)).size
  const label = [
    'AI 综合',
    sources ? `${sources} 篇资料可核对原句` : '缺少可核验引用',
    unknown ? `${unknown} 处引用待核实` : '',
    conflicts ? '有不同说法' : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return { sources, unknown, label }
}
