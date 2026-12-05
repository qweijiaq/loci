import fs from 'node:fs/promises'
import path from 'node:path'

import { htmlToMarkdown } from './markdown.js'
import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

export async function parseEmail(filePath: string): Promise<ParsedDoc> {
  const loaded = (await import('mailparser')) as unknown as {
    simpleParser?: (input: Buffer) => Promise<ParsedEmail>
    default?: { simpleParser: (input: Buffer) => Promise<ParsedEmail> }
  }
  const parser = loaded.simpleParser ? loaded : loaded.default
  if (!parser?.simpleParser) throw new UnsupportedInputError('邮件解析器加载失败')

  const parsed = await parser.simpleParser(await fs.readFile(filePath))

  const body = parsed.text?.trim()
    ? parsed.text
    : parsed.html
      ? htmlToMarkdown(String(parsed.html))
      : ''
  if (!body.trim()) throw new UnsupportedInputError('邮件里没有正文')

  const header = [
    parsed.subject ? `# ${parsed.subject}` : '',
    parsed.from?.text ? `发件人：${parsed.from.text}` : '',
    parsed.date ? `时间：${parsed.date.toISOString()}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  const attachments = (parsed.attachments ?? [])
    .map((item) => item.filename)
    .filter(Boolean)
  const attachmentNote = attachments.length > 0 ? `\n\n附件：${attachments.join('、')}` : ''

  return {
    kind: 'email',
    title: parsed.subject || path.basename(filePath, path.extname(filePath)),
    author: parsed.from?.text,
    publishedAt: parsed.date?.getTime(),
    trust: 0.7,
    blocks: [{ text: `${header}\n\n${body}${attachmentNote}`, modality: 'text' }],
    meta: { filePath, attachments },
    quality: 1,
  }
}

interface ParsedEmail {
  subject?: string
  from?: { text?: string }
  date?: Date
  text?: string
  html?: unknown
  attachments?: Array<{ filename?: string }>
}
