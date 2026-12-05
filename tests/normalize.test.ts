import { describe, expect, it } from 'vitest'

import { coerceExtraction } from '../src/core/pipeline/normalize.js'

describe('coerceExtraction', () => {
  it('accepts a bare array', () => {
    const result = coerceExtraction([{ quote: '一段足够长的原文引用', text: '一条断言' }])
    expect(result.claims).toHaveLength(1)
  })

  it('accepts {claims} / {data} shapes', () => {
    expect(coerceExtraction({ claims: [{}] }).claims).toHaveLength(1)
    expect(coerceExtraction({ data: [{}, {}] }).claims).toHaveLength(2)
    expect(coerceExtraction({}).claims).toHaveLength(0)
  })

  it('maps aliased field names', () => {
    const claim = coerceExtraction({
      claims: [{ evidence: '原文引用内容足够长', statement: '这是一条断言', type: '事实' }],
    }).claims[0] as Record<string, unknown>
    expect(claim.quote).toBe('原文引用内容足够长')
    expect(claim.text).toBe('这是一条断言')
    expect(claim.kind).toBe('fact')
  })

  it('turns string concepts into objects', () => {
    const claim = coerceExtraction({
      claims: [{ quote: '原文引用内容足够长', text: '断言', concepts: ['自注意力机制', '序列'] }],
    }).claims[0] as { concepts: Array<{ name: string; role: string }> }
    expect(claim.concepts).toHaveLength(2)
    expect(claim.concepts[0]?.name).toBe('自注意力机制')
    expect(claim.concepts[0]?.role).toBe('context')
  })

  it('infers kind when missing', () => {
    const claim = coerceExtraction({
      claims: [{ quote: '引用内容足够长', text: '因为自注意力不依赖循环结构，所以可以并行' }],
    }).claims[0] as { kind: string }
    expect(claim.kind).toBe('causal')
  })

  it('accepts relation triples and maps relation names', () => {
    const claim = coerceExtraction({
      claims: [
        {
          quote: '引用内容足够长',
          text: '断言',
          concepts: ['A', 'B'],
          relations: [['A', '导致', 'B']],
        },
      ],
    }).claims[0] as { relations: Array<{ src: string; rel: string; dst: string }> }
    expect(claim.relations[0]).toEqual({ src: 'A', rel: 'causes', dst: 'B' })
  })

  it('keeps confidence numeric', () => {
    const claim = coerceExtraction({
      claims: [{ quote: '引用内容足够长', text: '断言', confidence: '0.85' }],
    }).claims[0] as { confidence: number }
    expect(claim.confidence).toBeCloseTo(0.85)
  })
})
