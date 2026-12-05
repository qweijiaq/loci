import { describe, expect, it } from 'vitest'

import {
  insertAfterSection,
  replaceSectionHeading,
} from '../src/core/writing/markdown.js'

describe('insertAfterSection', () => {
  it('inserts before the next section heading', () => {
    const markdown = '# 标题\n\n## 第一节\n\n正文一。\n\n## 第二节\n\n正文二。'
    const next = insertAfterSection(markdown, '第一节', '过渡句。')
    expect(next).toContain('正文一。\n\n过渡句。\n\n## 第二节')
  })

  it('appends when the section is the last one', () => {
    const markdown = '# 标题\n\n## 第一节\n\n正文。'
    const next = insertAfterSection(markdown, '第一节', '收尾过渡。')
    expect(next.trimEnd().endsWith('收尾过渡。')).toBe(true)
  })

  it('appends when the section is missing', () => {
    const markdown = '# 标题\n\n正文。'
    const next = insertAfterSection(markdown, '不存在', '补充。')
    expect(next).toContain('正文。\n\n补充。')
  })
})

describe('replaceSectionHeading', () => {
  it('replaces the matching section heading only', () => {
    const markdown = '# 标题\n\n## 第一节\n\n正文一。\n\n## 第二节\n\n正文二。'
    const next = replaceSectionHeading(markdown, '第一节', '更具体的第一节')
    expect(next).toContain('## 更具体的第一节\n\n正文一。')
    expect(next).toContain('## 第二节')
  })

  it('leaves the markdown unchanged when the section is missing', () => {
    const markdown = '# 标题\n\n## 第一节\n\n正文。'
    expect(replaceSectionHeading(markdown, '不存在', '新标题')).toBe(markdown)
  })
})
