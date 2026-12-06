import { describe, expect, it } from 'vitest'

import { validateClaims, type ExtractedClaim } from '../src/core/pipeline/extract.js'

const passage =
  '自注意力机制，允许模型关注所有位置——这是并行化的基础。随后需要位置编码来补充顺序信息。'

function claim(partial: Partial<ExtractedClaim>): ExtractedClaim {
  return {
    quote: '自注意力机制，允许模型关注所有位置',
    text: '自注意力机制允许模型关注所有位置',
    kind: 'fact',
    confidence: 0.9,
    salience: 0.8,
    concepts: [],
    relations: [],
    ...partial,
  }
}

describe('quote tolerant locating', () => {
  it('keeps a claim whose quote differs only in whitespace', () => {
    const result = validateClaims(passage, [
      claim({ quote: '自注意力机制， 允许模型关注所有位置' }),
    ])
    expect(result.claims).toHaveLength(1)
    expect(result.dropped.quote_not_found ?? 0).toBe(0)
  })

  it('keeps a claim whose quote normalized punctuation (ASCII vs fullwidth)', () => {
    const result = validateClaims(passage, [
      claim({ quote: '自注意力机制,允许模型关注所有位置' }),
    ])
    expect(result.claims).toHaveLength(1)
  })

  it('still drops genuinely hallucinated quotes', () => {
    const result = validateClaims(passage, [
      claim({ quote: '卷积神经网络完全取代了自注意力机制' }),
    ])
    expect(result.claims).toHaveLength(0)
    expect(result.dropped.quote_not_found).toBe(1)
  })

  it('reports the original-text offset for a normalized match', () => {
    const result = validateClaims(passage, [
      claim({ quote: '自注意力机制， 允许模型关注所有位置' }),
    ])
    const kept = result.claims[0] as ExtractedClaim & { quoteStart?: number }
    expect(typeof kept.quoteStart).toBe('number')
    expect(passage.slice(kept.quoteStart!, kept.quoteStart! + '自注意力机制，允许模型关注所有位置'.length)).toContain(
      '自注意力机制',
    )
  })
})
