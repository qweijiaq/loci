import { desk, getDraft } from '../core/desk.js'
import { saveNote } from '../core/query/threads.js'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { Db } from '../core/db/db.js'
import { conceptDetail, listCoverage, parseDigest } from '../core/query/read.js'

export function importMarkdownNotes(db: Db, files: { name: string; body: string }[]) {
  return db.tx(() => {
    let added = 0
    for (const file of files) {
      const text = file.body.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
      const header = /^#[ \t]+([^\n]+)\n/.exec(text)
      const title = header?.[1]?.trim() || path.parse(file.name).name
      const body = (header ? text.slice(header[0].length) : text).trim()
      if (!body || db.get('SELECT 1 FROM note WHERE title=? AND trim(body)=?', title, body)) continue
      saveNote(db, { title, body })
      added++
    }
    return added
  })
}

interface SourceRow {
  id: string
  title: string | null
  title_zh: string | null
  uri: string
  author: string | null
  fetched_at: number
  status: string
  digest: string | null
}

interface ClaimRow {
  quote: string
  text: string
  kind: string
  salience: number
  page: number | null
  section_path: string | null
  start_ms: number | null
}

function safeName(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return cleaned || fallback
}

function dateLabel(timestamp: number): string {
  return new Date(timestamp).toLocaleString()
}

function parseSection(raw: string | null): string {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').join(' / ')
      : ''
  } catch {
    return ''
  }
}

function sourceMarkdown(db: Db, source: SourceRow, index: number): string {
  const displayTitle = source.title_zh?.trim() || source.title?.trim() || source.uri
  const lines = [`# ${displayTitle}`, '']
  if (source.title_zh && source.title) lines.push(`> 原标题：${source.title}`, '')
  lines.push(`- 来源：${source.uri}`)
  if (source.author) lines.push(`- 作者：${source.author}`)
  lines.push(`- 保存时间：${dateLabel(source.fetched_at)}`, '')

  const digest = parseDigest(source.digest)
  if (digest) {
    lines.push('## 导读', '', digest.tldr, '')
    if (digest.learnings.length > 0) {
      lines.push('### 值得学习')
      for (const item of digest.learnings) lines.push(`- ${item.text}`)
      lines.push('')
    }
    if (digest.facts.length > 0) {
      lines.push('### 事实 / 数据')
      for (const item of digest.facts) lines.push(`- ${item.text}`)
      lines.push('')
    }
    if (digest.opinions.length > 0) {
      lines.push('### 观点')
      for (const item of digest.opinions) lines.push(`- ${item.text}`)
      lines.push('')
    }
    if (digest.limitations.length > 0) {
      lines.push('### 局限')
      for (const item of digest.limitations) lines.push(`- ${item}`)
      lines.push('')
    }
  }

  const claims = db.all<ClaimRow>(
    `SELECT c.quote, c.text, c.kind, c.salience, p.page, p.section_path, p.start_ms
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     WHERE p.source_id = ? AND c.superseded_by IS NULL
     ORDER BY c.salience DESC, c.created_at ASC
     LIMIT 60`,
    source.id,
  )
  if (claims.length > 0) {
    lines.push('## 关键依据', '')
    for (const claim of claims) {
      const location = [
        claim.section_path ? parseSection(claim.section_path) : '',
        claim.page != null ? `第 ${claim.page} 页` : '',
        claim.start_ms != null ? `${Math.floor(claim.start_ms / 1000)}s` : '',
      ]
        .filter(Boolean)
        .join(' · ')
      lines.push(`- ${claim.quote}${location ? `（${location}）` : ''}`)
    }
    lines.push('')
  }

  lines.push('---', '', `导出序号：${index}`, '')
  return lines.join('\n')
}

function topicsMarkdown(db: Db): string {
  const lines = ['# 主题', '']
  const topics = listCoverage(db, 5000)
    .filter((topic) => topic.sourceCount > 0)
    .slice(0, 100)
  for (const topic of topics) {
    lines.push(
      `## ${topic.name}`,
      '',
      `${topic.type ?? '主题'} · ${topic.sourceCount} 篇资料 · ${topic.claimCount} 条依据 · 覆盖度 ${Math.round(
        topic.coverage * 100,
      )}%`,
      '',
    )
    const detail = conceptDetail(db, topic.conceptId)
    if (!detail) continue
    if (detail.sources.length > 0) {
      lines.push('### 资料')
      for (const source of detail.sources) {
        lines.push(`- ${source.titleZh || source.title || source.uri}`)
      }
      lines.push('')
    }
    if (detail.claims.length > 0) {
      lines.push('### 关键原文')
      for (const claim of detail.claims) {
        lines.push(`- ${claim.quote}`)
      }
      lines.push('')
    }
  }
  return lines.join('\n')
}

function notesMarkdown(db: Db, sourceTitles: Map<string, string>): string {
  const lines = ['# 笔记', '']
  const notes = db.all<{
    title: string
    body: string
    source_ids: string
    updated_at: number
  }>('SELECT title, body, source_ids, updated_at FROM note ORDER BY updated_at DESC')
  for (const note of notes) {
    lines.push(`## ${note.title}`, '', `> 更新：${dateLabel(note.updated_at)}`, '', note.body, '')
    try {
      const ids = JSON.parse(note.source_ids) as unknown
      if (Array.isArray(ids) && ids.length > 0) {
        lines.push('### 引用来源')
        for (const id of ids) {
          if (typeof id === 'string') lines.push(`- ${sourceTitles.get(id) ?? id}`)
        }
        lines.push('')
      }
    } catch {
      /* ignore */
    }
  }
  return lines.join('\n')
}

