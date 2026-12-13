import { describe, expect, it } from 'vitest'

import { buildReportShareHtml } from '../src/core/report/share-html.js'
import { normalizeQiniu, publicBase, qiniuReady, safeKey } from '../src/core/report/share-config.js'
import type { ReportDoc } from '../src/shared/models.js'

const sample: ReportDoc = {
  title: '注意力机制为什么能替代循环',
  dek: '这是一份导读：用一句话说清作者在解决什么、答案是什么。',
  sections: [
    { title: '背景与问题', paragraphs: ['第一段。', '第二段。'] },
    { title: '关键机制', paragraphs: ['并行处理整个序列。'] },
  ],
  closing: ['最后一段判断。'],
  uncertain: ['第 3 页数字前后不一致'],
  coverage: { missingEntities: [], missingViewpoints: [] },
}

describe('精读报告分享页', () => {
  it('输出自包含 HTML，包含标题、各节、收束与来源', () => {
    const html = buildReportShareHtml(sample, {
      sourceTitle: 'Attention Is All You Need',
      sourceUri: 'https://arxiv.org/abs/1706.03762',
      author: 'Vaswani 等',
      generatedAt: Date.UTC(2026, 11, 10),
    })
    expect(html).toContain('<!doctype html>')
    expect(html).toContain('注意力机制为什么能替代循环')
    expect(html).toContain('第一段。')
    expect(html).toContain('并行处理整个序列。')
    expect(html).toContain('最后一段判断。')
    expect(html).toContain('待核实')
    expect(html).toContain('第 3 页数字前后不一致')
    expect(html).toContain('查看原文')
    expect(html).toContain('https://arxiv.org/abs/1706.03762')
    // 单文件：不引用任何外部 css / 字体资源
    expect(html).not.toMatch(/<link[^>]+stylesheet/)
    expect(html).not.toMatch(/@import/)
  })

  it('对报告内容和来源做 HTML 转义，防注入', () => {
    const html = buildReportShareHtml(
      {
        ...sample,
        title: '<script>alert(1)</script>',
        dek: '引号 " 与 & 和 <b>标签</b>',
        sections: [{ title: '节 <img src=x onerror=alert(2)>', paragraphs: ['正文 & 结尾'] }],
      },
      { sourceUri: 'https://example.com/?a=1&b="2"' },
    )
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&amp;')
    expect(html).not.toContain('<img src=x')
    const href = /href="([^"]+)"/.exec(html)?.[1] ?? ''
    expect(href).not.toContain('"')
  })

  it('无 publicUrl 时不写 og:url，有则写入', () => {
    const without = buildReportShareHtml(sample)
    expect(without).not.toContain('og:url')
    const withUrl = buildReportShareHtml(sample, { publicUrl: 'https://qiniu.example.com/loci/report-x/index.html' })
    expect(withUrl).toContain('property="og:url"')
    expect(withUrl).toContain('https://qiniu.example.com/loci/report-x/index.html')
  })
})

describe('七牛配置规整', () => {
  it('缺字段时 qiniuReady 为 false', () => {
    expect(qiniuReady(normalizeQiniu({ accessKey: 'a', secretKey: 'b', bucket: '' }))).toBe(false)
    expect(
      qiniuReady(normalizeQiniu({ accessKey: 'a', secretKey: 'b', bucket: 'x', domain: 'd.com' })),
    ).toBe(true)
  })

  it('prefix 清洗：去斜杠、滤非法字符、空则回落 loci', () => {
    expect(normalizeQiniu({}).prefix).toBe('loci')
    expect(normalizeQiniu({ prefix: '/my 分享/' }).prefix).toBe('my')
    expect(normalizeQiniu({ prefix: '  ' }).prefix).toBe('loci')
  })

  it('domain 补协议并去尾斜杠', () => {
    expect(publicBase('qiniu.weijia.asia/')).toBe('https://qiniu.weijia.asia')
    expect(publicBase('http://cdn.example.com')).toBe('http://cdn.example.com')
  })

  it('safeKey 拼前缀并清洗非法字符', () => {
    expect(safeKey('loci', 'report-abc/index.html')).toBe('loci/report-abc/index.html')
    expect(safeKey('loci', 'a b:c')).toBe('loci/a_b_c')
  })
})
