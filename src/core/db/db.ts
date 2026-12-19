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

type OpenOptions = { fts?: boolean; deferIndexes?: boolean; deferUpgrade?: boolean }

export class Db {
  private upgradePending = false
  readonly raw: DatabaseSync
  readonly ftsAvailable: boolean

  constructor(file: string, options: OpenOptions = {}) {
    this.raw = new DatabaseSync(file)
    this.raw.exec('PRAGMA journal_mode = WAL;')
    this.raw.exec('PRAGMA foreign_keys = ON;')
    this.raw.exec('PRAGMA synchronous = NORMAL; PRAGMA trusted_schema = ON;')
    this.raw.exec('PRAGMA busy_timeout = 5000;')
    this.requireForeignKeys()
    const existing = this.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source'")
    this.ftsAvailable = this.probeFts()
    this.upgradePending = true
    // 已有资料库由主进程先检查，旧表及触发器在快照完成前不作改动。
    if (existing && options.deferUpgrade) return
    this.finishUpgrade(() => {
      if (this.ftsAvailable && options.fts !== false && !(existing && options.deferIndexes))
        this.applyFtsSchema()
    })
  }

  requiresLegacyRebuild(): boolean {
    if (!this.upgradePending) return false
    const columns = this.all<{ name: string }>('PRAGMA table_info(knowledge_unit)')
    return columns.length > 0 && !columns.some(column => column.name === 'topic_id')
  }

  /** 旧表结构与修复共用事务。失败后保持待升级状态，允许在设置中重试。 */
  finishUpgrade<T>(fn: () => T, beforeUpgrade?: () => void): T {
    const result = this.tx(() => {
      beforeUpgrade?.()
      if (this.upgradePending) {
        if (this.requiresLegacyRebuild())
          this.raw.exec('DROP TABLE IF EXISTS knowledge_unit_claim; DROP TABLE IF EXISTS knowledge_unit;')
        this.applySchema()
        this.migrate()
      }
      return fn()
    })
    this.upgradePending = false
    return result
  }

  get needsUpgrade(): boolean {
    return this.upgradePending
  }

  private applySchema(): void {
    const file = findSchemaFile('schema.sql')
    if (!file) throw new Error('找不到 db/schema.sql')
    const sql = fs
      .readFileSync(file, 'utf8')
      // 连接级 PRAGMA 已在打开时设置，不能在迁移事务中切换日志模式。
      .replace(/^PRAGMA (?:journal_mode|foreign_keys|synchronous|trusted_schema) .*$/gm, '')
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

  applyFtsSchema(): void {
    this.raw.exec(ftsSchema())
  }

  requireForeignKeys(): void {
    if (this.get('PRAGMA foreign_keys')?.foreign_keys !== 1)
      throw new Error('外键保护未开启，已停止写入')
  }

  private probeFts(): boolean {
    try {
      this.raw.exec('CREATE VIRTUAL TABLE IF NOT EXISTS temp.__fts_probe USING fts5(x);')
      this.raw.exec('DROP TABLE IF EXISTS temp.__fts_probe;')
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
    if (!this.depth) this.requireForeignKeys()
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

export function ftsSchema(): string {
  const file = findSchemaFile('schema-fts.sql')
  if (!file) throw new Error('找不到 db/schema-fts.sql')
  return fs.readFileSync(file, 'utf8')
}

export function openDb(file: string, options?: OpenOptions): Db {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  return new Db(file, options)
}
