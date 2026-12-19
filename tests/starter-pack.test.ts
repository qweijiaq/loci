import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { loadStarterPack } from '../src/core/starter-pack.js'
import { todayOverview } from '../src/core/query/read.js'

const dirs: string[] = []
let db: Db

beforeEach(async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-starter-'))
  dirs.push(home)
  process.env.KG_HOME = home
  db = openDb(path.join(home, 'kg.db'))
})

afterEach(async () => {
  db.close()
  delete process.env.KG_HOME
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('starter pack & day 0 fallback', () => {
  it('loads 3 interconnected sample sources idempotently', () => {
    const first = loadStarterPack(db)
    expect(first.added).toBe(3)
    expect(first.total).toBe(3)
    expect(first.firstSourceId).toBe('starter_team_standards')

    expect(db.all("SELECT id FROM source WHERE kind = 'text'")).toHaveLength(3)

    const second = loadStarterPack(db)
    expect(second.added).toBe(0)

    const overview = todayOverview(db)
    expect(overview.totalSources).toBe(3)
    expect(overview.readings.length).toBeGreaterThan(0)
  })

  it('rolls back a failed sample import and allows a clean retry', () => {
    db.run("CREATE TRIGGER fail_insert BEFORE INSERT ON passage BEGIN SELECT RAISE(ABORT, 'write failed'); END")
    expect(() => loadStarterPack(db)).toThrow('write failed')
    expect(todayOverview(db).totalSources).toBe(0)
    db.run('DROP TRIGGER fail_insert')
    expect(loadStarterPack(db).added).toBe(3)
  })

  it('surfaces the first undigested saved item in continueReading on Day 0', () => {
    const now = Date.now()
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
       VALUES ('raw_1', 'paste://first-note', 'text', '第一篇未消化笔记', ?, 'h1', 'paste://first-note', 'pending', ?)`,
      now,
      now,
    )

    const overview = todayOverview(db)
    expect(overview.totalSources).toBe(1)
    expect(overview.readings).toHaveLength(0)
    expect(overview.continueReading.length).toBe(1)
    expect(overview.continueReading[0]!.sourceId).toBe('raw_1')
  })
})
