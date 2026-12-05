import { describe, expect, it } from 'vitest'

import { estimateTokens, ftsQuery, searchText, tokenize } from '../src/core/util/tokenize.js'

describe('tokenize', () => {
  it('produces latin words and CJK bigrams', () => {
    const tokens = tokenize('BERT 使用 Transformer 架构')
    expect(tokens).toContain('bert')
    expect(tokens).toContain('transformer')
    expect(tokens).toContain('架构')
    expect(tokens).toContain('使用')
  })

  it('handles single CJK characters', () => {
    expect(tokenize('猫')).toEqual(['猫'])
  })

  it('keeps two-character Chinese terms searchable', () => {
    const tokens = tokenize('向量模型')
    expect(tokens).toContain('向量')
    expect(tokens).toContain('模型')
  })

  it('builds a safe FTS query', () => {
    expect(ftsQuery('什么是 自注意力？')).toBe('"什么" "么是" "自注" "注意" "意力"')
    expect(ftsQuery('   ')).toBeNull()
  })

  it('estimates tokens', () => {
    expect(estimateTokens('中文四个字')).toBe(5)
    expect(estimateTokens('abcd')).toBe(1)
  })

  it('joins search text with spaces', () => {
    expect(searchText('模型')).toBe('模型')
  })
})
