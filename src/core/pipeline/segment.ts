import type { Modality } from '../../shared/models.js'
import { estimateTokens, searchText } from '../util/tokenize.js'
import type { Block, ParsedDoc } from '../ingest/types.js'

export interface PassageDraft {
  seq: number
  text: string
  searchText: string
  charStart: number
  charEnd: number
  startMs: number | null
  endMs: number | null
  page: number | null
  modality: Modality
  sectionPath: string[]
  tokenCount: number
}

interface Span {
  text: string
  start: number
  end: number
}

interface Heading {
  offset: number
  level: number
  title: string
}

const TARGET_TOKENS = 900
const MAX_TOKENS = 1400
const MIN_TOKENS = 60

/**
 * 按结构切片：
 *   1. 不跨 block（PDF 页 / 音视频块是硬边界）
 *   2. 不跨句子
 *   3. 目标 900 token，上限 1400
 *   4. 保留标题层级，作为 section_path
 */
export function segmentDoc(doc: ParsedDoc): PassageDraft[] {
  const passages: PassageDraft[] = []
  let documentOffset = 0
  let seq = 0

  for (const block of doc.blocks) {
    const blockStart = documentOffset
    const headings = collectHeadings(block.text, blockStart)

    for (const span of chunkBlock(block, blockStart)) {
      const text = span.text.trim()
      if (!text) continue
      const lead = span.text.length - span.text.trimStart().length
      const start = span.start + lead
      const end = start + text.length

      passages.push({
        seq: seq++,
        text,
        searchText: searchText(text),
        charStart: start,
        charEnd: end,
        startMs: block.startMs ?? null,
        endMs: block.endMs ?? null,
        page: block.page ?? null,
        modality: block.modality,
        sectionPath: sectionPathAt(headings, start),
        tokenCount: estimateTokens(text),
      })
    }

    documentOffset += block.text.length + 2
  }

  return passages
}

function collectHeadings(text: string, baseOffset: number): Heading[] {
  const headings: Heading[] = []
  const lines = text.split('\n')
  let offset = baseOffset
  for (const line of lines) {
    const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (match) {
      headings.push({
        offset,
        level: match[1]?.length ?? 1,
        title: (match[2] ?? '').trim(),
      })
    }
    offset += line.length + 1
  }
  return headings
}

function sectionPathAt(headings: Heading[], offset: number): string[] {
  const stack: Heading[] = []
  for (const heading of headings) {
    if (heading.offset > offset) break
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= heading.level) stack.pop()
    stack.push(heading)
  }
  return stack.map((h) => h.title)
}

function chunkBlock(block: Block, baseOffset: number): Span[] {
  const sentences = sentencesGuarded(block.text, baseOffset)
  const spans: Span[] = []
  let buffer: Span[] = []

  const flush = () => {
    if (buffer.length === 0) return
    const start = buffer[0]?.start ?? 0
    const end = buffer[buffer.length - 1]?.end ?? 0
    spans.push({ text: block.text.slice(start - baseOffset, end - baseOffset), start, end })
    buffer = []
  }

  for (const sentence of sentences) {
    // 标题是结构，不是内容：遇到标题先结束上一段，标题本身不进入正文
    if (/^\s*#{1,6}\s+/.test(sentence.text)) {
      flush()
      continue
    }

    const candidate = [...buffer, sentence]
    const candidateText = candidate.map((s) => s.text).join('')
    const tokens = estimateTokens(candidateText)

    if (buffer.length > 0 && tokens > MAX_TOKENS) {
      flush()
      buffer.push(sentence)
      continue
    }

    buffer.push(sentence)
    if (estimateTokens(buffer.map((s) => s.text).join('')) >= TARGET_TOKENS) flush()
  }
  flush()

  // 太短的尾块并入上一块
  if (spans.length >= 2) {
    const last = spans[spans.length - 1]
    const prev = spans[spans.length - 2]
    if (last && prev && estimateTokens(last.text) < MIN_TOKENS) {
      prev.end = last.end
      prev.text = prev.text + last.text
      spans.pop()
    }
  }

  return spans
}

/** 代码围栏与连续表格行：内部不按句子切，整块作为一个 span。 */
function protectedRegions(text: string): Array<[number, number]> {
  const regions: Array<[number, number]> = []
  const lines = text.split('\n')
  let offset = 0
  let fenceStart: number | null = null
  let tableStart: number | null = null
  for (const line of lines) {
    const lineEnd = offset + line.length
    const fence = /^\s*(```|~~~)/.test(line)
    const table = /^\s*\|/.test(line)
    if (fence) {
      if (tableStart !== null) {
        regions.push([tableStart, offset])
        tableStart = null
      }
      if (fenceStart === null) fenceStart = offset
      else {
        regions.push([fenceStart, lineEnd])
        fenceStart = null
      }
    } else if (fenceStart === null) {
      if (table) {
        if (tableStart === null) tableStart = offset
      } else if (tableStart !== null) {
        regions.push([tableStart, offset])
        tableStart = null
      }
    }
    offset = lineEnd + 1
  }
  if (fenceStart !== null) regions.push([fenceStart, text.length])
  if (tableStart !== null) regions.push([tableStart, text.length])
  return regions
}

function sentencesGuarded(text: string, baseOffset: number): Span[] {
  const regions = protectedRegions(text)
  if (regions.length === 0) return splitSentences(text, baseOffset)
  const spans: Span[] = []
  let cursor = 0
  for (const [start, end] of regions) {
    if (start > cursor) spans.push(...splitSentences(text.slice(cursor, start), baseOffset + cursor))
    const chunk = text.slice(Math.max(start, cursor), end)
    if (chunk.trim()) spans.push({ text: chunk, start: baseOffset + start, end: baseOffset + end })
    cursor = Math.max(cursor, end)
  }
  if (cursor < text.length) spans.push(...splitSentences(text.slice(cursor), baseOffset + cursor))
  return spans
}

/** 按句末标点切分，返回带绝对偏移的句子。 */
export function splitSentences(text: string, baseOffset = 0): Span[] {  const spans: Span[] = []
  let start = 0
  const push = (end: number) => {
    if (end <= start) return
    const raw = text.slice(start, end)
    if (raw.trim()) {
      spans.push({ text: raw, start: baseOffset + start, end: baseOffset + end })
    }
    start = end
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\n') {
      // 单个换行不一定是句末，但连续空行一定是段落边界
      if (text[i + 1] === '\n') {
        push(i + 1)
        i++
      }
      continue
    }
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === '!' || ch === '?' || ch === ';') {
      push(i + 1)
      continue
    }
    if (ch === '.') {
      const next = text[i + 1]
      const prev = text[i - 1]
      // 避免切在 3.14 / v1.2 / e.g. 里
      if (next === undefined || /\s/.test(next)) {
        if (!(prev && /[0-9]/.test(prev) && next && /[0-9]/.test(next))) push(i + 1)
      }
    }
  }
  push(text.length)
  return spans
}
