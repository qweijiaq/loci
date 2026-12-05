import fs from 'node:fs/promises'

import type { Db } from '../db/db.js'
import { deleteSourceRows } from '../db/delete-source.js'
import { kgHome } from '../util/paths.js'
import { recomputeCoverage } from './persist.js'

export interface DeleteResourceOptions {
  onProgress?: (message: string) => void
}

/**
 * 删除一份资源，以及由它产生的片段、断言、关系、知识单元和空主题。
 *
 * 知识单元 / 主题已经不再是主界面数据，但旧库里仍有残留。
 * 这里不重新生成它们，只用直接 SQL 清掉与本次删除相关的行，避免留下悬空单元。
 */
export async function deleteResource(
  db: Db,
  sourceId: string,
  options: DeleteResourceOptions = {},
): Promise<{ ok: boolean }> {
  const source = db.get<{ raw_path: string }>('SELECT raw_path FROM source WHERE id = ?', sourceId)
  if (!source) return { ok: false }

  const claimIds = db
    .all<{ id: string }>(
      `SELECT c.id
       FROM claim c
       JOIN passage p ON p.id = c.passage_id
       WHERE p.source_id = ?`,
      sourceId,
    )
    .map((row) => row.id)

  const conceptIds = db
    .all<{ concept_id: string }>(
      `SELECT DISTINCT m.concept_id
       FROM mention m
       JOIN claim c ON c.id = m.claim_id
       JOIN passage p ON p.id = c.passage_id
       WHERE p.source_id = ? AND m.concept_id IS NOT NULL`,
      sourceId,
    )
    .map((row) => row.concept_id)

  // 单元清理、证据删除、覆盖度和孤儿清理必须在同一事务里，中途失败不留半删状态
  db.tx(() => {
    // 先删掉引用这些 claim 的知识单元；knowledge_unit_claim 会随单元一起删。
    if (claimIds.length > 0) {
      options.onProgress?.('正在清理知识单元…')
      const placeholders = claimIds.map(() => '?').join(',')
      db.run(
        `DELETE FROM knowledge_unit
         WHERE id IN (
           SELECT unit_id FROM knowledge_unit_claim WHERE claim_id IN (${placeholders})
         )`,
        ...claimIds,
      )
    }

    deleteSourceRows(db, sourceId)

    if (conceptIds.length > 0) {
      recomputeCoverage(
        db,
        conceptIds.filter((id) =>
          Boolean(db.get('SELECT 1 FROM concept WHERE id = ?', id)),
        ),
      )
    }

    cleanupEmptyTopics(db)
    cleanupOrphanConcepts(db)
  })

  // 受影响的资源没了，原始文件也一起删
  try {
    const raw = source.raw_path
    if (raw && raw.startsWith(kgHome())) await fs.unlink(raw)
  } catch {
    /* ignore */
  }

  return { ok: true }
}

/** 删掉既没有 claim 也没有单元的主题（只要还挂着任一就保留）。 */
function cleanupEmptyTopics(db: Db): void {
  db.run(`
    DELETE FROM topic
    WHERE id NOT IN (SELECT topic_id FROM topic_claim)
      AND id NOT IN (SELECT topic_id FROM knowledge_unit WHERE topic_id IS NOT NULL)
  `)
}

/** 删掉没有任何提及 / 关系 / 单元的概念，避免留下空节点。 */
function cleanupOrphanConcepts(db: Db): void {
  db.run(
    `DELETE FROM concept
     WHERE pinned = 0
       AND id NOT IN (SELECT concept_id FROM mention WHERE concept_id IS NOT NULL)
       AND id NOT IN (SELECT src_concept_id FROM edge)
       AND id NOT IN (SELECT dst_concept_id FROM edge)
       AND id NOT IN (SELECT concept_id FROM knowledge_unit)`,
  )
}
