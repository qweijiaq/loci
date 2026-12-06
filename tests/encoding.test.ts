import { describe, expect, it } from 'vitest'

import { decodeSmart } from '../src/core/util/encoding.js'

describe('decodeSmart', () => {
  it('decodes UTF-8 with BOM', () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('你好世界', 'utf8')])
    expect(decodeSmart(buf)).toBe('你好世界')
  })

  it('plain UTF-8 passes through', () => {
    expect(decodeSmart(Buffer.from('一段正常的中文文本', 'utf8'))).toBe('一段正常的中文文本')
  })

  it('falls back to GBK for GBK-encoded Chinese', () => {
    const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]) // 「你好」的 GBK 编码
    const text = decodeSmart(gbk)
    expect(text).toContain('你好')
  })
})
