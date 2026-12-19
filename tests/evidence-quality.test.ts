import { describe, it, expect } from 'vitest'
import { citationSummary, exactExcerpt } from '../src/shared/evidence.js'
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
