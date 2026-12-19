import fs from 'node:fs/promises'
import path from 'node:path'
import { kgHome } from '../util/paths.js'
import { moveSourceLinks } from './source-links.js'
import type { Db } from './db.js'

/**
 * 彻底删除一个资源及其派生物（单事务）。
 *
 * 表之间没有全部声明 ON DELETE CASCADE（而且改 schema 不会影响已有库），
 * 所以按依赖顺序显式删除。
 */
export function deleteSource(db: Db, sourceId: string): void {
  db.tx(() => deleteSourceRows(db, sourceId))
}

/** 删除源及其派生行。调用方必须自己处于事务中（外键开启时删 source 依赖前面的清理）。 */
export function deleteSourceRows(db: Db, sourceId: string): void {
  db.requireForeignKeys()
  const claimsOfSource = `SELECT id FROM claim WHERE passage_id IN (SELECT id FROM passage WHERE source_id = ?)`

  // 有些断言被别的来源佐证过（跨来源去重后只剩一条 claim 行）。
  // 删这份来源时不能把它一起删掉，否则另一份来源里的原文就失去证据。
  // 做法：把 claim 迁移到佐证来源的 passage 上，再继续正常删除。
  const shared = db.all<{ id: string; quote: string }>(
    `SELECT id, quote FROM claim WHERE passage_id IN (SELECT id FROM passage WHERE source_id = ?)`,
    sourceId,
  )
  for (const claim of shared) {
    const other = db.get<{ passage_id: string | null; source_id: string }>(
      `SELECT passage_id, source_id FROM corroboration
       WHERE claim_id = ? AND source_id <> ?
       ORDER BY added_at ASC LIMIT 1`,
      claim.id,
      sourceId,
    )
    if (!other?.passage_id) continue
    const passage = db.get<{ id: string; text: string }>(
      'SELECT id, text FROM passage WHERE id = ? AND source_id = ?',
      other.passage_id,
      other.source_id,
    )
    if (!passage) continue
    const start = passage.text.indexOf(claim.quote)
    if (start < 0) continue
    const run = db.get<{ id: string }>(
      'SELECT id FROM extraction_run WHERE source_id = ? ORDER BY started_at DESC LIMIT 1',
      other.source_id,
    )
    if (!run) continue
    db.run(
      `UPDATE claim SET passage_id = ?, run_id = ?, quote_start = ?, quote_end = ? WHERE id = ?`,
      passage.id,
      run.id,
      start,
      start + claim.quote.length,
      claim.id,
    )
    // 现在的归属来源已经就是它，佐证行不再需要
    db.run('DELETE FROM corroboration WHERE claim_id = ? AND source_id = ?', claim.id, other.source_id)
  }

  db.run(`DELETE FROM corroboration WHERE claim_id IN (${claimsOfSource})`, sourceId)
  // 本资源佐证过的别的来源的 claim —— 佐证行 source_id 指向本资源，不先删会挡住 source 删除
  db.run('DELETE FROM corroboration WHERE source_id = ?', sourceId)
  db.run(`DELETE FROM edge WHERE claim_id IN (${claimsOfSource})`, sourceId)
  db.run(`DELETE FROM mention WHERE claim_id IN (${claimsOfSource})`, sourceId)
  db.run(
    `DELETE FROM contradiction WHERE claim_a IN (${claimsOfSource}) OR claim_b IN (${claimsOfSource})`,
    sourceId,
    sourceId,
  )
  db.run('DELETE FROM claim WHERE passage_id IN (SELECT id FROM passage WHERE source_id = ?)', sourceId)
  db.run('DELETE FROM passage WHERE source_id = ?', sourceId)
  db.run('DELETE FROM extraction_run WHERE source_id = ?', sourceId)
  db.run('DELETE FROM source_ancestor WHERE source_id = ? OR ancestor_source_id = ?', sourceId, sourceId)
  // 旧版库可能没有 CASCADE / SET NULL，显式执行同样的清理。
  db.run('DELETE FROM reading_state WHERE source_id = ?', sourceId)
  db.run('UPDATE discovery_candidate SET source_id = NULL WHERE source_id = ?', sourceId)
  db.run('DELETE FROM source WHERE id = ?', sourceId)
}

/** 只在新内容可用后替换。任一关联迁移失败都必须保留旧资料。 */
export function replaceSource(db: Db, previous: string, next: string): void {
  db.tx(() => {
    const old = db.get<{ uri: string }>(
      `SELECT a.uri FROM source a, source b WHERE a.id=? AND b.id=? AND a.id<>b.id
       AND a.removed_at IS NULL AND b.removed_at IS NULL AND a.status<>'processing'
       AND b.status NOT IN ('processing','failed')`,
      previous,
      next,
    )
    if (!old) throw new Error('重新抽取结果不可用，已保留旧资料')

    // 用户手改内容优先于本次生成的结果，显式还原操作仍可从原编辑入口进行。
    db.run(
      `UPDATE source AS fresh SET
      opened_at=old.opened_at,
      body_override=old.body_override, body_edited_at=old.body_edited_at,
      digest=CASE WHEN old.digest_edited_at IS NOT NULL THEN old.digest ELSE fresh.digest END,
      digest_edited_at=old.digest_edited_at,
      report=CASE WHEN old.report_edited_at IS NOT NULL THEN old.report ELSE fresh.report END,
      report_edited_at=old.report_edited_at
      FROM source old WHERE old.id=? AND fresh.id=?`,
      previous,
      next,
    )
    moveSourceLinks(db, previous, next)
    db.run(
      `UPDATE reading_state SET source_id=?, passage_id=(
        SELECT new.id FROM passage old JOIN passage new ON new.text=old.text
        WHERE old.id=reading_state.passage_id AND old.source_id=? AND new.source_id=?
        ORDER BY abs(new.seq-old.seq), new.seq LIMIT 1
      ) WHERE source_id=?`,
      next,
      previous,
      next,
      previous,
    )
    deleteSourceRows(db, previous)
    db.run('UPDATE source SET uri=? WHERE id=?', old.uri, next)
  })
}

/** 原件按内容散列命名，不同来源会共用文件。仅移除库内无引用的原件。 */
export async function removeUnusedRaw(db: Db, file: string | undefined | null): Promise<void> {
  if (!file || path.dirname(file) !== path.resolve(kgHome(), 'raw')) return
  if (db.get('SELECT 1 FROM source WHERE raw_path=? LIMIT 1', file)) return
  await fs.unlink(file).catch(() => {})
}
