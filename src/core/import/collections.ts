import type {
  CollectionImportItem,
  CollectionImportPreview,
} from '../../shared/models.js'
import { canonicalizeUrl } from '../research/connectors.js'

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

function cleanTitle(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function validHttpUrl(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return canonicalizeUrl(url.toString())
  } catch {
    return null
  }
}

export function parseBookmarksHtml(html: string): CollectionImportItem[] {
  const items: CollectionImportItem[] = []
  const matcher = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = matcher.exec(html)) !== null) {
    const url = validHttpUrl(match[1] ?? '')
    if (!url) continue
    items.push({ url, title: cleanTitle(match[2] ?? '') || undefined })
  }
  return items
}

/** 支持带引号、逗号、换行的 CSV。 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index++
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (char !== '\r') {
      field += char
    }
  }
  if (field || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((entry) => entry.some((value) => value.trim()))
}

export function parsePocketCsv(text: string): CollectionImportItem[] {
  const rows = parseCsv(text.replace(/^\uFEFF/, ''))
  if (rows.length === 0) return []
  const header = rows[0]!.map((cell) => cell.trim().toLowerCase())
  const urlIndex = header.findIndex((cell) =>
    ['url', 'link', 'href', '网址', '链接'].includes(cell),
  )
  if (urlIndex < 0) return []
  const titleIndex = header.findIndex((cell) =>
    ['title', 'name', '标题'].includes(cell),
  )
  const statusIndex = header.findIndex((cell) =>
    ['status', 'state', '状态'].includes(cell),
  )
  const items: CollectionImportItem[] = []
  for (const row of rows.slice(1)) {
    const url = validHttpUrl(row[urlIndex] ?? '')
    if (!url) continue
    items.push({
      url,
      title: titleIndex >= 0 ? cleanTitle(row[titleIndex] ?? '') || undefined : undefined,
      status: statusIndex >= 0 ? (row[statusIndex] ?? '').trim().toLowerCase() : undefined,
    })
  }
  return items
}

export function parseUrlList(text: string): CollectionImportItem[] {
  const items: CollectionImportItem[] = []
  for (const line of text.split('\n')) {
    const value = line.trim()
    if (!value || value.startsWith('#')) continue
    const match = /https?:\/\/[^\s<>"']+/i.exec(value)
    if (!match) continue
    const url = validHttpUrl(match[0])
    if (!url) continue
    const title = cleanTitle(value.replace(match[0], ' ')).replace(/^[-–—:|]+/, '').trim()
    items.push({ url, title: title || undefined })
  }
  return items
}

export function detectAndParse(fileName: string, text: string): {
  kind: CollectionImportPreview['kind']
  items: CollectionImportItem[]
} {
  const ext = fileName.toLowerCase().split('.').pop() ?? ''
  if (ext === 'html' || ext === 'htm') {
    return { kind: 'bookmarks', items: parseBookmarksHtml(text) }
  }
  if (ext === 'csv') {
    const items = parsePocketCsv(text)
    if (items.length === 0) throw new Error('CSV 里没有找到 url 列')
    return { kind: 'pocket', items }
  }
  return { kind: 'urls', items: parseUrlList(text) }
}

export function buildImportPreview(
  kind: CollectionImportPreview['kind'],
  items: CollectionImportItem[],
  knownUrls: Set<string>,
): CollectionImportPreview {
  const seen = new Map<string, CollectionImportItem>()
  const unique: CollectionImportItem[] = []
  let invalid = 0
  let duplicates = 0
  for (const item of items.slice(0, 10000)) {
    const url = validHttpUrl(item.url)
    if (!url) {
      invalid++
      continue
    }
    const normalized = { ...item, url }
    const previous = seen.get(url)
    if (knownUrls.has(url) || previous) {
      duplicates++
      // 同一链接有多个收藏副本，只要其中一个未读，筛选时就保留它。
      if (previous && item.status === 'unread') previous.status = 'unread'
      continue
    }
    seen.set(url, normalized)
    unique.push(normalized)
  }
  return {
    kind,
    total: items.length,
    omitted: Math.max(0, items.length - 10000),
    valid: unique.length,
    duplicates,
    invalid,
    unread: unique.filter(item => item.status === 'unread').length,
    items: unique,
  }
}
