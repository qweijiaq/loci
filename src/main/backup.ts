import { createHash, randomUUID } from 'node:crypto'
import sqlite, { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import JSZip from 'jszip'

import { openDb, type Db } from '../core/db/db.js'
import { diagnose, healthy, repairInTransaction, type Diagnosis } from '../core/db/integrity.js'
import type { RepairReport } from '../shared/desk.js'

export interface BackupManifest {
  needsRepair?: boolean
  version: 1
  createdAt: number
  sources: number
  rawFiles: number
  dbBytes: number
  checksums?: Record<string, string>
  drafts?: number
  notes?: number
}

export interface BackupResult {
  manifest: BackupManifest
  path: string
}

export function defaultBackupDir(): string {
  const next = path.join(os.homedir(), 'Documents', 'Loci Backups')
  const legacy = path.join(os.homedir(), 'Documents', 'Second Brain Backups')
  // 改名后如果用户旧备份目录还在，继续用它，避免旧备份“失联”。
  if (!fsSync.existsSync(next) && fsSync.existsSync(legacy)) return legacy
  return next
}

function backupFilename(now = new Date()): string {
  return `loci-backup-${now.toISOString().slice(0, 10)}.zip`
}

/** 自动备份：固定文件名，避免同一天生成多份。 */
export async function createScheduledBackup(db: Db, home: string, dir: string): Promise<BackupResult> {
  await fs.mkdir(dir, { recursive: true })
  return createBackup(db, home, path.join(dir, backupFilename()))
}

/** 只保留最近的 keep 份自动备份，返回删除的文件。 */
export async function pruneBackups(dir: string, keep = 4): Promise<string[]> {
  let entries: string[]
  try {
    entries = (await fs.readdir(dir)).filter(
      (name) => name.startsWith('loci-backup-') && name.endsWith('.zip'),
    )
  } catch {
    return []
  }
  entries.sort((a, b) => b.localeCompare(a))
  const removed: string[] = []
  for (const name of entries.slice(keep)) {
    const target = path.join(dir, name)
    try {
      await fs.rm(target, { force: true })
      removed.push(target)
    } catch {
      /* ignore */
    }
  }
  return removed
}

async function walkFiles(dir: string, prefix = 'raw'): Promise<Array<{ name: string; path: string }>> {
  const out: Array<{ name: string; path: string }> = []
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await walkFiles(full, `${prefix}/${entry.name}`)))
    } else if (entry.isFile()) {
      out.push({ name: `${prefix}/${entry.name}`, path: full })
    }
  }
  return out
}

function countsOf(raw: DatabaseSync) {
  const count = (name: string) => Number(raw.prepare('SELECT count(*) n FROM ' + name).get()?.n)
  return {
    sources: count('source'),
    notes: count('note'),
    drafts: raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='writing_draft'").get()
      ? count('writing_draft')
      : 0,
  }
}

const active = new WeakMap<Db, Promise<RepairReport>>()
const reports = new WeakMap<Db, RepairReport>()
export function pendingRepair(db: Db) {
  return active.get(db)
}

export function lastRepair(db: Db): RepairReport | null {
  return reports.get(db) ?? null
}

// SQLite 的 data_version 只跟踪其他连接；本连接另看写入计数和 DDL 版本。
function revision(db: Db) {
  return JSON.stringify([
    db.get('PRAGMA data_version'),
    db.get('PRAGMA schema_version'),
    db.get('SELECT total_changes()'),
  ])
}

