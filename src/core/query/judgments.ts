import type { Db } from '../db/db.js'
import { ulid } from '../util/id.js'

export interface Judgment {
  id: string
  text: string
  writtenAt: number
  clearedAt: number | null
  supersededBy: string | null
}

export interface JudgmentTimelineItem {
  sourceId: string
  sourceTitle: string
  judgment: Judgment
  /** 被当前判断取代的上一版文本（用于「你从 A 变成了 B」） */
  previousText: string | null
}

interface JudgmentRow {
  id: string
  text: string
  written_at: number
  cleared_at: number | null
  superseded_by: string | null
}

function map(row: JudgmentRow): Judgment {
  return {
    id: row.id,
    text: row.text,
    writtenAt: row.written_at,
    clearedAt: row.cleared_at,
    supersededBy: row.superseded_by,
  }
}

/** 当前生效的判断；被清空或未写则 null。 */
export function currentJudgment(db: Db, sourceId: string): Judgment | null {
  const row = db.get<JudgmentRow>(
    'SELECT id, text, written_at, cleared_at, superseded_by FROM judgment WHERE source_id = ? AND superseded_by IS NULL AND cleared_at IS NULL ORDER BY written_at DESC, rowid DESC LIMIT 1',
    sourceId,
  )
  return row ? map(row) : null
}

/** 判断版本史，最新在前（含被取代的旧版）。 */
export function judgmentHistory(db: Db, sourceId: string): Judgment[] {
  return db
    .all<JudgmentRow>(
      'SELECT id, text, written_at, cleared_at, superseded_by FROM judgment WHERE source_id = ? ORDER BY written_at DESC, rowid DESC',
      sourceId,
    )
    .map(map)
}

/**
 * 保存判断：空文本表示清空（保留旧版历史）；同文本不落新版本；
 * 修改时旧版 superseded_by 指向新版，形成版本链。
 */
export function saveJudgment(db: Db, sourceId: string, text: string): Judgment | null {
  const trimmed = text.trim()
  return db.tx(() => {
    if (!db.get('SELECT 1 FROM source WHERE id=? AND removed_at IS NULL', sourceId))
      throw new Error('资料已移走或不存在，想法未保存')
    const live = currentJudgment(db, sourceId)
    if (!trimmed) {
      if (live) db.run('UPDATE judgment SET cleared_at = ? WHERE id = ?', Date.now(), live.id)
      return null
    }
    if (live && live.text === trimmed) return live
    const id = ulid()
    const now = Date.now()
    db.run(
      'INSERT INTO judgment (id, source_id, text, written_at, superseded_by) VALUES (?, ?, ?, ?, NULL)',
      id,
      sourceId,
      trimmed,
      now,
    )
    if (live) {
      db.run('UPDATE judgment SET superseded_by = ? WHERE id = ?', id, live.id)
    }
    return { id, text: trimmed, writtenAt: now, clearedAt: null, supersededBy: null }
  })
}

/** 跨来源的判断时间线：每篇当前生效的判断，最新在前，带上一版文本。 */
export function judgmentTimeline(db: Db, limit = 60): JudgmentTimelineItem[] {
  const rows = db.all<{
    id: string
    source_id: string
    text: string
    written_at: number
    title: string | null
    title_zh: string | null
    prev_text: string | null
  }>(
    `SELECT j.id, j.source_id, j.text, j.written_at, s.title, s.title_zh,
            (SELECT pj.text FROM judgment pj WHERE pj.superseded_by = j.id) AS prev_text
     FROM judgment j
     JOIN source s ON s.id = j.source_id
     WHERE j.superseded_by IS NULL AND j.cleared_at IS NULL AND s.removed_at IS NULL
     ORDER BY j.written_at DESC, j.rowid DESC
     LIMIT ?`,
    limit,
  )
  return rows.map((row) => ({
    sourceId: row.source_id,
    sourceTitle: row.title_zh?.trim() || row.title?.trim() || '未命名',
    judgment: {
      id: row.id,
      text: row.text,
      writtenAt: row.written_at,
      clearedAt: null,
      supersededBy: null,
    },
    previousText: row.prev_text,
  }))
}
