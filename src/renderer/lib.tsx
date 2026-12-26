import type { ReactNode } from 'react'

export function readError(error: unknown): string {
  if (error instanceof Error) {
    if (/ENOSPC|disk full/i.test(error.message)) return '磁盘空间不足，请清理后重试'
    if (/EISDIR|ENOTDIR|EROFS|EACCES|EPERM/.test(error.message)) return '无法读写文件，请检查目录和权限后重试'
    if (/ENOENT/.test(error.message)) return '文件已移走或不存在，请重新选择'
    return error.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '')
  }
  return String(error).replace(/^Error invoking remote method '[^']+':\s*/i, '')
}

export function relativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp
  if (diff < 60_000) return '刚刚'
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  return new Date(timestamp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

export function fullDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function readingScrollBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
}

export function sourceLabel(uri: string): string {
  if (uri.startsWith('paste://')) return '粘贴的文字'
  if (uri.startsWith('synthesis://')) return '资料综合'
  if (uri.startsWith('starter://')) return '内置示例'
  if (/^https?:/i.test(uri)) {
    try { return new URL(uri).hostname.replace(/^www\./, '') } catch { return '网页' }
  }
  if (uri.startsWith('file://') || uri.startsWith('/')) {
    const filename = uri.split('/').pop() || '本地文件'
    try { return decodeURIComponent(filename) } catch { return filename }
  }
  return uri || '本地资料'
}

export function middleEllipsis(text: string, maxLength = 46): string {
  if (!text || text.length <= maxLength) return text
  const keep = Math.max(8, maxLength - 1)
  const tail = Math.min(18, Math.max(8, Math.floor(keep * 0.42)))
  const head = keep - tail
  return `${text.slice(0, head)}…${text.slice(-tail)}`
}

export function groupToken(token: string, size = 4): string {
  const clean = token.replace(/\s+/g, '')
  if (clean.length <= size) return clean
  const parts: string[] = []
  for (let i = 0; i < clean.length; i += size) {
    parts.push(clean.slice(i, i + size))
  }
  return parts.join(' ')
}

export function Highlight({ text, query }: { text: string; query: string }) {
  const needle = query.trim()
  if (!needle) return <>{text}</>
  const lower = text.toLowerCase()
  const target = needle.toLowerCase()
  const parts: ReactNode[] = []
  let cursor = 0
  let index = lower.indexOf(target)
  while (index >= 0) {
    if (index > cursor) parts.push(text.slice(cursor, index))
    parts.push(<mark key={`${index}-${parts.length}`}>{text.slice(index, index + needle.length)}</mark>)
    cursor = index + needle.length
    index = lower.indexOf(target, cursor)
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return <>{parts}</>
}

import type { SourceKind, SourceStatus } from '../shared/models.js'

export const STATUS_LABELS: Record<SourceStatus, string> = {
  raw: '只有原文',
  processing: '整理中',
  ready: '可读',
  failed: '还没整理好',
}

export const KIND_LABELS: Record<SourceKind, string> = {
  web: '网页',
  pdf: 'PDF',
  text: '文字',
  markdown: 'Markdown',
  docx: 'Word',
  pptx: 'PPT',
  xlsx: 'Excel',
  epub: 'EPUB',
  video: '视频',
  audio: '音频',
  image: '图片',
  repo: '代码',
  email: '邮件',
  synthesis: '综合',
}
