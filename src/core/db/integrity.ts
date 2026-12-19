import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { ftsSchema, type Db } from './db.js'

const indexed = ['passage', 'claim'] as const
type Index = (typeof indexed)[number]
type Violation = { table: string; parent: string; rowid: number; fkid: number }
export type Diagnosis = {
  violations: Violation[]
  rebuild: Index[]
  resync: Index[]
  triggers: boolean
  unsafe: boolean
}

export function healthy(d: Diagnosis): boolean {
  return !d.unsafe && !d.violations.length && !d.rebuild.length && !d.triggers
}

const normalize = (sql: string) => sql.replace(/\s+/g, ' ').replace(/;$/, '').trim().toLowerCase()

/** 只读检查。SQLite 自检不涵盖外键，也不会比较分词文本与原表。 */
export function diagnose(raw: DatabaseSync, full = false): Diagnosis {
  const violations = raw.prepare('PRAGMA foreign_key_check').all() as Violation[]
  const rebuild = new Set<Index>()
  const resync: Index[] = []
  let unsafe = false
  for (const row of raw.prepare(full ? 'PRAGMA integrity_check' : 'PRAGMA quick_check').all()) {
    const message = Object.values(row)[0]
    if (message === 'ok') continue
    const table = indexed.find((t) => message === `fts5: checksum mismatch for table "${t}_fts"`)
    if (table) rebuild.add(table)
    else unsafe = true
  }

  const fts = raw.prepare("SELECT 1 FROM pragma_module_list WHERE name='fts5'").get()
  let triggers = false
  if (fts && !unsafe) {
    const schema = ftsSchema()
    const definition = raw.prepare('SELECT sql FROM sqlite_master WHERE name=?')
    for (const match of schema.matchAll(/CREATE TRIGGER (\w+)[\s\S]*?END;/g)) {
      const actual = definition.get(match[1]!)?.sql
      if (normalize(String(actual)) !== normalize(match[0])) triggers = true
    }
    for (const t of indexed) {
      const sql = definition.get(t + '_fts')?.sql
      if (sql && !normalize(String(sql)).includes(`using fts5( ${t}_id unindexed, search_text,`)) {
        unsafe = true
        continue
      }
      // 不能仅比较总数。重复、缺行和旧文本可以同时出现。
      if (
        !sql ||
        !raw
          .prepare(
            `
        SELECT 1 WHERE (SELECT count(*) FROM ${t}) = (SELECT count(*) FROM ${t}_fts)
          AND (SELECT count(*) FROM ${t}) = (
            SELECT count(DISTINCT f.${t}_id) FROM ${t}_fts f
            JOIN ${t} b ON b.id=f.${t}_id AND b.search_text=f.search_text
          )`,
          )
          .get()
      ) {
        rebuild.add(t)
        resync.push(t)
      }
    }
  } else if (
    !fts &&
    raw.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('claim_fts','passage_fts')").get()
  ) {
    unsafe = true
  }
  return { violations, rebuild: [...rebuild], resync, triggers, unsafe }
}

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const missingSource = 'source_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM source WHERE id=source_id)'
const missingPassage =
  'passage_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM passage WHERE id=passage_id)'
const missingRun = 'run_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM extraction_run WHERE id=run_id)'
const unsupported = '存在无法确认归属的关联，已保留原数据，请人工核对'

