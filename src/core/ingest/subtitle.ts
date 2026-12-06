import fs from 'node:fs/promises'
import path from 'node:path'

import { decodeSmart } from '../util/encoding.js'
import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

interface Cue {
  start: number
  end: number
  text: string
}

/** 把字幕按时间聚合成块，避免每句话都成为一个 passage。 */
export async function parseSubtitle(filePath: string): Promise<ParsedDoc> {
  const raw = decodeSmart(await fs.readFile(filePath))
  const ext = path.extname(filePath).toLowerCase()
  const cues = ext === '.ass' || ext === '.ssa' ? parseAss(raw) : parseSrtOrVtt(raw)
  if (cues.length === 0) throw new UnsupportedInputError('字幕文件里没有解析到文本')

  const blocks: ParsedDoc['blocks'] = []
  let buffer: Cue[] = []
  let size = 0

  const flush = () => {
    if (buffer.length === 0) return
    const text = buffer
      .map((cue) => cue.text)
      .filter(Boolean)
      .join('\n')
    if (text.trim()) {
      blocks.push({
        text,
        modality: 'subtitle',
        startMs: Math.round(buffer[0]!.start * 1000),
        endMs: Math.round(buffer[buffer.length - 1]!.end * 1000),
      })
    }
    buffer = []
    size = 0
  }

  for (const cue of cues) {
    buffer.push(cue)
    size += cue.text.length
    if (size >= 1200) flush()
  }
  flush()

  if (blocks.length === 0) throw new UnsupportedInputError('字幕文件里没有可提取的文字')

  return {
    kind: 'text',
    title: path.basename(filePath, ext),
    trust: 0.85,
    blocks,
    meta: { filePath, cues: cues.length, hasTimestamps: true },
    quality: 1,
  }
}

function parseSrtOrVtt(raw: string): Cue[] {
  const text = raw.replace(/\r\n/g, '\n').replace(/^WEBVTT.*$/m, '')
  const cues: Cue[] = []
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split('\n').map((line) => line.trim())
    const timeIndex = lines.findIndex((line) => line.includes('-->'))
    if (timeIndex < 0) continue
    const [from, to] = lines[timeIndex]!.split('-->').map((part) => part.trim().split(' ')[0] ?? '')
    const start = parseTime(from ?? '')
    const end = parseTime(to ?? '')
    if (start === null || end === null) continue
    const body = lines
      .slice(timeIndex + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim()
    if (body) cues.push({ start, end, text: body })
  }
  return cues
}

function parseAss(raw: string): Cue[] {
  const cues: Cue[] = []
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    if (!line.startsWith('Dialogue:')) continue
    const parts = line.slice('Dialogue:'.length).split(',')
    if (parts.length < 10) continue
    const start = parseTime(parts[1]?.trim() ?? '')
    const end = parseTime(parts[2]?.trim() ?? '')
    const text = parts.slice(9).join(',').replace(/\{[^}]*\}/g, '').trim()
    if (start !== null && end !== null && text) cues.push({ start, end, text })
  }
  return cues
}

function parseTime(value: string): number | null {
  const match = /(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})/.exec(value)
  if (!match) return null
  const [, h, m, s, ms] = match
  return (
    Number(h) * 3600 +
    Number(m) * 60 +
    Number(s) +
    Number((ms ?? '0').padEnd(3, '0').slice(0, 3)) / 1000
  )
}
