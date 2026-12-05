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
      'SELECT id, text FROM passage WHERE id = ?',
      other.passage_id,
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
    db.run(
      'DELETE FROM corroboration WHERE claim_id = ? AND source_id = ?',
      claim.id,
      other.source_id,
    )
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
  db.run('DELETE FROM source WHERE id = ?', sourceId)
}
