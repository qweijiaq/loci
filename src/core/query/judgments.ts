import type { Db } from '../db/db.js'
import { ulid } from '../util/id.js'

export interface Judgment {
  id: string
  text: string
  writtenAt: number
  clearedAt: number | null
  supersededBy: string | null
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
