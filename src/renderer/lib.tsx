import type { ReactNode } from 'react'

export function readError(error: unknown): string {
  if (error instanceof Error) return error.message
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
