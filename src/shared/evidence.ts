import type { ClaimEvidence } from './models.js'

export type AnswerOrigin = 'model' | 'evidence' | 'notes' | 'empty' | 'fallback' | 'interrupted'
export const answerHeading: Record<AnswerOrigin, string> = {
  model: '综合回答', evidence: '相关要点', notes: '笔记摘录', empty: '检索结果',
  fallback: '模型未完成，已列出要点', interrupted: '回答未完成',
}

type SourceQuote = Pick<ClaimEvidence, 'claimId' | 'quote' | 'passageText' | 'sourceId' | 'kind'>

export function exactExcerpt(row: SourceQuote) {
  return !!row.quote.trim() && row.passageText.includes(row.quote)
}
export function citationSummary(answer: string, rows: SourceQuote[], conflicts = 0, origin: AnswerOrigin = 'model') {
  const ids = new Set(Array.from(answer.matchAll(/\[claim:([^\]]+)\]/g), (m) => m[1]))
  const cited = rows.filter((r) => ids.has(r.claimId))
  const found = cited.filter(exactExcerpt)
  const sources = new Set(found.map((r) => r.sourceId)).size
  const unknown = ids.size - new Set(found.map((r) => r.claimId)).size
  const label = [
    origin === 'model' ? 'AI 综合' : origin === 'evidence' ? '本地检索' : '',
    sources ? `${sources} 篇资料可核对原句`
      : origin === 'empty' ? '暂无相关资料' : origin === 'notes' ? '仅供参考' : '缺少可核验引用',
    unknown ? `${unknown} 处引用待核实` : '',
    conflicts ? '可能有不同说法' : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return { sources, unknown, label }
}

// Only compare opposing predicates in otherwise matching clauses. Negation in an
// explanation ("因为…没有…") doesn't contradict the preceding statement.
export function possibleContrast(left: string, right: string): boolean {
  function clauses(text: string) {
    return text.normalize('NFKC').toLowerCase().split(/[，。；？！、,;.!?\n]/u)
      .map(part => part.replace(/[\s“”‘’"':：]/gu, ''))
      .filter(part => part.length >= 6)
  }
  const a = clauses(left)
  const b = clauses(right)
  function disagrees(negative: string[], other: string[]) {
    const affirmative = new Set(other)
    return negative.some(clause => {
      const normalized = clause.replace(/并非|(?:并)?不(?=是|应|能|可|会|需要|存在|具有|具备|支持|适用|属于|建议|包含|依赖|允许|等于|代表|意味着)|没(?=有)|未(?=能|达到|通过|证实)/u,
        word => word === '并非' ? '是' : '')
      return normalized !== clause && affirmative.has(normalized)
    })
  }
  return disagrees(a, b) || disagrees(b, a)
}
