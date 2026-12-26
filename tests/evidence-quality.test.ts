import { describe, it, expect } from 'vitest'
import { citationSummary, exactExcerpt, possibleContrast } from '../src/shared/evidence.js'
import { locate } from '../src/shared/anchors.js'
const one = {
  claimId: 'A',
  kind: 'opinion' as const,
  sourceId: 'article',
  quote: '资料要精读',
  passageText: '我认为资料要精读。',
}
const two = {
  claimId: 'B',
  kind: 'opinion' as const,
  sourceId: 'book',
  quote: '可以略读',
  passageText: '附录可以略读。',
}

describe('固定样例 · 引文核对', () => {
  it('有候选资料但没有引用，不计为有依据', () => {
    expect(citationSummary('这是推测', [one]).label).toContain('缺少可核验引用')
  })
  it('重复引用同一原文只计一个来源', () => {
    expect(
      citationSummary('例[claim:A][claim:A][claim:C]', [one, { ...one, claimId: 'C' }]).sources,
    ).toBe(1)
  })
  it('虚构编号与改动的原句标记待核实', () => {
    expect(citationSummary('[claim:X][claim:B]', [{ ...two, quote: '不可以略读' }])).toMatchObject({
      sources: 0,
      unknown: 2,
    })
  })
  it('只有实际生成的回答才标注 AI 综合', () => {
    for (const origin of ['empty', 'notes', 'fallback', 'evidence', 'interrupted'] as const) {
      expect(citationSummary('', [], 0, origin).label).not.toContain('AI 综合')
    }
    expect(citationSummary('[claim:A]', [one], 0, 'model').label).toContain('AI 综合')
  })
  it('两篇不同意见即使都有出处也不判为共识', () => {
    const result = citationSummary('[claim:A][claim:B]', [one, two], 1)
    expect(result.sources).toBe(2)
    expect(result.label).toContain('不同说法')
  })
  it('长段末尾的引文可核验，空白不能当依据', () => {
    expect(exactExcerpt({ ...one, passageText: '示例'.repeat(50000) + one.quote })).toBe(true)
    expect(exactExcerpt({ ...two, quote: '  ' })).toBe(false)
  })
})

describe('摘录位置', () => {
  const anchor = {
    block: 1,
    passage: 'p2',
    offset: 3,
    noteId: 'n',
    sourceId: 's',
    quote: '原文',
    before: '重看：',
    after: '。',
  }
  const blocks = [
    { passage: 'p1', text: '重复原文' },
    { passage: 'p2', text: '重看：原文。原文' },
  ]
  it('相同文字定位到指定段落、位置', () => {
    expect(locate(blocks, '原文', anchor)).toEqual({ block: 1, offset: 3 })
  })
  it('换段并移动位置，借上下文寻找原句', () => {
    expect(locate([{ passage: 'new', text: '原文。再' + blocks[1]!.text }], '原文', anchor)).toEqual({
      block: 0,
      offset: 7,
    })
  })
  it('没有定位信息且有歧义时不随意高亮', () => {
    expect(locate(blocks, '原文')).toBeUndefined()
    expect(locate(blocks, '重看')).toEqual({ block: 1, offset: 0 })
  })
})

describe('原句对照', () => {
  it('解释原因的否定词不代表观点相反', () => {
    expect(possibleContrast('位置编码用于向模型提供序列中元素顺序的信息，因为注意力本身没有顺序概念。',
      '位置编码：向模型提供序列中元素顺序的信息。')).toBe(false)
    expect(possibleContrast('这项试验非常有效', '这项试验常有效')).toBe(false)
    expect(possibleContrast('这项研究没有发现副作用', '这项研究发现疗效明显')).toBe(false)
  })
  it('只对照同一主张明确相反的语句', () => {
    expect(possibleContrast('自注意力需要位置编码。', '自注意力不需要位置编码。')).toBe(true)
    expect(possibleContrast('文中没有提供数据。', '文中有提供数据。')).toBe(true)
    expect(possibleContrast('对此有争议。工具并非最终目的。', '工具是最终目的。')).toBe(true)
  })
})
