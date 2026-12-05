import { describe, expect, it } from 'vitest'

import {
  contentPreferenceScore,
  isLongForm,
  isPaperCandidate,
  longFormLength,
} from '../src/core/research/quality.js'

function score(title: string, summary = '', url = 'https://example.com/post') {
  return contentPreferenceScore({ title, summary, url })
}

describe('contentPreferenceScore', () => {
  it('downranks news, tool lists, ads and jokes', () => {
    expect(score('刚刚宣布：某公司完成新一轮融资').lowQuality).toBe(true)
    expect(score('2026 年必备的 10 个效率工具合集').lowQuality).toBe(true)
    expect(score('限时优惠：免费领取课程').lowQuality).toBe(true)
    expect(score('笑死，这个段子太离谱了').lowQuality).toBe(true)
  })

  it('boosts depth, growth and health content', () => {
    expect(score('分布式系统架构设计与故障复盘', '深入分析原理和取舍').score).toBeGreaterThan(0.6)
    expect(score('分布式系统架构设计与故障复盘', '深入分析原理和取舍').lowQuality).toBe(false)
    expect(score('刻意练习与习惯养成：认知科学证据', '长期学习方法的复盘').score).toBeGreaterThan(0.6)
    expect(score('睡眠质量与认知表现：系统综述', '研究证据和实验数据').score).toBeGreaterThan(0.6)
  })

  it('penalizes list pages and missing summaries', () => {
    expect(score('文章标题', '', 'https://example.com/tag/ai').score).toBeLessThan(0.45)
  })
})


describe('discovery gates', () => {
  it('rejects papers from arxiv, journals and DOI pages', () => {
    expect(
      isPaperCandidate({
        url: 'https://arxiv.org/abs/2505.09343',
        source: 'arXiv',
        title: 'A paper',
        summary: '',
      }),
    ).toBe(true)
    expect(
      isPaperCandidate({
        url: 'https://openreview.net/forum?id=abc',
        source: 'Hacker News',
        title: 'Some paper',
        summary: '',
      }),
    ).toBe(true)
    expect(
      isPaperCandidate({
        url: 'https://blog.example.com/agent-engineering',
        source: 'InfoQ',
        title: 'Agent 工程实践复盘',
        summary: '一次真实项目的系统设计。',
      }),
    ).toBe(false)
  })

  it('only accepts 6k Chinese chars or 1.5k English words', () => {
    expect(isLongForm('中'.repeat(5_999))).toBe(false)
    expect(isLongForm('中'.repeat(6_000))).toBe(true)
    expect(isLongForm('word '.repeat(1_499))).toBe(false)
    expect(isLongForm('word '.repeat(1_500))).toBe(true)
    expect(longFormLength('中文中文')).toEqual({ chars: 4, han: 4, words: 0 })
  })
})
