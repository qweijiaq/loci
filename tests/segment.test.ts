import { describe, expect, it } from 'vitest'

import { segmentDoc } from '../src/core/pipeline/segment.js'
import type { ParsedDoc } from '../src/core/ingest/types.js'

function doc(text: string): ParsedDoc {
  return {
    kind: 'markdown',
    title: 'test',
    trust: 0.8,
    blocks: [{ text, modality: 'text' }],
    meta: {},
    quality: 1,
  }
}

describe('segmentDoc', () => {
  it('keeps character offsets aligned with the source', () => {
    const text = '# 标题\n\n第一段内容。第二句内容。\n\n第三段内容。'
    const passages = segmentDoc(doc(text))
    for (const passage of passages) {
      expect(text.slice(passage.charStart, passage.charEnd)).toBe(passage.text)
    }
  })

  it('tracks section paths from headings', () => {
    const passages = segmentDoc(doc('# 第三章\n\n## 3.2 注意力\n\n自注意力机制允许模型关注序列。'))
    const last = passages[passages.length - 1]
    expect(last?.sectionPath).toEqual(['第三章', '3.2 注意力'])
  })

  it('never splits mid-sentence', () => {
    const sentence = '这是一个很长的句子，用来测试切片不会从中间断开。'
    const text = sentence.repeat(80)
    const passages = segmentDoc(doc(text))
    expect(passages.length).toBeGreaterThan(1)
    for (const passage of passages) {
      expect(passage.text.endsWith('。')).toBe(true)
    }
  })

  it('does not cross block boundaries', () => {
    const parsed: ParsedDoc = {
      kind: 'pdf',
      title: 'x',
      trust: 0.8,
      blocks: [
        { text: '第一页内容。', modality: 'text', page: 1 },
        { text: '第二页内容。', modality: 'text', page: 2 },
      ],
      meta: {},
      quality: 1,
    }
    const passages = segmentDoc(parsed)
    expect(passages.map((p) => p.page)).toEqual([1, 2])
  })
})
