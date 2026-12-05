import fs from 'node:fs/promises'

import type { Db } from '../db/db.js'
import { deleteSourceRows } from '../db/delete-source.js'
import { kgHome } from '../util/paths.js'

export interface DeletedItem {
  id: string
  title: string | null
  removedAt: number
}

/** 30 天保留期：之后才允许物理清退 */
export const SOFT_DELETE_RETENTION_MS = 30 * 24 * 3600_000

/** 软删除：只打上 removed_at，证据行与原文文件都留着。 */
export function softDeleteResource(db: Db, sourceId: string): boolean {
  const changed = db.run(
    'UPDATE source SET removed_at = ? WHERE id = ? AND removed_at IS NULL',
    Date.now(),
    sourceId,
  )
  return changed.changes > 0
}

export function listDeleted(db: Db): DeletedItem[] {
  return db
    .all<{ id: string; title: string | null; removed_at: number }>(
      `SELECT id, title, removed_at FROM source
       WHERE removed_at IS NOT NULL
       ORDER BY removed_at DESC`,
    )
    .map((row) => ({ id: row.id, title: row.title, removedAt: row.removed_at }))
}

/** 恢复：清掉 removed_at。资料不存在或本来没删返回 false。 */
export function restoreSource(db: Db, sourceId: string): boolean {
  const changed = db.run(
    'UPDATE source SET removed_at = NULL WHERE id = ? AND removed_at IS NOT NULL',
    sourceId,
  )
  return changed.changes > 0
}

/** 到期清退：同一事务删掉证据链（同步完成），raw 文件随后删除。 */
export function purgeExpiredDeleted(db: Db, now = Date.now()): string[] {
  const due = db
    .all<{ id: string; raw_path: string }>(
      'SELECT id, raw_path FROM source WHERE removed_at IS NOT NULL AND removed_at < ?',
      now - SOFT_DELETE_RETENTION_MS,
    )
  for (const row of due) {
    db.tx(() => deleteSourceRows(db, row.id))
    void (async () => {
      try {
        if (row.raw_path && row.raw_path.startsWith(kgHome())) await fs.unlink(row.raw_path)
      } catch {
        /* 文件已不在 */
      }
    })()
  }
  return due.map((row) => row.id)
}
