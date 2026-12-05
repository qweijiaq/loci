import fs from 'node:fs/promises'
import path from 'node:path'

import { htmlToMarkdown } from './markdown.js'
import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

export async function parseHtmlFile(filePath: string): Promise<ParsedDoc> {
  const html = await fs.readFile(filePath, 'utf8')
  let content = html
  let title = ''

  try {
    const { JSDOM } = await import('jsdom')
    const { Readability } = await import('@mozilla/readability')
    const dom = new JSDOM(html, { url: 'file://' + filePath })
    const article = new Readability(dom.window.document).parse()
    if (article?.content) {
      content = article.content
      title = article.title ?? ''
    }
  } catch {
    /* 退回原始 HTML */
  }

  const text = htmlToMarkdown(content)
  if (text.trim().length < 20) throw new UnsupportedInputError('HTML 里没有可提取的正文')

  return {
    kind: 'web',
    title: title || path.basename(filePath, path.extname(filePath)),
    trust: 0.7,
    blocks: [{ text, modality: 'text' }],
    meta: { filePath },
    quality: 1,
  }
}

export async function parseRtf(filePath: string): Promise<ParsedDoc> {
  const raw = await fs.readFile(filePath, 'utf8')
  const text = rtfToText(raw)
  if (text.trim().length < 10) throw new UnsupportedInputError('RTF 里没有可提取的文字')
  return {
    kind: 'text',
    title: path.basename(filePath, path.extname(filePath)),
    trust: 0.65,
    blocks: [{ text, modality: 'text' }],
    meta: { filePath },
    quality: 0.8,
  }
}

export async function parseTex(filePath: string): Promise<ParsedDoc> {
  const raw = await fs.readFile(filePath, 'utf8')
  const text = texToMarkdown(raw)
  if (text.trim().length < 20) throw new UnsupportedInputError('TeX 里没有可提取的文字')
  return {
    kind: 'text',
    title: path.basename(filePath, path.extname(filePath)),
    trust: 0.7,
    blocks: [{ text, modality: 'text' }],
    meta: { filePath },
    quality: 0.9,
  }
}

function rtfToText(rtf: string): string {
  return rtf
    .replace(/\\'([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u(-?\d+)\??/g, (_match, code: string) => {
      const value = Number(code)
      return String.fromCodePoint(value < 0 ? value + 65536 : value)
    })
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\tab/g, '\t')
    .replace(/\{\\\*[\s\S]*?\}/g, '')
    .replace(/\\[a-z]+-?\d*\s?/gi, '')
    .replace(/[{}]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function texToMarkdown(tex: string): string {
  return tex
    .replace(/(^|[^\\])%.*$/gm, '$1')
    .replace(/\\title\{([^}]*)\}/g, '\n# $1\n')
    .replace(/\\section\*?\{([^}]*)\}/g, '\n\n## $1\n')
    .replace(/\\subsection\*?\{([^}]*)\}/g, '\n\n### $1\n')
    .replace(/\\subsubsection\*?\{([^}]*)\}/g, '\n\n#### $1\n')
    .replace(/\\(begin|end)\{[^}]*\}/g, '')
    .replace(/\\(textbf|textit|emph|texttt)\{([^}]*)\}/g, '$2')
    .replace(/\\(cite|ref|label|footnote)\{[^}]*\}/g, '')
    .replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?(\{[^}]*\})?/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function parseMhtml(filePath: string): Promise<ParsedDoc> {
  const loaded = (await import('mailparser')) as unknown as {
    simpleParser?: (input: Buffer) => Promise<{ html?: unknown; text?: string }>
    default?: { simpleParser: (input: Buffer) => Promise<{ html?: unknown; text?: string }> }
  }
  const parser = loaded.simpleParser ? loaded : loaded.default
  if (!parser?.simpleParser) throw new UnsupportedInputError('MHTML 解析器加载失败')
  const parsed = await parser.simpleParser(await fs.readFile(filePath))
  const html = parsed.html ? String(parsed.html) : ''
  const text = html ? htmlToMarkdown(html) : (parsed.text ?? '')
  if (text.trim().length < 20) throw new UnsupportedInputError('MHTML 里没有可提取的正文')
  return {
    kind: 'web',
    title: path.basename(filePath, path.extname(filePath)),
    trust: 0.65,
    blocks: [{ text, modality: 'text' }],
    meta: { filePath },
    quality: 0.9,
  }
}
