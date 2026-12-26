import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import { generateDigest, type DigestOptions } from './digest.js'

export interface LegacySource {
  id: string
  title: string | null
}

/** 有 claim、但没有新导读的旧资源。 */
export function listLegacySources(db: Db): LegacySource[] {
  return db.all<LegacySource>(
    `SELECT s.id, s.title
     FROM source s
     WHERE s.digest IS NULL AND s.removed_at IS NULL
       AND s.status <> 'processing'
       AND EXISTS (
         SELECT 1 FROM claim c
         JOIN passage p ON p.id = c.passage_id
         WHERE p.source_id = s.id AND c.superseded_by IS NULL
       )
     ORDER BY s.fetched_at ASC`,
  )
}

/** 只补导读，不删原文、不重抽 claim。失败时保留 raw 状态。 */
export async function upgradeLegacySource(
  db: Db,
  sourceId: string,
  options: DigestOptions & { runtime: AiRuntime },
): Promise<boolean> {
  const locked = db.run(
    `UPDATE source SET status='processing', status_error=NULL WHERE id=? AND removed_at IS NULL
      AND status <> 'processing'`, sourceId,
  )
  if (!locked.changes) return false
  let generated = false
  try {
    generated = Boolean(await generateDigest(db, sourceId, options))
  } catch (error) {
    console.error('[legacy-upgrade] failed', sourceId, error)
  }
  // 无论移走、失败还是被另一份编辑抢先，都释放本次占用的 processing 状态。
  const result = db.run(
    `UPDATE source SET status = CASE WHEN digest IS NULL THEN 'raw' ELSE 'ready' END,
      status_error = CASE WHEN digest IS NULL THEN '导读生成失败' ELSE NULL END,
      processed_at = CASE WHEN digest IS NULL THEN ? ELSE processed_at END
      WHERE id=? AND status='processing'`, Date.now(), sourceId,
  )
  return generated && result.changes > 0
}
