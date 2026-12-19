import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { findSchemaFile } from '../util/paths.js'

export type SqlValue = string | number | bigint | null | Uint8Array

/** node:sqlite 只接受 null / number / bigint / string / Uint8Array。 */
export function bindValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint' || typeof value === 'string') return value
  if (value instanceof Uint8Array) return value
  if (value instanceof Date) return value.getTime()
  return JSON.stringify(value)
}

export class Db {
  readonly raw: DatabaseSync
  readonly ftsAvailable: boolean

  constructor(file: string, options: { fts?: boolean } = {}) {
    this.raw = new DatabaseSync(file)
    this.raw.exec('PRAGMA journal_mode = WAL;')
    this.raw.exec('PRAGMA foreign_keys = ON;')
    this.raw.exec('PRAGMA synchronous = NORMAL;')
    this.raw.exec('PRAGMA busy_timeout = 5000;')
    this.prepareDerivedTables()
    this.applySchema()
    this.migrate()
    this.ftsAvailable = this.probeFts()
    if (this.ftsAvailable && options.fts !== false) this.applyFtsSchema()
  }

  /** 派生表结构变化时先删掉重建，避免旧列挡住新索引。 */
  private prepareDerivedTables(): void {
    const unitColumns = this.all<{ name: string }>('PRAGMA table_info(knowledge_unit)').map(
      (row) => row.name,
    )
    if (unitColumns.length > 0 && !unitColumns.includes('topic_id')) {
      this.raw.exec('DROP TABLE IF EXISTS knowledge_unit_claim;')
      this.raw.exec('DROP TABLE IF EXISTS knowledge_unit;')
    }
  }

  private applySchema(): void {
    const file = findSchemaFile('schema.sql')
    if (!file) throw new Error('找不到 db/schema.sql')
    const sql = fs
      .readFileSync(file, 'utf8')
      .replace(/CREATE UNIQUE INDEX(?!\s+IF NOT EXISTS)/g, 'CREATE UNIQUE INDEX IF NOT EXISTS')
      .replace(/CREATE INDEX(?!\s+IF NOT EXISTS)/g, 'CREATE INDEX IF NOT EXISTS')
      .replace(/CREATE TABLE(?!\s+IF NOT EXISTS)/g, 'CREATE TABLE IF NOT EXISTS')
      .replace(/CREATE VIEW(?!\s+IF NOT EXISTS)/g, 'CREATE VIEW IF NOT EXISTS')
    this.raw.exec(sql)
  }

