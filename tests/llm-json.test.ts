import { describe, expect, it } from 'vitest'

import { extractJson } from '../src/core/ai/llm.js'

describe('extractJson', () => {
  it('parses plain JSON wrapped in a code fence', () => {
    const parsed = extractJson('```json\n{"claims":[{"text":"a"}]}\n```') as {
      claims: Array<{ text: string }>
    }
    expect(parsed.claims[0]?.text).toBe('a')
  })

  it('repairs unescaped quotes inside strings', () => {
    const raw =
      '{"claims":[{"quote":"他说"你好"然后走了","text":"他说"你好"然后走了"}]}'
    const parsed = extractJson(raw) as { claims: Array<{ quote: string }> }
    expect(parsed.claims).toHaveLength(1)
    expect(parsed.claims[0]?.quote).toContain('你好')
  })

  it('drops trailing commas and closes truncated containers', () => {
    const raw = '{"claims":[{"quote":"第一句话在这里","text":"第一句话在这里",},'
    const parsed = extractJson(raw) as { claims: Array<{ quote: string }> }
    expect(parsed.claims[0]?.quote).toBe('第一句话在这里')
  })

  it('takes the first balanced object when the model appends explanation', () => {
    const raw = '{"claims":[]}\n\n以上是抽取结果。'
    const parsed = extractJson(raw) as { claims: unknown[] }
    expect(parsed.claims).toEqual([])
  })
})
