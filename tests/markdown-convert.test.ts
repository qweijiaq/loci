import { describe, expect, it } from 'vitest'

import { htmlToMarkdown } from '../src/core/ingest/markdown.js'

describe('htmlToMarkdown', () => {
  it('keeps heading levels', () => {
    const md = htmlToMarkdown('<h1>大标题</h1><h3>小节</h3><p>正文一段。</p>')
    expect(md).toContain('# 大标题')
    expect(md).toContain('### 小节')
  })

  it('keeps bold, italic and inline code', () => {
    const md = htmlToMarkdown('<p>这是<b>重点</b>，这是<i>强调</i>，这是<code>x = 1</code>。</p>')
    expect(md).toContain('**重点**')
    expect(md).toContain('*强调*')
    expect(md).toContain('`x = 1`')
  })

  it('keeps links as markdown with href', () => {
    const md = htmlToMarkdown('<p>详见<a href="https://a.com/x">这篇文档</a>。</p>')
    expect(md).toContain('[这篇文档](https://a.com/x)')
  })

  it('keeps fenced code blocks intact (both fences)', () => {
    const md = htmlToMarkdown(
      '<pre><code>func main() {\n\tfmt.Println("hi")\n}</code></pre>',
    )
    expect((md.match(/```/g) ?? []).length).toBe(2)
    expect(md).toContain('```')
    expect(md).toContain('func main()')
    expect(md.indexOf('```')).toBeLessThan(md.indexOf('func main()'))
  })

  it('keeps nested unordered and ordered lists', () => {
    const md = htmlToMarkdown(
      '<ul><li>外层<ul><li>内层</li></ul></li></ul><ol><li>第一</li><li>第二</li></ol>',
    )
    expect(md).toMatch(/- 外层/)
    expect(md).toMatch(/\s+- 内层/) // 缩进的嵌套项
    expect(md).toMatch(/1\. 第一/)
    expect(md).toMatch(/2\. 第二/)
  })

  it('keeps blockquote marker on every line', () => {
    const md = htmlToMarkdown('<blockquote><p>第一行</p><p>第二行</p></blockquote>')
    for (const line of md.split('\n').filter((l) => l.trim())) {
      expect(line).toMatch(/^>(\s|$)/)
    }
  })

  it('converts tables to GFM with header separator', () => {
    const md = htmlToMarkdown(
      '<table><tr><th>方案</th><th>代价</th></tr><tr><td>hash</td><td>扩容难</td></tr></table>',
    )
    expect(md).toContain('| 方案 | 代价 |')
    expect(md).toContain('| --- | --- |')
    expect(md).toContain('| hash | 扩容难 |')
  })

  it('keeps images with alt and src', () => {
    const md = htmlToMarkdown('<p><img src="/a.png" alt="架构图"></p>')
    expect(md).toContain('![架构图](/a.png)')
  })

  it('decodes entities without destroying markdown', () => {
    const md = htmlToMarkdown('<p>A &amp; B &lt; C，<b>粗体</b>仍在</p>')
    expect(md).toContain('A & B < C')
    expect(md).toContain('**粗体**')
  })

  it('prefers data-src/data-original over placeholder src (wechat images)', () => {
    const md = htmlToMarkdown(
      '<p><img src="data:image/svg+xml;base64,PLACEHOLDER" data-src="https://mmbiz.qpic.cn/real.jpg" alt="图"></p>',
    )
    expect(md).toContain('https://mmbiz.qpic.cn/real.jpg')
    expect(md).not.toContain('PLACEHOLDER')
  })

  it('strips scripts, styles and nav junk', () => {
    const md = htmlToMarkdown(
      '<script>alert(1)</script><style>p{}</style><nav>首页 登录</nav><p>正文</p>',
    )
    expect(md).not.toContain('alert')
    expect(md).not.toContain('p{}')
    expect(md).not.toContain('首页')
    expect(md).toContain('正文')
  })
})
