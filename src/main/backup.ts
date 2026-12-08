import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import JSZip from 'jszip'

import { openDb, type Db } from '../core/db/db.js'

export interface BackupManifest {
  version: 1
  createdAt: number
  sources: number
  rawFiles: number
  dbBytes: number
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
export async function createScheduledBackup(
  db: Db,
  home: string,
  dir: string,
): Promise<BackupResult> {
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
  } catch {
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

async function countSources(db: Db): Promise<number> {
  return db.get<{ n: number }>('SELECT COUNT(*) AS n FROM source')?.n ?? 0
}

/** 把 SQLite 一致快照 + raw 原文打成一个 zip。 */
export async function createBackup(
  db: Db,
  home: string,
  output: string,
): Promise<BackupResult> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-backup-'))
  const tempDb = path.join(tempDir, 'kg.db')
  try {
    db.run('VACUUM INTO ?', tempDb)
    const dbBytes = (await fs.stat(tempDb)).size
    const rawRoot = path.join(home, 'raw')
    const rawFiles = await walkFiles(rawRoot)

    const zip = new JSZip()
    zip.file('kg.db', await fs.readFile(tempDb))
    for (const file of rawFiles) {
      zip.file(file.name, await fs.readFile(file.path))
    }

    const manifest: BackupManifest = {
      version: 1,
      createdAt: Date.now(),
      sources: await countSources(db),
      rawFiles: rawFiles.length,
      dbBytes,
    }
    zip.file('manifest.json', JSON.stringify(manifest, null, 2))

    const content = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    })
    await fs.mkdir(path.dirname(output), { recursive: true })
    await fs.writeFile(output, content)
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
  return !name.includes('..') && !path.isAbsolute(name)
}

/** 用备份替换当前库；调用方负责先停掉后台任务。返回新的 Db。 */
export async function restoreBackup(
  current: Db,
  home: string,
  zipPath: string,
): Promise<{ db: Db; manifest: BackupManifest }> {
  const data = await fs.readFile(zipPath)
  const zip = await JSZip.loadAsync(data)
  const manifest = await readManifest(zip)
  const dbEntry = zip.file('kg.db')
  if (!dbEntry) throw new Error('备份文件里没有 kg.db')

  const stage = await fs.mkdtemp(path.join(home, '.restore-'))
  const stageDb = path.join(stage, 'kg.db')
  await fs.writeFile(stageDb, await dbEntry.async('nodebuffer'))

  // 先验证备份库能打开，再动当前数据。
  const probe = openDb(stageDb)
  try {
    probe.get('SELECT COUNT(*) AS n FROM source')
  } finally {
    probe.close()
  }

  await fs.mkdir(path.join(stage, 'raw'), { recursive: true })
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !name.startsWith('raw/') || !safeEntry(name)) continue
    const relative = name.slice('raw/'.length)
    if (!relative) continue
    const target = path.join(stage, 'raw', relative)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, await entry.async('nodebuffer'))
  }

  const stamp = Date.now()
  const currentDb = path.join(home, 'kg.db')
  const currentRaw = path.join(home, 'raw')
  const backupDb = `${currentDb}.bak-${stamp}`
  const backupRaw = `${currentRaw}.bak-${stamp}`

  current.close()
  try {
    if (await exists(currentDb)) await fs.rename(currentDb, backupDb)
    if (await exists(currentRaw)) await fs.rename(currentRaw, backupRaw)
    await fs.rename(stageDb, currentDb)
    await fs.rename(path.join(stage, 'raw'), currentRaw)
  } catch (error) {
    // 尽量回滚，避免恢复失败后连原库都没有。
    await fs.rm(currentDb, { force: true }).catch(() => {})
    await fs.rm(currentRaw, { recursive: true, force: true }).catch(() => {})
    if (await exists(backupDb)) await fs.rename(backupDb, currentDb).catch(() => {})
    if (await exists(backupRaw)) await fs.rename(backupRaw, currentRaw).catch(() => {})
    throw error
  } finally {
    await fs.rm(`${currentDb}-wal`, { force: true }).catch(() => {})
    await fs.rm(`${currentDb}-shm`, { force: true }).catch(() => {})
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {})
  }

  const db = openDb(currentDb)
  // 换机器恢复时，数据库里的绝对 raw_path 可能还是旧机器路径。
  const rows = db.all<{ id: string; raw_path: string }>('SELECT id, raw_path FROM source')
  for (const row of rows) {
    const name = path.basename(row.raw_path || '')
    if (!name) continue
    const next = path.join(currentRaw, name)
    if (await exists(next)) db.run('UPDATE source SET raw_path = ? WHERE id = ?', next, row.id)
  }

  return { db, manifest }
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}
