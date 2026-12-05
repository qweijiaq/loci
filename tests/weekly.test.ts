import { describe, expect, it } from 'vitest'

import { mostRecentWeeklyRun, nextWeeklyRun, withReferences } from '../src/core/writing/weekly.js'

describe('weekly brief scheduling', () => {
  it('finds the most recent and next Monday 09:00', () => {
    const now = new Date(2026, 10, 8, 12, 0, 0).getTime() // Sunday Nov 8 2026
    const recent = new Date(mostRecentWeeklyRun(now, 1, 9))
    expect(recent.getDay()).toBe(1)
    expect(recent.getHours()).toBe(9)
    expect(recent.getTime()).toBeLessThan(now)

    const next = new Date(nextWeeklyRun(now, 1, 9))
    expect(next.getDay()).toBe(1)
    expect(next.getHours()).toBe(9)
    expect(next.getTime()).toBeGreaterThan(now)
  })

  it('numbers citations and appends references', () => {
    const claims = [
      {
        claimId: 'c1',
        text: '事实一',
        quote: '原文一',
        kind: 'fact',
        confidence: 0.9,
        salience: 0.9,
        sourceId: 's1',
        sourceTitle: '资料一',
        sourceUri: 'u1',
        passageId: 'p1',
        passageText: '原文一',
        quoteStart: 0,
        quoteEnd: 3,
        page: null,
        startMs: null,
        endMs: null,
        corroborationCount: 0,
      },
      {
        claimId: 'c2',
        text: '事实二',
        quote: '原文二',
        kind: 'fact',
        confidence: 0.9,
        salience: 0.8,
        sourceId: 's1',
        sourceTitle: '资料一',
        sourceUri: 'u1',
        passageId: 'p1',
        passageText: '原文二',
        quoteStart: 4,
        quoteEnd: 7,
        page: null,
        startMs: null,
        endMs: null,
        corroborationCount: 0,
      },
    ] as never

    const output = withReferences('正文 [claim:c2] 和 [claim:c1]。', claims)
    expect(output).toContain('[1]')
    expect(output).toContain('[2]')
    expect(output).toContain('## 依据')
    expect(output).toContain('1. 原文二')
    expect(output).not.toContain('[claim:')
  })
})