  /** 轻量迁移：只加列，不动已有数据。 */
  private migrate(): void {
    const columns = this.all<{ name: string }>('PRAGMA table_info(source)').map((row) => row.name)
    const add = (name: string, type: string) => {
      if (columns.includes(name)) return
      try {
        this.raw.exec(`ALTER TABLE source ADD COLUMN ${name} ${type}`)
      } catch {
        /* 已经加过了 */
      }
    }
    for (const [name, type] of [
      ['title_zh', 'TEXT'],
      ['summary_zh', 'TEXT'],
      ['translated_at', 'INTEGER'],
      ['translate_model', 'TEXT'],
      ['translate_attempts', 'INTEGER NOT NULL DEFAULT 0'],
      ['translate_error', 'TEXT'],
      ['transcript_clean', 'TEXT'],
      ['transcript_clean_at', 'INTEGER'],
      ['body_override', 'TEXT'],
      ['body_edited_at', 'INTEGER'],
      ['digest_edited_at', 'INTEGER'],
      ['report_edited_at', 'INTEGER'],
    ] as const) {
      if (columns.includes(name)) continue
      try {
        this.raw.exec(`ALTER TABLE source ADD COLUMN ${name} ${type}`)
      } catch {
        /* ignore */
      }
    }
    const claimColumns = this.all<{ name: string }>('PRAGMA table_info(claim)').map((row) => row.name)
    if (!claimColumns.includes('evidence')) {
      try {
        this.raw.exec('ALTER TABLE claim ADD COLUMN evidence TEXT')
      } catch {
        /* ignore */
      }
    }
    if (!claimColumns.includes('embedding_model')) {
      try {
        this.raw.exec('ALTER TABLE claim ADD COLUMN embedding_model TEXT')
      } catch {
        /* ignore */
      }
    }
    if (!claimColumns.includes('embedding_at')) {
      try {
        this.raw.exec('ALTER TABLE claim ADD COLUMN embedding_at INTEGER')
      } catch {
        /* ignore */
      }
    }
    const discoveryColumns = this.all<{ name: string }>(
      'PRAGMA table_info(discovery_candidate)',
    ).map((row) => row.name)
    if (discoveryColumns.length > 0) {
      if (!discoveryColumns.includes('ignored')) {
        try {
          this.raw.exec(
            'ALTER TABLE discovery_candidate ADD COLUMN ignored INTEGER NOT NULL DEFAULT 0',
          )
        } catch {
          /* ignore */
        }
      }
      if (!discoveryColumns.includes('title_zh')) {
        try {
          this.raw.exec('ALTER TABLE discovery_candidate ADD COLUMN title_zh TEXT')
        } catch {
          /* ignore */
        }
      }
      if (!discoveryColumns.includes('summary_zh')) {
        try {
          this.raw.exec('ALTER TABLE discovery_candidate ADD COLUMN summary_zh TEXT')
        } catch {
          /* ignore */
        }
      }
    }
    add('summary', 'TEXT')
    add('takeaways', 'TEXT')
    add('summary_model', 'TEXT')
    add('status', "TEXT NOT NULL DEFAULT 'raw'")
    add('status_error', 'TEXT')
    add('digest', 'TEXT')
    add('digest_model', 'TEXT')
    add('digest_version', 'TEXT')
    add('processed_at', 'INTEGER')
    add('opened_at', 'INTEGER')
    add('removed_at', 'INTEGER')
    add('report', 'TEXT')
    add('report_model', 'TEXT')
    add('report_version', 'TEXT')
    add('report_generated_at', 'INTEGER')
    add('report_error', 'TEXT')
  }

  private applyFtsSchema(): void {
    const file = findSchemaFile('schema-fts.sql')
    if (!file) return
    try {
      this.raw.exec(fs.readFileSync(file, 'utf8'))
    } catch {
      // 已存在或当前构建不支持 FTS5：静默降级到 LIKE 检索
    }
  }

  private probeFts(): boolean {
    try {
      this.raw.exec('CREATE VIRTUAL TABLE IF NOT EXISTS __fts_probe USING fts5(x);')
      this.raw.exec('DROP TABLE IF EXISTS __fts_probe;')
      return true
    } catch {
      return false
    }
  }

  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
    const stmt = this.raw.prepare(sql)
    return stmt.all(...params.map(bindValue)) as T[]
  }

  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
    const stmt = this.raw.prepare(sql)
    return stmt.get(...params.map(bindValue)) as T | undefined
  }

  run(sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number } {
    const stmt = this.raw.prepare(sql)
    const result = stmt.run(...params.map(bindValue))
    return {
      changes: Number(result.changes ?? 0),
      lastInsertRowid: Number(result.lastInsertRowid ?? 0),
    }
  }

  exec(sql: string): void {
    this.raw.exec(sql)
  }

  private depth=0

  tx<T>(fn: () => T): T {
    const nested = this.depth > 0
    this.raw.exec(nested ? 'SAVEPOINT nested_write' : 'BEGIN IMMEDIATE')
    try {
      this.depth++
      const value = fn()
      this.raw.exec(nested ? 'RELEASE nested_write' : 'COMMIT')
      return value
    } catch (error) {
      try {
        this.raw.exec(nested ? 'ROLLBACK TO nested_write; RELEASE nested_write' : 'ROLLBACK')
      } catch {
        /* ignore */
      }
      throw error
    } finally { this.depth-- }
  }

  close(): void {
    this.raw.close()
  }
}

export function openDb(file: string): Db {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  return new Db(file)
}
