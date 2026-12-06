import { describe, expect, it } from 'vitest'

import { segmentDoc } from '../src/core/pipeline/segment.js'
import type { ParsedDoc } from '../src/core/ingest/types.js'

function doc(text: string): ParsedDoc {
  return {
    kind: 'web',
    title: 't',
    trust: 0.7,
    blocks: [{ text, modality: 'text' }],
    meta: {},
    quality: 1,
  }
}

describe('segment protects code and tables', () => {
  it('keeps a fenced code block whole even with semicolons inside', () => {
    const code = [
      '```',
      'for i in range(10); do',
      '  echo $i;',
      '  sleep 0.5;',
      'done;',
      '```',
    ].join('\n')
    // 前导长文把缓冲区推到 flush 边界，围栏正好落在边界附近——没有保护就会劈叉
    const filler = Array.from({ length: 40 }, (_, i) => `这是第${i}个句子，用来填充片段长度，逼出边界切分。`).join('')
    const prose = filler + '\n\n' + code + '\n\n' + filler
    const passages = segmentDoc(doc(prose))
    const withFence = passages.filter((p) => p.text.includes('```'))
    expect(withFence.length).toBe(1)
    expect(withFence[0]!.text.match(/```/g)).toHaveLength(2)
    expect(withFence[0]!.text).toContain('echo $i')
    expect(withFence[0]!.text).toContain('done;')
  })

  it('keeps consecutive table rows in one passage', () => {
    const table = [
      '| 方案 | 代价 | 说明 |',
      '| --- | --- | --- |',
      '| hash分表 | 扩容难 | 适合均匀访问 |',
      '| range分表 | 热点 | 适合时间查询 |',
    ].join('\n')
    const filler = Array.from({ length: 40 }, (_, i) => `这是第${i}个句子，用来填充片段长度，逼出边界切分。`).join('')
    const prose = filler + '\n\n' + table + '\n\n' + filler
    const passages = segmentDoc(doc(prose))
    const tableRows = passages.filter((p) => p.text.includes('分表'))
    expect(tableRows).toHaveLength(1)
    expect(tableRows[0]!.text).toContain('hash分表')
    expect(tableRows[0]!.text).toContain('range分表')
  })
})
