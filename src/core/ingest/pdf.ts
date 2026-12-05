import fs from 'node:fs/promises'
import path from 'node:path'

import type { Block, ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

/**
 * PDF 解析：unpdf（pdf.js 的无依赖封装）。
 * 逐页产出 block，保留页码；空页占比过高说明是扫描件，标 low_quality。
 */
export async function parsePdf(filePath: string): Promise<ParsedDoc> {
  const stat = await fs.stat(filePath)
  if (stat.size > 80 * 1024 * 1024) throw new UnsupportedInputError('PDF 超过 80MB')

  const data = new Uint8Array(await fs.readFile(filePath))
  const { getDocumentProxy, extractText } = await import('unpdf')
  const pdf = await getDocumentProxy(data)
  const result = await extractText(pdf, { mergePages: false })
  const pages = Array.isArray(result.text) ? result.text : [result.text]

  const blocks: Block[] = []
  let emptyPages = 0
  pages.forEach((raw, index) => {
    const text = normalizePage(raw ?? '')
    if (text.trim().length < 20) emptyPages++
    if (!text.trim()) return
    blocks.push({ text, modality: 'text', page: index + 1 })
  })

  if (blocks.length === 0) {
    throw new UnsupportedInputError('PDF 没有可提取的文字层，可能是扫描件（P1 暂未接入 OCR）')
  }

  const emptyRatio = pages.length > 0 ? emptyPages / pages.length : 0
  const quality = emptyRatio > 0.6 ? 0.3 : emptyRatio > 0.3 ? 0.6 : 1

  return {
    kind: 'pdf',
    title: path.basename(filePath, path.extname(filePath)),
    trust: 0.8,
    blocks,
    meta: { filePath, pages: pages.length, emptyRatio },
    quality,
  }
}

function normalizePage(text: string): string {
  const cleaned = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  // PDF 按版面硬换行，会把一个词切成两半。
  // 这里把"没有以句末标点结束"的换行接回去。
  return unwrapLines(cleaned)
}

function unwrapLines(text: string): string {
  const lines = text.split('\n')
  let out = ''
  for (const line of lines) {
    if (!line.trim()) {
      out += '\n\n'
      continue
    }
    if (!out || out.endsWith('\n\n')) {
      out += line
      continue
    }
    const prev = out[out.length - 1] ?? ''
    const next = line[0] ?? ''
    const cjk = /[\u3400-\u4dbf\u4e00-\u9fff]/.test(prev) || /[\u3400-\u4dbf\u4e00-\u9fff]/.test(next)

    if (prev === '-') {
      out = out.slice(0, -1) + line
    } else if (/[.!?。！？;；:：]/.test(prev)) {
      out += `\n${line}`
    } else if (cjk) {
      out += line
    } else if (/^[A-Za-z]$/.test(out.split(/\s+/).pop() ?? '') && /^[a-z]/.test(next)) {
      // 单字母残行 + 小写开头 = 一个词被版面切断
      out += line
    } else {
      out += ` ${line}`
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').trim()
}
