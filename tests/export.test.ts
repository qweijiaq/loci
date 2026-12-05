import { describe, expect, it } from 'vitest'

import { buildDocx, buildExportHtml } from '../src/main/export.js'

describe('document export', () => {
  it('builds readable HTML', async () => {
    const html = await buildExportHtml('测试文章', '# 标题\n\n正文 **加粗**。')
    expect(html).toContain('<h1>标题</h1>')
    expect(html).toContain('<strong>加粗</strong>')
  })

  it('builds a docx buffer', async () => {
    const buffer = await buildDocx('测试文章', '# 标题\n\n## 小节\n\n- 要点一\n- 要点二\n\n正文。')
    expect(buffer.byteLength).toBeGreaterThan(500)
    expect(buffer.subarray(0, 2).toString()).toBe('PK')
  })
})
