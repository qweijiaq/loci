import { describe, expect, it } from 'vitest'

import {
  ExtractSchema,
  validateClaims,
  type ExtractedClaim,
} from '../src/core/pipeline/extract.js'

const passage =
  '自注意力机制允许模型在处理序列中每个位置时关注序列中的所有其他位置。因为自注意力机制不依赖循环结构，所以它可以并行处理整个序列。'

function claim(partial: Partial<ExtractedClaim>): ExtractedClaim {
  return {
    quote: '自注意力机制允许模型在处理序列中每个位置时关注序列中的所有其他位置。',
    text: '自注意力机制允许模型关注序列中的所有位置',
    kind: 'definition',
    confidence: 0.9,
    salience: 0.8,
    concepts: [{ name: '自注意力机制', type: 'method', role: 'subject' }],
    relations: [],
    ...partial,
  }
}

describe('validateClaims', () => {
  it('keeps claims whose quote is verbatim', () => {
    const result = validateClaims(passage, [claim({})])
    expect(result.claims).toHaveLength(1)
    expect(result.dropped).toEqual({})
  })

  it('drops hallucinated quotes', () => {
    const result = validateClaims(passage, [
      claim({ quote: '自注意力机制完全取代了卷积神经网络。' }),
    ])
    expect(result.claims).toHaveLength(0)
    expect(result.dropped.quote_not_found).toBe(1)
  })

  it('drops quotes that are too short', () => {
    const result = validateClaims(passage, [claim({ quote: '自注意力' })])
    expect(result.dropped.quote_length).toBe(1)
  })

  it('keeps the claim and prunes concepts that do not appear in the passage', () => {
    const result = validateClaims(passage, [
      claim({
        concepts: [
          { name: '自注意力机制', type: 'method', role: 'subject' },
          { name: '扩散模型', type: 'method', role: 'object' },
        ],
        relations: [{ src: '自注意力机制', rel: 'causes', dst: '扩散模型' }],
      }),
    ])
    expect(result.claims).toHaveLength(1)
    expect(result.claims[0]?.concepts.map((c) => c.name)).toEqual(['自注意力机制'])
    expect(result.claims[0]?.relations).toEqual([])
  })

  it('keeps the claim when every concept is ungrounded', () => {
    const result = validateClaims(passage, [
      claim({ concepts: [{ name: '扩散模型', type: 'method', role: 'subject' }] }),
    ])
    expect(result.claims).toHaveLength(1)
    expect(result.claims[0]?.concepts).toEqual([])
    expect(result.dropped.concept_not_grounded).toBeUndefined()
  })

  it('keeps the claim when the model invents an unknown relation name', () => {
    const parsed = ExtractSchema.parse({
      claims: [
        {
          quote: '自注意力机制不依赖循环结构',
          text: '自注意力机制不依赖循环结构',
          kind: 'fact',
          concepts: [
            { name: '自注意力机制', type: 'method', role: 'subject' },
            { name: '序列', type: 'term', role: 'object' },
          ],
          relations: [{ src: '自注意力机制', rel: '导致结果', dst: '序列' }],
        },
      ],
    })
    expect(parsed.claims[0]?.relations[0]?.rel).toBe('导致结果')
    const result = validateClaims(passage, parsed.claims as ExtractedClaim[])
    expect(result.claims).toHaveLength(1)
    expect(result.claims[0]?.relations).toEqual([])
  })

  it('filters relations that reference unknown concepts', () => {
    const result = validateClaims(passage, [
      claim({
        relations: [{ src: '自注意力机制', rel: 'causes', dst: '并行计算' }],
      }),
    ])
    expect(result.claims[0]?.relations).toEqual([])
  })

  it('records the quote offset inside the passage', () => {
    const result = validateClaims(passage, [claim({})])
    const quoteStart = (result.claims[0] as ExtractedClaim & { quoteStart?: number }).quoteStart
    expect(passage.slice(quoteStart, (quoteStart ?? 0) + result.claims[0]!.quote.length)).toBe(
      result.claims[0]!.quote,
    )
  })

  it('deduplicates identical claims', () => {
    const result = validateClaims(passage, [claim({}), claim({})])
    expect(result.claims).toHaveLength(1)
    expect(result.dropped.duplicate).toBe(1)
  })

  it('deduplicates claims that differ only in whitespace or letter case', () => {
    const result = validateClaims(passage, [
      claim({ text: '自注意力机制 允许模型关注序列中的所有位置' }),
      claim({ text: '自注意力机制允许模型关注序列中的所有位置' }),
    ])
    expect(result.claims).toHaveLength(1)
    expect(result.dropped.duplicate).toBe(1)
  })
})
