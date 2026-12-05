import fs from 'node:fs/promises'
import path from 'node:path'

import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'
import { decodeEntities, htmlToMarkdown } from './markdown.js'

export async function parseDocx(filePath: string): Promise<ParsedDoc> {
  const loaded = (await import('mammoth')) as unknown as {
    convertToHtml?: (input: { path: string }) => Promise<{ value: string }>
    default?: { convertToHtml: (input: { path: string }) => Promise<{ value: string }> }
  }
  const mammoth = loaded.convertToHtml ? loaded : loaded.default
  if (!mammoth?.convertToHtml) throw new UnsupportedInputError('Word 解析器加载失败')

  const result = await mammoth.convertToHtml({ path: filePath })
  const text = htmlToMarkdown(result.value)
  if (!text.trim()) throw new UnsupportedInputError('Word 文档里没有可提取的文字')

  return {
    kind: 'docx',
    title: path.basename(filePath, path.extname(filePath)),
    trust: 0.8,
    blocks: [{ text, modality: 'text' }],
    meta: { filePath },
    quality: 1,
  }
}

export async function parsePptx(filePath: string): Promise<ParsedDoc> {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(await fs.readFile(filePath))

  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b))

  if (slideNames.length === 0) throw new UnsupportedInputError('PPT 里没有找到幻灯片')

  const blocks: ParsedDoc['blocks'] = []
  for (const [index, name] of slideNames.entries()) {
    const xml = await zip.file(name)?.async('string')
    if (!xml) continue
    const texts = extractPptText(xml)
    const notesName = `ppt/notesSlides/notesSlide${slideNumber(name)}.xml`
    const notesXml = await zip.file(notesName)?.async('string')
    const notes = notesXml ? extractPptText(notesXml) : []

    const body = [texts.join('\n'), notes.length > 0 ? `备注：${notes.join('\n')}` : '']
      .filter(Boolean)
      .join('\n\n')
    if (!body.trim()) continue

    blocks.push({
      text: `# 第 ${index + 1} 页\n\n${body}`,
      modality: 'text',
      page: index + 1,
    })
  }

  if (blocks.length === 0) throw new UnsupportedInputError('PPT 里没有可提取的文字')

  return {
    kind: 'pptx',
    title: path.basename(filePath, path.extname(filePath)),
    trust: 0.75,
    blocks,
    meta: { filePath, slides: slideNames.length },
    quality: 1,
  }
}

function slideNumber(name: string): number {
  return Number(/slide(\d+)\.xml$/.exec(name)?.[1] ?? 0)
}

function extractPptText(xml: string): string[] {
  const out: string[] = []
  for (const match of xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)) {
    const value = decodeEntities(match[1] ?? '').trim()
    if (value) out.push(value)
  }
  return out
}

export async function parseSpreadsheet(filePath: string): Promise<ParsedDoc> {
  const ext = path.extname(filePath).toLowerCase()
  const loaded = (await import('exceljs')) as unknown as {
    default?: { Workbook?: new () => ExcelWorkbook }
    Workbook?: new () => ExcelWorkbook
  }
  const Workbook = loaded.Workbook ?? loaded.default?.Workbook
  if (!Workbook) throw new UnsupportedInputError('表格解析器加载失败')

  const workbook = new Workbook()
  if (ext === '.csv' || ext === '.tsv' || ext === '.txt') {
    await workbook.csv.readFile(filePath)
  } else {
    await workbook.xlsx.readFile(filePath)
  }

  const blocks: ParsedDoc['blocks'] = []
  workbook.eachSheet((sheet) => {
    const lines: string[] = []
    let count = 0
    sheet.eachRow((row) => {
      if (count >= 3000) return
      const values = (row.values as unknown[]).slice(1).map(cellToString)
      if (values.some((value) => value.trim().length > 0)) {
        lines.push(values.join(' | '))
        count++
      }
    })
    if (lines.length === 0) return
    blocks.push({
      text: `# ${sheet.name}\n\n${lines.join('\n')}`,
      modality: 'table',
      sectionPath: [sheet.name],
    })
  })

  if (blocks.length === 0) throw new UnsupportedInputError('表格里没有数据')

  return {
    kind: ext === '.csv' || ext === '.tsv' ? 'xlsx' : 'xlsx',
    title: path.basename(filePath, ext),
    trust: 0.75,
    blocks,
    meta: { filePath, sheets: blocks.length },
    quality: 1,
  }
}

interface ExcelSheet {
  name: string
  eachRow: (callback: (row: { values: unknown[] }) => void) => void
}

interface ExcelWorkbook {
  csv: { readFile: (path: string) => Promise<unknown> }
  xlsx: { readFile: (path: string) => Promise<unknown> }
  eachSheet: (callback: (sheet: ExcelSheet) => void) => void
}

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.text === 'string') return record.text
    if (Array.isArray(record.richText)) {
      return record.richText
        .map((part) => (typeof (part as { text?: string }).text === 'string' ? (part as { text: string }).text : ''))
        .join('')
    }
    if ('result' in record) return cellToString(record.result)
    if ('formula' in record) return `=${String(record.formula)}`
    try {
      return JSON.stringify(value)
    } catch {
      return ''
    }
  }
  return String(value)
}

export async function parseLegacyDoc(filePath: string): Promise<ParsedDoc> {
  const loaded = (await import('word-extractor')) as unknown as {
    default?: new () => { extract: (path: string) => Promise<{ getBody: () => string }> }
  }
  const WordExtractor = loaded.default
  if (!WordExtractor) throw new UnsupportedInputError('旧版 Word 解析器加载失败')
  try {
    const extractor = new WordExtractor()
    const document = await extractor.extract(filePath)
    const text = document.getBody()
    if (!text.trim()) throw new UnsupportedInputError('旧版 Word 里没有可提取的文字')
    return {
      kind: 'docx',
      title: path.basename(filePath, path.extname(filePath)),
      trust: 0.7,
      blocks: [{ text, modality: 'text' }],
      meta: { filePath, legacy: true },
      quality: 0.8,
    }
  } catch (error) {
    if (error instanceof UnsupportedInputError) throw error
    throw new UnsupportedInputError('旧版 .doc 解析失败，建议另存为 .docx 后重试')
  }
}
