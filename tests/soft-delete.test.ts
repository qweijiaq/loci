import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { retrieve } from '../src/core/query/ask.js'
import { claimById, graphStats, listClaims, searchMaterials } from '../src/core/query/read.js'
import { outlineArticle } from '../src/core/writing/article.js'
import { listInbox } from '../src/core/query/inbox.js'
import {
  listDeleted,
  purgeExpiredDeleted,
  restoreSource,
  softDeleteResource,
} from '../src/core/pipeline/soft-delete.js'

const dirs: string[] = []
let db: Db
let raw: string

beforeEach(async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-softdel-'))
  dirs.push(home)
  process.env.KG_HOME = home
  raw = path.join(home, 'raw', 'note.md')
  await fs.mkdir(path.dirname(raw), { recursive: true })
  await fs.writeFile(raw, '# 标题\n\n正文内容', 'utf8')

  db = openDb(path.join(home, 'kg.db'))
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
     VALUES ('s1','paste://note','markdown','标题',?,?,?,'ready',?)`,
    now,
    'hash',
    raw,
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
     VALUES ('r1','s1','extract','mock','mock','extract@v2','local','ok',?)`,
    now,
  )
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES ('p1','s1',0,'正文内容','正文 内容',0,4,?)`,
    now,
  )
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
       kind, confidence, salience, derivation_depth, fingerprint, created_at)
     VALUES ('c1','p1','r1','正文内容',0,4,'正文内容','正文 内容','fact',0.9,0.9,0,'fp1',?)`,
    now,
  )
})

afterEach(async () => {
  db.close()
  delete process.env.KG_HOME
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('soft delete', () => {
  it('excludes removed evidence from both material search paths and brings it back on restore', () => {
    const ids = () => searchMaterials(db, '正文内容').map(item => item.claimId)
    expect(ids()).toEqual(['c1'])
    softDeleteResource(db, 's1')
    expect(ids()).toEqual([])
    const fallback: Db = Object.create(db, { ftsAvailable: { value: false } })
    expect(searchMaterials(fallback, '正文内容')).toEqual([])
    expect(claimById(db, 'c1')).toBeNull()
    expect(listClaims(db)).toEqual([])
    expect(graphStats(db).sources).toBe(0)
    restoreSource(db, 's1')
    expect(ids()).toEqual(['c1'])
    expect(searchMaterials(fallback, '正文内容').map(item => item.claimId)).toEqual(['c1'])
    expect(claimById(db, 'c1')?.sourceId).toBe('s1')
    expect(listClaims(db)).toHaveLength(1)
    expect(graphStats(db).sources).toBe(1)
  })

  it('never retrieves removed claims for an answer, scope fallback or comparison', () => {
    expect(retrieve(db, '正文内容').map(item => item.claimId)).toEqual(['c1'])
    softDeleteResource(db, 's1')
    expect(retrieve(db, '正文内容')).toEqual([])
    expect(retrieve(db, '不相关', {sourceId: 's1'})).toEqual([])
    expect(retrieve(db, '对比', {sourceIds: ['s1', 'unavailable']})).toEqual([])
    restoreSource(db, 's1')
    expect(retrieve(db, '正文内容').map(item => item.claimId)).toEqual(['c1'])
  })

  it('rejects stale writing sources before sending their text to a model', async () => {
    const generateJson = vi.fn(async () => { throw new Error('must not run') })
    softDeleteResource(db, 's1')
    await expect(outlineArticle(db, ['s1'], '', {
      runtime: { connections: [] }, modelRef: 'offline', generateJson,
    })).rejects.toThrow(/移走|不存在/)
    expect(generateJson).not.toHaveBeenCalled()
  })

  it('hides the source from the library but keeps the rows and the raw file', async () => {
    await softDeleteResource(db, 's1')
    expect(db.get<{ removed_at: number | null }>('SELECT removed_at FROM source WHERE id = ?', 's1')?.removed_at).toBeGreaterThan(0)
    expect(listInbox(db, { limit: 10 }).map((item) => item.id)).not.toContain('s1')
    expect(listDeleted(db).map((item) => item.id)).toEqual(['s1'])
    await expect(fs.stat(raw)).resolves.toBeTruthy()
  })

  it('restores a softly deleted source into the library', async () => {
    await softDeleteResource(db, 's1')
    expect(restoreSource(db, 's1')).toBe(true)
    expect(listInbox(db, { limit: 10 }).map((item) => item.id)).toContain('s1')
    expect(listDeleted(db)).toHaveLength(0)
  })

  it('purges tombstoned sources with their evidence rows and raw file', async () => {
    await softDeleteResource(db, 's1')
    const purged = purgeExpiredDeleted(db, Date.now() + 31 * 24 * 3600_000)
    expect(purged).toEqual(['s1'])
    expect(db.get('SELECT 1 FROM source WHERE id = ?', 's1')).toBeUndefined()
    expect(db.get('SELECT 1 FROM claim WHERE id = ?', 'c1')).toBeUndefined()
    // The database transaction is synchronous, but file removal runs afterwards.
    await vi.waitFor(async () => {
      await expect(fs.stat(raw)).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  it('keeps tombstones inside the retention window on purge', async () => {
    await softDeleteResource(db, 's1')
    expect(purgeExpiredDeleted(db, Date.now() + 2 * 24 * 3600_000)).toEqual([])
    expect(db.get('SELECT 1 FROM source WHERE id = ?', 's1')).toBeDefined()
  })

  it('ignores unknown or not-deleted ids on restore', () => {
    expect(restoreSource(db, 'nope')).toBe(false)
    expect(restoreSource(db, 's1')).toBe(false)
  })
})

it('清退时保留其他资料正在使用的同一份原文', async () => {
  db.run(`INSERT INTO source (id,uri,kind,fetched_at,content_hash,raw_path,created_at)
          VALUES('second','paste://second','markdown',1,'hash',?,1)`, raw)
  softDeleteResource(db, 's1')
  const remove = vi.spyOn(fs, 'unlink')
  try {
    purgeExpiredDeleted(db, Date.now() + 31 * 24 * 3600_000)
    expect(remove).not.toHaveBeenCalledWith(raw)
  } finally {
    remove.mockRestore()
  }
  await expect(fs.readFile(raw, 'utf8')).resolves.toContain('正文')
})
