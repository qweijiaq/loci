import type { Db } from '../db/db.js'
import { ulid } from '../util/id.js'

export type FeedbackTarget = 'source' | 'thread' | 'candidate'

export function saveFeedback(
  db: Db,
  targetType: FeedbackTarget,
  targetId: string,
  value: -1 | 1,
  note?: string,
): void {
  db.run(
    `INSERT INTO feedback (id, target_type, target_id, value, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(target_type, target_id) DO UPDATE SET
       value = excluded.value,
       note = excluded.note,
       created_at = excluded.created_at`,
    ulid(),
    targetType,
    targetId,
    value,
    note ?? null,
    Date.now(),
  )
}

export function getFeedback(
  db: Db,
  targetType: FeedbackTarget,
  targetId: string,
): number | null {
  return (
    db.get<{ value: number }>(
      'SELECT value FROM feedback WHERE target_type = ? AND target_id = ?',
      targetType,
      targetId,
    )?.value ?? null
  )
}
