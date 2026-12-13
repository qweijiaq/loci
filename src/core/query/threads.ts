import type {
  ClaimEvidence,
  NoteSummary,
  ThreadMessage,
  ThreadSearchResult,
  ThreadSummary,
} from '../../shared/models.js'
import type { Db } from '../db/db.js'
import { ulid } from '../util/id.js'
import { tokenize } from '../util/tokenize.js'

const DEFAULT_THREAD_LIMIT = 50
const DEFAULT_NOTE_LIMIT = 100
const MAX_LIMIT = 500
const MAX_TITLE_LENGTH = 120

function clampLimit(limit: number | undefined, fallback: number): number {
  return Math.max(1, Math.min(limit ?? fallback, MAX_LIMIT))
}

function parseStringArray(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
  } catch {
    return []
  }
}

function parseCitations(raw: string | null): ClaimEvidence[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is ClaimEvidence => Boolean(item) && typeof item === 'object',
    )
  } catch {
    return []
  }
}

interface ThreadRow {
  id: string
  title: string
  source_id: string | null
  updated_at: number
  message_count: number
}

const THREAD_SELECT = `SELECT t.id, t.title, t.source_id, t.updated_at,
       (SELECT COUNT(*) FROM qa_message m WHERE m.thread_id = t.id) AS message_count
  FROM qa_thread t`

function mapThread(row: ThreadRow): ThreadSummary {
  return {
    id: row.id,
    title: row.title,
    sourceId: row.source_id ?? null,
    updatedAt: row.updated_at,
    messageCount: row.message_count,
  }
}

interface MessageRow {
  id: string
  role: string
  content: string
  citations: string
  model: string | null
  created_at: number
}

function mapMessage(row: MessageRow): ThreadMessage {
  return {
    id: row.id,
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: row.content,
    citations: parseCitations(row.citations),
    model: row.model ?? null,
    createdAt: row.created_at,
  }
}

/** 新会话。sourceId 为空表示跨篇问答。 */
export function createThread(db: Db, input: { title: string; sourceId?: string }): string {
  const id = ulid()
  const now = Date.now()
  const title = input.title.trim().slice(0, MAX_TITLE_LENGTH) || '未命名问答'
  db.run(
    `INSERT INTO qa_thread (id, source_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
    id,
    input.sourceId ?? null,
    title,
    now,
    now,
  )
  return id
}

/**
 * 追加一条消息。created_at 在同一个会话内保持单调递增，
 * 避免同一毫秒内的两条消息顺序不稳定。
 */
export function appendMessage(
  db: Db,
  threadId: string,
  input: {
    role: 'user' | 'assistant'
    content: string
    citations?: ClaimEvidence[]
    model?: string
  },
): string {
  const id = ulid()
  const last = db.get<{ created_at: number }>(
    'SELECT created_at FROM qa_message WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1',
    threadId,
  )
  const createdAt = Math.max(Date.now(), (last?.created_at ?? 0) + 1)

  db.run(
    `INSERT INTO qa_message (id, thread_id, role, content, citations, model, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    threadId,
    input.role,
    input.content,
    JSON.stringify(input.citations ?? []),
    input.model ?? null,
    createdAt,
  )
  db.run('UPDATE qa_thread SET updated_at = MAX(updated_at, ?) WHERE id = ?', createdAt, threadId)
  return id
}

/** 问答历史：按最后更新时间倒序，带消息数。 */
export function listThreads(db: Db, limit?: number): ThreadSummary[] {
  return db
    .all<ThreadRow>(
      `${THREAD_SELECT} ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ?`,
      clampLimit(limit, DEFAULT_THREAD_LIMIT),
    )
    .map(mapThread)
}

export function searchThreads(db: Db, query: string, limit = 10): ThreadSearchResult[] {
  const q = query.trim()
  if (!q) return []
  const terms = Array.from(new Set(tokenize(q))).filter((term) => term.length >= 2)
  const needles = terms.length > 0 ? terms : [q.toLowerCase()]
  const condition = needles
    .map(
      () =>
        '(lower(t.title) LIKE ? OR EXISTS (SELECT 1 FROM qa_message m WHERE m.thread_id = t.id AND lower(m.content) LIKE ?))',
    )
    .join(' OR ')
  const params = needles.flatMap((term) => [`%${term}%`, `%${term}%`])

  return db
    .all<ThreadRow>(
      `${THREAD_SELECT} WHERE ${condition}
       ORDER BY t.updated_at DESC, t.rowid DESC
       LIMIT ?`,
      ...params,
      clampLimit(limit, 10),
    )
    .map((row) => {
      const messageCondition = needles.map(() => 'lower(content) LIKE ?').join(' OR ')
      const message = db.get<{ content: string }>(
        `SELECT content FROM qa_message
         WHERE thread_id = ? AND (${messageCondition})
         ORDER BY created_at ASC, rowid ASC LIMIT 1`,
        row.id,
        ...needles.map((term) => `%${term}%`),
      )
      return {
        ...mapThread(row),
        snippet: (message?.content ?? row.title).slice(0, 180),
      }
    })
}

export function getThread(
  db: Db,
  id: string,
): { thread: ThreadSummary; messages: ThreadMessage[] } | null {
  const row = db.get<ThreadRow>(`${THREAD_SELECT} WHERE t.id = ?`, id)
  if (!row) return null

  const messages = db
    .all<MessageRow>(
      `SELECT id, role, content, citations, model, created_at
       FROM qa_message WHERE thread_id = ?
       ORDER BY created_at ASC, rowid ASC`,
      id,
    )
    .map(mapMessage)

  return { thread: mapThread(row), messages }
}

interface NoteRow {
  id: string
  title: string
  body: string
  source_ids: string
  thread_id: string | null
  updated_at: number
}

function mapNote(row: NoteRow): NoteSummary {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    sourceIds: parseStringArray(row.source_ids),
    threadId: row.thread_id ?? null,
    updatedAt: row.updated_at,
  }
}