async function checkAndRepair(db: Db, home: string, destination: string): Promise<RepairReport> {
  const report: RepairReport = { status: 'blocked', broken: 0, archivedClaims: 0, indexes: 0 }
  try {
    const initial = revision(db)
    let diagnosis: Diagnosis | undefined
    try {
      diagnosis = diagnose(db.raw)
      report.broken = diagnosis.violations.length
      report.indexes = diagnosis.rebuild.length
      report.upgraded = db.requiresLegacyRebuild()
      if (healthy(diagnosis) && !report.upgraded) {
        if (db.needsUpgrade) db.finishUpgrade(() => {})
        return { ...report, status: 'healthy' }
      }
    } catch {
      diagnosis = undefined
      // 不完整的诊断只能保全快照，不能推测修复方案。
    }
    const snapshot = await writeSnapshot(db, home, path.join(destination, 'repair-backups'), true)
    report.backup = snapshot.path
    if (!diagnosis) throw new Error('资料库检查未完成，已保留原数据')
    const plan = diagnosis
    report.archivedClaims = db.finishUpgrade(
      () => repairInTransaction(db, plan),
      () => {
        if (initial !== revision(db)) throw new Error('备份期间资料库发生变化，请稍后重新检查')
      },
    )
    report.status = 'repaired'
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    console.error('[library] maintenance stopped', detail)
    if (!report.backup) {
      report.error = '修复前备份失败，资料未改动。请检查磁盘空间和资料库目录的写入权限，再重新检查。'
    } else {
      report.error = /^[一-龥]/.test(detail) ? detail : '修复未完成，已回滚改动。请保留备份并人工核对。'
    }
  }
  return report
}

export function maintainLibrary(db: Db, home: string, destination = home): Promise<RepairReport> {
  const pending = active.get(db)
  if (pending) return pending
  const task = checkAndRepair(db, home, destination)
    .then((report) => {
      if (report.status !== 'healthy') reports.set(db, report)
      else if (reports.get(db)?.status === 'blocked') reports.delete(db)
      return report
    })
    .finally(() => active.delete(db))
  active.set(db, task)
  return task
}

function validateLibrary(raw: DatabaseSync) {
  if (!healthy(diagnose(raw))) throw new Error('资料库完整性检查失败')
  return countsOf(raw)
}

export function libraryHealth(db: Db, repair = lastRepair(db)) {
  const { drafts } = countsOf(db.raw)
  const broken = db.all('PRAGMA foreign_key_check').length
  const files = db.all<{ raw_path: string }>(
    "SELECT raw_path FROM source WHERE removed_at IS NULL AND raw_path IS NOT NULL AND raw_path<>'' AND uri NOT LIKE 'starter:%' AND uri NOT LIKE 'synthesis:%'",
  )
  return {
    integrity: repair?.status === 'blocked' || broken ? '待处理' : '正常',
    missing: files.filter((f) => !fsSync.existsSync(f.raw_path)).length,
    broken,
    drafts,
    tasks: db.get<{ n: number }>('SELECT count(*) n FROM capture_task')!.n,
  }
}

async function readBackup(file: string) {
  const data = await fs.readFile(file)
  const zip = await JSZip.loadAsync(data, { checkCRC32: true })
  const manifest = await readManifest(zip)
  const entries = Object.entries(zip.files).filter(([n, e]) => !e.dir && n.startsWith('raw/'))
  if (entries.some(([name]) => !safeEntry(name)) || manifest.rawFiles !== entries.length)
    throw new Error('备份原文件清单不一致')
  const bytes = await zip.file('kg.db')?.async('nodebuffer')
  if (!bytes || bytes.length !== manifest.dbBytes) throw new Error('数据库文件不完整')
  if (manifest.checksums) {
    for (const name of ['kg.db', ...entries.map(([name]) => name)]) {
      const content = name === 'kg.db' ? bytes : await zip.file(name)!.async('nodebuffer')
      if (createHash('sha256').update(content).digest('hex') !== manifest.checksums[name])
        throw new Error('备份文件校验失败')
    }
  }
  return { data, zip, manifest, bytes }
}

