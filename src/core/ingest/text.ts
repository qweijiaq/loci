import fs from 'node:fs/promises'
import path from 'node:path'

import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

const TEXT_EXT = new Set(['.txt', '.text', '.log'])
const MD_EXT = new Set(['.md', '.markdown', '.mdx', '.rst', '.org'])

export async function parseTextFile(filePath: string): Promise<ParsedDoc> {
  const ext = path.extname(filePath).toLowerCase()
  const stat = await fs.stat(filePath)
  if (stat.size > 20 * 1024 * 1024) {
    throw new UnsupportedInputError('文件超过 20MB，请先拆分')
  }
  const buffer = await fs.readFile(filePath)
  const text = decodeBuffer(buffer)

  if (!text.trim()) {
    throw new UnsupportedInputError('文件内容为空或编码无法识别')
  }

  const isMarkdown = MD_EXT.has(ext)
  const kind = isMarkdown ? 'markdown' : 'text'
  const base = path.basename(filePath, ext)
  const heading = isMarkdown
    ? /^#{1,3}\s+(.+)$/m.exec(text)?.[1]?.trim()
    : undefined
  const firstLine = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)
    ?.slice(0, 60)
  const title =
    heading || (!/^[a-f0-9]{20,}$/i.test(base) ? base : firstLine || base)
  return {
    kind,
    title,
    trust: 0.75,
    blocks: [{ text, modality: isMarkdown ? 'text' : 'text' }],
    meta: { filePath, ext, bytes: stat.size },
    quality: 1,
  }
}

export function parseInlineText(text: string, title?: string): ParsedDoc {
  return {
    kind: 'text',
    title: title?.trim() || firstLine(text) || '粘贴的文本',
    trust: 0.7,
    blocks: [{ text, modality: 'text' }],
    meta: { inline: true },
    quality: 1,
  }
}

function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0)
      ?.slice(0, 60) ?? ''
  )
}

function decodeBuffer(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8')
  }
  return buffer.toString('utf8')
}

export function supportedTextExt(ext: string): boolean {
  return TEXT_EXT.has(ext) || MD_EXT.has(ext)
}
