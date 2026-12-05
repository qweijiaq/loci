import fs from 'node:fs/promises'
import path from 'node:path'

import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

export async function parseNotebook(filePath: string): Promise<ParsedDoc> {
  const raw = await fs.readFile(filePath, 'utf8')
  let json: { cells?: Array<Record<string, unknown>> }
  try {
    json = JSON.parse(raw) as { cells?: Array<Record<string, unknown>> }
  } catch {
    throw new UnsupportedInputError('不是合法的 ipynb 文件')
  }

  const blocks: ParsedDoc['blocks'] = []
  for (const cell of json.cells ?? []) {
    const type = String(cell.cell_type ?? '')
    const source = joinSource(cell.source)
    if (type === 'markdown') {
      if (source.trim()) blocks.push({ text: source, modality: 'text' })
      continue
    }
    if (type === 'code') {
      const language = String((cell.metadata as { language?: string } | undefined)?.language ?? 'python')
      const outputs = collectOutputs(cell.outputs)
      const text = [source ? `\`\`\`${language}\n${source}\n\`\`\`` : '', outputs]
        .filter(Boolean)
        .join('\n\n')
      if (text.trim()) blocks.push({ text, modality: 'code' })
    }
  }

  if (blocks.length === 0) throw new UnsupportedInputError('Notebook 里没有可提取的内容')

  return {
    kind: 'text',
    title: path.basename(filePath, path.extname(filePath)),
    trust: 0.8,
    blocks,
    meta: { filePath, cells: blocks.length },
    quality: 1,
  }
}

function joinSource(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((item) => String(item)).join('')
  return ''
}

function collectOutputs(value: unknown): string {
  if (!Array.isArray(value)) return ''
  const out: string[] = []
  for (const item of value) {
    const record = item as Record<string, unknown>
    const text = record.text
    if (Array.isArray(text)) out.push(text.map((part) => String(part)).join(''))
    else if (typeof text === 'string') out.push(text)
    const data = record.data as Record<string, unknown> | undefined
    if (data?.['text/plain']) out.push(joinSource(data['text/plain']))
  }
  return out.join('\n').slice(0, 4000)
}
