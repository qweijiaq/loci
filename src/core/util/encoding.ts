/**
 * 尽力解码文本字节：UTF-8（含 BOM）优先，出现较多替换符时退回 GBK / Big5。
 * Node/Electron 带 full-icu，TextDecoder 支持 gbk/big5。
 */
const FALLBACKS = ['gbk', 'big5', 'windows-1252']

function replacementRatio(text: string): number {
  if (text.length === 0) return 0
  let bad = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 0xfffd) bad++
  }
  return bad / text.length
}

export function decodeSmart(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8')
  }
  const utf8 = buffer.toString('utf8')
  if (replacementRatio(utf8) < 0.06) return utf8
  for (const label of FALLBACKS) {
    try {
      const decoded = new TextDecoder(label).decode(buffer)
      if (replacementRatio(decoded) < replacementRatio(utf8)) return decoded
    } catch {
      /* 该编码不可用，试下一个 */
    }
  }
  return utf8
}