/** 执行预检时不接触当前库。 */
export async function inspectBackup(file: string) {
  const { data, zip, manifest, bytes } = await readBackup(file)
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'loci-check-'))
  try {
    const dbFile = path.join(tmp, 'kg.db')
    await fs.writeFile(dbFile, bytes)
    const probe = new DatabaseSync(dbFile, { readOnly: true })
    try {
      const check = diagnose(probe)
      if (check.unsafe) throw new Error('备份完整性异常，无法安全恢复')
      const counts = countsOf(probe)
      if (counts.sources !== manifest.sources) throw new Error('资料数量与备份清单不符')
      return {
        manifest: { ...manifest, ...counts, needsRepair: !healthy(check) },
        zip,
        bytes,
        digest: createHash('sha256').update(data).digest('hex'),
      }
    } finally {
      probe.close()
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

/** 把 SQLite 一致快照 + raw 原文打成一个 zip。 */
export async function createBackup(db: Db, home: string, output: string): Promise<BackupResult> {
  const report = await maintainLibrary(db, home)
  if (report.status === 'blocked') throw new Error(report.error)
  return writeSnapshot(db, home, output)
}

// 修复前保留异常、任务和暂停状态。原始快照不能用“健康库”标准过滤。
async function writeSnapshot(
  db: Db,
  home: string,
  output: string,
  recovery = false,
): Promise<BackupResult> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-backup-'))
  const tempDb = path.join(tempDir, 'kg.db')
  try {
    if (recovery && sqlite.backup) await sqlite.backup(db.raw, tempDb, { rate: 512 })
    else db.run('VACUUM INTO ?', tempDb)
    const snapshot = new DatabaseSync(tempDb)
    const counts = (() => {
      try {
        if (recovery) return countsOf(snapshot)
        // 不从备份重放文件或网络任务。
        snapshot.exec("DELETE FROM capture_task; DELETE FROM workspace_pref WHERE key='paused'; VACUUM")
        return validateLibrary(snapshot)
      } finally {
        snapshot.close()
      }
    })()
    const dbBytes = (await fs.stat(tempDb)).size
    const rawRoot = path.join(home, 'raw')
    const rawFiles = await walkFiles(rawRoot)

    const zip = new JSZip()
    const checksums: Record<string, string> = {}
    for (const file of [{ name: 'kg.db', path: tempDb }, ...rawFiles]) {
      const bytes = await fs.readFile(file.path)
      checksums[file.name] = createHash('sha256').update(bytes).digest('hex')
      zip.file(file.name, bytes)
    }

    const manifest: BackupManifest = {
      version: 1,
      createdAt: Date.now(),
      checksums,
      ...counts,
      rawFiles: rawFiles.length,
      dbBytes,
    }
    zip.file('manifest.json', JSON.stringify(manifest, null, 2))

    if (recovery) {
      // 检查相同快照时复用原文件。损坏的历史备份也不覆盖，另存新文件。
      const key = createHash('sha256').update(JSON.stringify(checksums)).digest('hex')
      const base = path.join(output, `loci-before-repair-${key}`)
      output = base + '.zip'
      if (fsSync.existsSync(output)) {
        const old = await readBackup(output).catch(() => null)
        if (old && JSON.stringify(old.manifest.checksums) === JSON.stringify(checksums))
          return { manifest: old.manifest, path: output }
        output = base + '-' + randomUUID() + '.zip'
      }
    }
    const content = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: recovery ? 1 : 6 },
    })
    await fs.mkdir(path.dirname(output), { recursive: true, mode: 0o700 })
    await JSZip.loadAsync(content, { checkCRC32: true })
    const partial = output + '.' + randomUUID() + '.partial'
    try {
      await fs.writeFile(partial, content, { flag: 'wx', mode: 0o600, flush: true })
      if (recovery && !(await fs.readFile(partial)).equals(content))
        throw new Error('修复前备份回读校验失败')
      if (recovery) await fs.link(partial, output)
      else await fs.rename(partial, output)
    } finally {
      await fs.rm(partial, { force: true })
    }
    return { manifest, path: output }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
}

async function readManifest(zip: JSZip): Promise<BackupManifest> {
  const entry = zip.file('manifest.json')
  if (!entry) throw new Error('备份文件缺少 manifest.json')
  const parsed = JSON.parse(await entry.async('string')) as Partial<BackupManifest>
  if (parsed.version !== 1) throw new Error('不支持的备份版本')
  return parsed as BackupManifest
}

