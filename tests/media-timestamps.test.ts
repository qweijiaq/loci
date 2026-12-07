import { describe, expect, it } from 'vitest'

import { splitTranscriptWithTime } from '../src/core/ingest/media.js'

describe('splitTranscriptWithTime', () => {
  it('splits a long ASR chunk into sentence-level cues with proportional timestamps', () => {
    const s1 = '第一句话讲清楚了一个概念。' // 11 chars
    const s2 = '第二句话继续展开说明它的适用边界。' // 17
    const cues = splitTranscriptWithTime(s1 + s2, 0, 120_000)
    expect(cues.length).toBe(2)
    expect(cues[0]!.text).toBe(s1)
    expect(cues[1]!.text).toBe(s2)
    expect(cues[0]!.startMs).toBe(0)
    expect(cues[0]!.endMs).toBeLessThan(120_000)
    expect(cues[1]!.startMs).toBeCloseTo(cues[0]!.endMs, 0)
    expect(cues[cues.length - 1]!.endMs).toBe(120_000)
  })

  it('groups very short sentences into readable cues (max ~60 chars)', () => {
    const text = '短句一。短句二。短句三。短句四。短句五。短句六。短句七。短句八。'
    const cues = splitTranscriptWithTime(text, 10_000, 20_000)
    expect(cues.length).toBeLessThan(8)
    expect(cues.length).toBeGreaterThan(1)
    for (const cue of cues) expect(cue.text.length).toBeLessThanOrEqual(64)
    expect(cues[0]!.startMs).toBe(10_000)
  })

  it('returns a single cue when there is no sentence punctuation', () => {
    const cues = splitTranscriptWithTime('没有标点的一长串转写文本内容', 0, 30_000)
    expect(cues).toHaveLength(1)
    expect(cues[0]!.endMs).toBe(30_000)
  })

  it('drops empty input', () => {
    expect(splitTranscriptWithTime('   ', 0, 10_000)).toEqual([])
  })
})
