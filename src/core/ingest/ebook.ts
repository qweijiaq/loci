import fs from 'node:fs/promises'
import path from 'node:path'

import { load } from 'cheerio'

import { extractTitle, htmlToMarkdown } from './markdown.js'
import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

export async function parseEpub(filePath: string): Promise<ParsedDoc> {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(await fs.readFile(filePath))

  const container = await zip.file('META-INF/container.xml')?.async('string')
  if (!container) throw new UnsupportedInputError('EPUB 结构异常：缺少 container.xml')

  const $container = load(container, { xmlMode: true })
  const opfPath = $container('rootfile').attr('full-path')
  if (!opfPath) throw new UnsupportedInputError('EPUB 结构异常：找不到 OPF')

  const opf = await zip.file(opfPath)?.async('string')
  if (!opf) throw new UnsupportedInputError('EPUB 结构异常：OPF 读取失败')

  const $opf = load(opf, { xmlMode: true })
  const baseDir = path.posix.dirname(opfPath)

  const manifest = new Map<string, string>()
  $opf('manifest > item').each((_index, element) => {
    const id = $opf(element).attr('id')
    const href = $opf(element).attr('href')
    if (id && href) manifest.set(id, href)
  })

  const order: string[] = []
  $opf('spine > itemref').each((_index, element) => {
    const idref = $opf(element).attr('idref')
    const href = idref ? manifest.get(idref) : undefined
    if (href) order.push(href)
  })

  if (order.length === 0) throw new UnsupportedInputError('EPUB 没有可读章节')

  const blocks: ParsedDoc['blocks'] = []
  for (const href of order) {
    const full = path.posix.normalize(path.posix.join(baseDir, href))
    const html = await zip.file(full)?.async('string')
    if (!html) continue
    const chapterTitle = extractTitle(html)
    const text = htmlToMarkdown(html)
    if (text.trim().length < 20) continue
    blocks.push({
      text: chapterTitle && !text.trimStart().startsWith('#') ? `# ${chapterTitle}\n\n${text}` : text,
      modality: 'text',
      sectionPath: chapterTitle ? [chapterTitle] : undefined,
    })
  }

  if (blocks.length === 0) throw new UnsupportedInputError('EPUB 里没有可提取的文字')

  return {
    kind: 'epub',
    title: path.basename(filePath, path.extname(filePath)),
    trust: 0.8,
    blocks,
    meta: { filePath, chapters: blocks.length },
    quality: 1,
  }
}

export async function parseMobi(filePath: string): Promise<ParsedDoc> {
  // MOBI / AZW3 大多带 DRM，且解析器生态很差。明确拒绝，不静默失败。
  throw new UnsupportedInputError(
    'MOBI / AZW3 暂不支持（多数文件带 DRM）。建议用 Calibre 转成 EPUB 后再导入。',
  )
}