function safeEntry(name: string): boolean {
  return !name.split('/').includes('..') && !name.includes('\\') && !path.isAbsolute(name)
}

/** 用备份替换当前库；调用方负责先停掉后台任务。返回新的 Db。 */
export async function restoreBackup(
  current: Db,
  home: string,
  zipPath: string,
  expectedDigest?: string,
  onRollback?: (db: Db) => void,
  drafts: Record<string, string> = {},
): Promise<{ db: Db; manifest: BackupManifest; draftArchive?: string }> {
  if (active.has(current)) throw new Error('正在检查资料库，请稍后再恢复')
  const { zip, manifest, bytes, digest } = await inspectBackup(zipPath)
  if (expectedDigest && digest !== expectedDigest) throw new Error('备份已变更，请重新预览')
  const entries = Object.entries(drafts)
  const stage = await fs.mkdtemp(path.join(home, '.restore-'))
  const stageDb = path.join(stage, 'kg.db')
  const raw = path.join(home, 'raw')
  const file = path.join(home, 'kg.db')
  const suffix = '.bak-' + randomUUID()
  const draftArchive = entries.length ? file + suffix + '.drafts.json' : undefined
  try {
    // Local edits belong to the outgoing library. Keep them alongside its backup, never in the restored DB.
    if (draftArchive) {
      const snapshots = entries.map(([key, value]) => {
        if (!/^kg\.(?:edit\.(?:note|source)\.|writeDraft:)/.test(key) || typeof value !== 'string')
          throw new Error('待保留的编辑内容无效，未替换资料库')
        try { return { key, content: JSON.parse(value) } }
        catch { return { key, content: value } }
      })
      await fs.writeFile(path.join(stage, 'drafts.json'), JSON.stringify(snapshots, null, 2), { mode: 0o600, flag: 'wx', flush: true })
    }
    await fs.writeFile(stageDb, bytes)
    await fs.mkdir(path.join(stage, 'raw'))
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir || !name.startsWith('raw/')) continue
      const dest = path.join(stage, name)
      await fs.mkdir(path.dirname(dest), { recursive: true })
      await fs.writeFile(dest, await entry.async('nodebuffer'))
    }
    const probe = openDb(stageDb, { deferUpgrade: true })
    let report: RepairReport
    try {
      // 只在隔离区修复，快照保存在正式库旁，不能随临时目录删除。
      report = await maintainLibrary(probe, stage, home)
      if (report.status === 'blocked') throw new Error(report.error)
      for (const row of probe.all<{ id: string; raw_path: string }>(
        'SELECT id,raw_path FROM source WHERE raw_path IS NOT NULL',
      )) {
        const relative = row.raw_path.split('/raw/').pop() || ''
        if (!relative || path.isAbsolute(relative) || !safeEntry(relative)) continue
        if (zip.file('raw/' + relative))
          probe.run('UPDATE source SET raw_path=? WHERE id=?', path.join(raw, relative), row.id)
      }
      probe.exec("DELETE FROM capture_task; DELETE FROM workspace_pref WHERE key='paused'")
      validateLibrary(probe.raw)
    } finally {
      probe.close()
    }
    const undo: Array<() => void> = []
    const move = (from: string, to: string) => {
      fsSync.renameSync(from, to)
      undo.unshift(() => fsSync.renameSync(to, from))
    }
    if (active.has(current)) throw new Error('正在检查资料库，请稍后再恢复')
    current.close()
    try {
      for (const name of [file, file + '-wal', file + '-shm', raw])
        if (fsSync.existsSync(name)) move(name, name + suffix)
      if (draftArchive) move(path.join(stage, 'drafts.json'), draftArchive)
      move(stageDb, file)
      move(path.join(stage, 'raw'), raw)
      const db = openDb(file, { deferIndexes: true })
      if (report.status === 'repaired') reports.set(db, report)
      return { db, manifest, draftArchive }
    } catch (error) {
      for (const revert of undo) revert()
      if (onRollback) onRollback(openDb(file, { deferIndexes: true }))
      throw error
    }
  } finally {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {})
  }
}
