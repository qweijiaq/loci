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
     WHERE s.digest IS NULL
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
  db.run(
    `UPDATE source SET status = 'processing', status_error = NULL, processed_at = NULL WHERE id = ?`,
    sourceId,
  )
  try {
    const digest = await generateDigest(db, sourceId, options)
    if (!digest) {
      db.run(
        `UPDATE source SET status = 'raw', status_error = '导读生成失败', processed_at = ? WHERE id = ?`,
        Date.now(),
        sourceId,
      )
      return false
    }
    db.run(
      `UPDATE source SET status = 'ready', status_error = NULL, processed_at = ? WHERE id = ?`,
      Date.now(),
      sourceId,
    )
    return true
  } catch (error) {
    console.error('[legacy-upgrade] failed', sourceId, error)
    db.run(
      `UPDATE source SET status = 'raw', status_error = '导读生成失败', processed_at = ? WHERE id = ?`,
      Date.now(),
      sourceId,
    )
    return false
  }
}