const NOTE_COLUMNS = 'id, title, body, source_ids, thread_id, updated_at'

/**
 * 保存笔记。笔记属于问答 / 笔记层，只保留引用；
 * 调用方不要把它写进 passage / claim 等证据表。
 */
export function saveNote(
  db: Db,
  input: { title: string; body: string; sourceIds?: string[]; threadId?: string },
): string {
  const id = ulid()
  const now = Date.now()
  const title = input.title.trim() || '未命名笔记'
  const sourceIds = Array.isArray(input.sourceIds)
    ? input.sourceIds.filter((sourceId): sourceId is string => typeof sourceId === 'string')
    : []

  db.run(
    `INSERT INTO note (id, title, body, source_ids, thread_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    title,
    input.body,
    JSON.stringify(sourceIds),
    input.threadId ?? null,
    now,
    now,
  )
  return id
}

export function deleteThread(db: Db, id: string): boolean {
  const existing = db.get<{ id: string }>('SELECT id FROM qa_thread WHERE id = ?', id)
  if (!existing) return false
  db.run('DELETE FROM qa_thread WHERE id = ?', id)
  return true
}

export function updateNote(
  db: Db,
  id: string,
  input: { title?: string; body?: string; addSource?: string },
): boolean {
  const existing = db.get<{ source_ids: string }>('SELECT source_ids FROM note WHERE id = ?', id)
  if (!existing) return false
  const title = typeof input.title === 'string' ? input.title.trim() : undefined
  const body = typeof input.body === 'string' ? input.body : undefined
  const ids = input.addSource ? [...new Set([...parseStringArray(existing.source_ids), input.addSource])] : null
  if (title === undefined && body === undefined && !ids) return true
  db.run(
    `UPDATE note
     SET title = COALESCE(?, title), body = COALESCE(?, body), source_ids = COALESCE(?, source_ids), updated_at = ?
     WHERE id = ?`,
    title && title.length > 0 ? title : null,
    body ?? null,
    ids ? JSON.stringify(ids) : null,
    Date.now(),
    id,
  )
  return true
}

export function deleteNote(db: Db, id: string): boolean {
  const existing = db.get<{ id: string }>('SELECT id FROM note WHERE id = ?', id)
  if (!existing) return false
  db.run('DELETE FROM note WHERE id = ?', id)
  return true
}

export function listNotes(db: Db, limit?: number, sourceId?: string): NoteSummary[] {
  if (sourceId) {
    return db.all<NoteRow>(
      `SELECT ${NOTE_COLUMNS} FROM note
       WHERE EXISTS (SELECT 1 FROM json_each(source_ids) WHERE value = ?)
       ORDER BY updated_at DESC, rowid DESC`, sourceId,
    ).map(mapNote)
  }
  return db
    .all<NoteRow>(
      `SELECT ${NOTE_COLUMNS} FROM note
       ORDER BY updated_at DESC, rowid DESC LIMIT ?`,
      clampLimit(limit, DEFAULT_NOTE_LIMIT),
    )
    .map(mapNote)
}

/**
 * 标题 / 正文检索。中文两字词先切成二元组再 LIKE，
 * 这样「位置编码」「加速查询」都能命中，不依赖 FTS 是否可用。
 */
export function searchNotes(db: Db, query: string, limit = 20): NoteSummary[] {
  const q = query.trim()
  if (!q) return []

  const terms = Array.from(new Set(tokenize(q))).filter((term) => term.length >= 2)
  const needles = terms.length > 0 ? terms : [q.toLowerCase()]
  const clause = needles
    .map(() => '(lower(title) LIKE ? OR lower(body) LIKE ?)')
    .join(' OR ')
  const params = needles.flatMap((term) => {
    const pattern = `%${term}%`
    return [pattern, pattern]
  })

  return db
    .all<NoteRow>(
      `SELECT ${NOTE_COLUMNS},
              CASE WHEN lower(title) LIKE ? THEN 1 ELSE 0 END AS title_hit
       FROM note
       WHERE ${clause}
       ORDER BY title_hit DESC, updated_at DESC, rowid DESC
       LIMIT ?`,
      `%${q.toLowerCase()}%`,
      ...params,
      clampLimit(limit, 20),
    )
    .map((row) => mapNote(row as NoteRow))
}