export interface LibraryExportResult {
  dir: string
  sources: number
  notes: number
  topics: number
}

export async function exportLibraryMarkdown(
  db: Db,
  parentDir: string,
  now = new Date(),
): Promise<LibraryExportResult> {
  const stamp = now.toISOString().slice(0, 16).replace(/[:T]/g, '-')
  const dir = path.join(parentDir, `loci-${stamp}`)
  const sourcesDir = path.join(dir, 'sources')
  await fs.mkdir(sourcesDir, { recursive: true })

  const sources = db.all<SourceRow>(
    `SELECT id, title, title_zh, uri, author, fetched_at, status, digest
     FROM source WHERE removed_at IS NULL AND status <> 'processing' AND uri NOT LIKE 'retry:%'
     ORDER BY fetched_at DESC`,
  )
  const sourceTitles = new Map<string, string>()
  const usedNames = new Set<string>()
  for (const [index, source] of sources.entries()) {
    const displayTitle = source.title_zh?.trim() || source.title?.trim() || source.uri
    let name = safeName(displayTitle, `source-${index + 1}`)
    if (usedNames.has(name)) name = `${name}-${index + 1}`
    usedNames.add(name)
    sourceTitles.set(source.id, displayTitle)
    await fs.writeFile(
      path.join(sourcesDir, `${name}.md`),
      sourceMarkdown(db, source, index + 1),
      'utf8',
    )
  }

  const notes = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM note')?.n ?? 0
  const topics = listCoverage(db, 5000).filter((topic) => topic.sourceCount > 0).length
  await fs.writeFile(path.join(dir, 'notes.md'), notesMarkdown(db, sourceTitles), 'utf8')
  await fs.writeFile(path.join(dir, 'topics.md'), topicsMarkdown(db), 'utf8')
  const state = desk(db)
  const noteDir = path.join(dir, 'notes')
  const draftDir = path.join(dir, 'drafts')
  await fs.mkdir(noteDir, { recursive: true })
  await fs.mkdir(draftDir, { recursive: true })
  for (const [index, note] of db
    .all<{ title: string; body: string }>('SELECT title,body FROM note ORDER BY updated_at DESC')
    .entries()) {
    const filename = `${index + 1}-${safeName(note.title, '笔记')}.md`
    await fs.writeFile(
      path.join(noteDir, filename),
      '# ' + note.title.replace(/[\r\n]+/g, ' ') + '\n\n' + note.body + '\n',
      'utf8',
    )
  }
  for (const [index, draft] of state.drafts.entries()) {
    const content = JSON.parse(getDraft(db, draft.key)!)
    const outline = content.outline
    const sections = outline?.sections?.map((s: { title: string }) => '## ' + s.title) ?? []
    const body =
      content.draft?.markdown || ['# ' + draft.title, outline?.thesis, ...sections].join('\n\n')
    await fs.writeFile(
      path.join(draftDir, `${index + 1}-${safeName(draft.title, '草稿')}.md`),
      body,
      'utf8',
    )
  }
  const projects = state.dossiers.flatMap((p) => [
    '## ' + p.title + (p.archived ? '（已归档）' : ''),
    p.goal,
    '### 结论',
    p.conclusion,
    '### 分歧',
    p.disputes,
    '### 待查证',
    p.questions,
    ...p.ids.map((id) => '- ' + (sourceTitles.get(id) ?? '已移走的资料')),
  ])
  const reviews = state.reviews.flatMap((r) => [
    '## ' + r.title,
    r.text,
    '把握程度 ' + r.confidence + '/3',
    '### 支持',
    r.support,
    '### 反例',
    r.opposition,
    ...Object.entries(r.links).map(
      ([id, role]) =>
        '- ' + (role === 'support' ? '支持' : '反例') + ' · ' + (sourceTitles.get(id) ?? '已移走的资料'),
    ),
  ])
  await fs.writeFile(path.join(dir, 'projects.md'), ['# 专题', ...projects].join('\n\n'), 'utf8')
  await fs.writeFile(path.join(dir, 'reviews.md'), ['# 我的判断', ...reviews].join('\n\n'), 'utf8')
  const indexLines = [
    '# Loci 导出',
    '',
    `导出时间：${dateLabel(now.getTime())}`,
    '',
    `- 资料：${sources.length} 篇 → \`sources/\``,
    `- 主题：${topics} 个 → [topics.md](topics.md)`,
    `- 笔记：${notes} 条 → [notes.md](notes.md)`,
    '',
    '- [专题](projects.md) · [我的判断](reviews.md)',
    '- 单篇笔记见 notes/，写作草稿见 drafts/。',
    '',
    'Markdown 保留可读内容。跨设备迁移历史、关联和附件时，请使用完整资料库备份。',
  ]
  await fs.writeFile(path.join(dir, 'index.md'), indexLines.join('\n'), 'utf8')
  return { dir, sources: sources.length, notes, topics }
}
