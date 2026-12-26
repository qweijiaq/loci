import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { createBackup, pruneBackups, restoreBackup } from '../src/main/backup.js'

const dirs: string[] = []

async function setup(): Promise<{ home: string; db: Db; raw: string }> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-backup-test-'))
  dirs.push(home)
  const raw = path.join(home, 'raw', 'note.md')
  await fs.mkdir(path.dirname(raw), { recursive: true })
  await fs.writeFile(raw, '# 备份原文\n\n内容', 'utf8')
  const db = openDb(path.join(home, 'kg.db'))
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
     VALUES ('s1','paste://backup','markdown','备份资料',?, 'h-backup', ?, 'ready', ?)`,
    now,
    raw,
    now,
  )
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES ('p1','s1',0,'备份原文','备份 原文',0,4,?)`,
    now,
  )
  return { home, db, raw }
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('backup and restore', () => {
  it('packs the database and raw files', async () => {
    const { home, db } = await setup()
    const output = path.join(home, 'backup.zip')
    const result = await createBackup(db, home, output)

    expect(result.manifest.sources).toBe(1)
    expect(result.manifest.rawFiles).toBe(1)
    const zip = await JSZip.loadAsync(await fs.readFile(output))
    expect(zip.file('kg.db')).toBeTruthy()
    expect(zip.file('raw/note.md')).toBeTruthy()
    expect(zip.file('manifest.json')).toBeTruthy()
    db.close()
  })

  it('keeps only the newest auto backups', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-backup-prune-'))
    dirs.push(home)
    for (const day of ['01', '02', '03', '04', '05']) {
      await fs.writeFile(
        path.join(home, `loci-backup-2026-01-${day}.zip`),
        'x',
        'utf8',
      )
    }
    const removed = await pruneBackups(home, 4)
    expect(removed).toHaveLength(1)
    expect(removed[0]).toContain('2026-01-01')
    const left = (await fs.readdir(home)).sort()
    expect(left).toHaveLength(4)
  })

  it('rejects invalid draft keys before changing the library or creating a sidecar', async () => {
    const { home, db } = await setup()
    const output = path.join(home, 'backup.zip')
    await createBackup(db, home, output)
    try {
      await expect(restoreBackup(db, home, output, undefined, undefined, { 'kg.secret': 'not an edit' }))
        .rejects.toThrow('未替换资料库')
      expect(db.get('SELECT id FROM source')).toBeTruthy()
      expect((await fs.readdir(home)).filter(name => name.includes('.bak-') || name.startsWith('.restore-'))).toEqual([])
    } finally { db.close() }
  })

  it('restores sources and rewrites raw paths', async () => {
    const { home, db } = await setup()
    const output = path.join(home, 'backup.zip')
    await createBackup(db, home, output)

    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
       VALUES ('s2','paste://after','text','备份后新增',?, 'h-after', ?, 'raw', ?)`,
      Date.now(),
      path.join(home, 'raw', 'after.md'),
      Date.now(),
    )

    const restored = await restoreBackup(db, home, output)
    const rows = restored.db.all<{ id: string; raw_path: string }>(
      'SELECT id, raw_path FROM source',
    )
    expect(rows.map((row) => row.id)).toEqual(['s1'])
    expect(rows[0]?.raw_path).toBe(path.join(home, 'raw', 'note.md'))
    await expect(fs.stat(rows[0]!.raw_path)).resolves.toBeTruthy()
    restored.db.close()
  })
})