/** 除声明的引用（含级联删除）外，还要保护多态关系、草稿与历史版本中的证据 ID。 */
function guardReferences(db: Db, archive: string): void {
  const tables = db.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table'
    AND name NOT GLOB 'loci_archive_*' AND name NOT GLOB '*_fts*' AND name NOT GLOB 'sqlite_*'`)
  const ids = new Set(db.all<{ id: string }>(`SELECT id FROM ${archive}`).map((row) => row.id))
  const keys = db.all<{ name: string; col: string }>(`
    SELECT m.name, f."from" AS col FROM sqlite_master m, pragma_foreign_key_list(m.name) f
    WHERE m.type='table' AND lower(f."table")='claim'`)
  for (const { name, col } of keys) {
    if (
      db.get(`SELECT 1 FROM ${quote(name)} WHERE ${quote(col)} IN (SELECT id FROM ${archive}) LIMIT 1`)
    )
      throw new Error(unsupported)
  }
  for (const { name } of tables) {
    const columns = db
      .all<{ name: string }>(
        "SELECT name FROM pragma_table_info(?) WHERE upper(type) IN ('TEXT','JSON')",
        name,
      )
      .map((c) => quote(c.name))
      .filter((c) => name !== 'claim' || c !== '"id"')
    if (!columns.length) continue
    // 流式读取，不把向量、全文索引和旧归档加载到内存。
    const rows = db.raw.prepare(`SELECT ${columns.join(',')} FROM ${quote(name)}`).iterate()
    for (const row of rows) {
      for (const value of Object.values(row)) {
        if (typeof value !== 'string') continue
        if (ids.has(value)) throw new Error(unsupported)
        if (!value.includes('"')) continue
        // 历史版本可能把草稿 JSON 再序列化一次。按 ID 分词也能识别被转义的引号。
        for (const token of value.matchAll(/[A-Za-z0-9_-]+/g)) {
          if (ids.has(token[0])) throw new Error(unsupported)
        }
      }
    }
  }
}

function repairLinks(db: Db, violations: Violation[]): number {
  if (!violations.length) return 0
  // 这两张表在已知版本里都没有子表。若出现新依赖，禁止触发未知的级联操作。
  if (
    db.get(`SELECT 1 FROM sqlite_master m, pragma_foreign_key_list(m.name) f
    WHERE m.type='table' AND lower(f."table") IN ('reading_state','discovery_candidate')`)
  )
    throw new Error(unsupported)
  const prefix = 'loci_archive_' + randomUUID().replaceAll('-', '') + '_'
  const archive = (table: string, where: string) => {
    const rows = `SELECT rowid AS orig_rowid,* FROM ${table} WHERE ${where}`
    if (!db.get(`SELECT 1 FROM ${table} WHERE ${where} LIMIT 1`)) return 0
    db.exec(`CREATE TABLE ${prefix}${table} AS ${rows}`)
    if (db.get(`${rows} EXCEPT SELECT * FROM ${prefix}${table} LIMIT 1`))
      throw new Error('归档核对失败，已取消修复')
    return Number(db.get(`SELECT count(*) n FROM ${prefix}${table}`)?.n)
  }
  const claims = archive('claim', `${missingPassage} AND ${missingRun}`)
  const reading = archive('reading_state', `(${missingSource}) OR (${missingPassage})`)
  const candidates = archive('discovery_candidate', missingSource)
  // 只接受已知的外键组合。仅丢失一端的知识点可能仍有有效证据。
  const expected = (table: string, parent: string) =>
    violations.filter((v) => v.table === table && v.parent === parent).length
  const positions = expected('reading_state', 'source') + expected('reading_state', 'passage')
  if (
    expected('claim', 'passage') !== claims ||
    expected('claim', 'extraction_run') !== claims ||
    expected('discovery_candidate', 'source') !== candidates ||
    claims * 2 + candidates + positions !== violations.length ||
    db.get(
      `SELECT 1 FROM reading_state WHERE (${missingSource}) AND passage_id IS NOT NULL AND NOT (${missingPassage})`,
    )
  )
    throw new Error(unsupported)

  if (claims) {
    guardReferences(db, prefix + 'claim')
    if (db.ftsAvailable) archive('claim_fts', `claim_id IN (SELECT id FROM ${prefix}claim)`)
  }
  const change = (sql: string, n: number) => {
    if (db.run(sql).changes !== n) throw new Error(unsupported)
  }
  if (candidates)
    change(`UPDATE discovery_candidate SET source_id=NULL WHERE ${missingSource}`, candidates)
  if (reading) {
    const lost = expected('reading_state', 'source')
    change(`DELETE FROM reading_state WHERE ${missingSource}`, lost)
    change(`UPDATE reading_state SET passage_id=NULL WHERE ${missingPassage}`, reading - lost)
  }
  if (claims) change(`DELETE FROM claim WHERE rowid IN (SELECT orig_rowid FROM ${prefix}claim)`, claims)
  return claims
}

/** 调用方须已完成快照并在同一写事务内校验版本。任何失败由事务整体回滚。 */
export function repairInTransaction(db: Db, d: Diagnosis): number {
  if (d.unsafe) throw new Error('数据库存在未识别的完整性异常，已停止自动修复')
  if (
    db.get(`SELECT 1 FROM sqlite_master WHERE type='trigger'
    AND tbl_name IN ('claim','reading_state','discovery_candidate')
    AND name NOT IN ('claim_ai','claim_ad','claim_au')`)
  )
    throw new Error(unsupported)
  if (d.triggers || d.resync.length) db.applyFtsSchema()
  for (const table of d.rebuild) {
    const index = table + '_fts'
    if (d.resync.includes(table)) {
      db.exec(`DELETE FROM ${index};
        INSERT INTO ${index}(${table}_id,search_text) SELECT id,search_text FROM ${table}`)
    }
    db.exec(`INSERT INTO ${index}(${index}) VALUES('rebuild')`)
  }
  const claims = repairLinks(db, d.violations)
  if (db.ftsAvailable) {
    for (const t of indexed) db.exec(`INSERT INTO ${t}_fts(${t}_fts) VALUES('integrity-check')`)
  }
  if (!healthy(diagnose(db.raw, true))) throw new Error('修复后复检未通过，已回滚')
  return claims
}
