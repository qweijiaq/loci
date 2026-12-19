import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { restoreSource, softDeleteResource } from '../src/core/pipeline/soft-delete.js'
import { itemDetail } from '../src/core/query/inbox.js'
import { todayOverview, topicGraph } from '../src/core/query/read.js'
import { listNotes } from '../src/core/query/threads.js'
import { loadStarterPack } from '../src/core/starter-pack.js'

const dirs: string[] = []
let db: Db

beforeEach(async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-firstrun-'))
  dirs.push(home)
  process.env.KG_HOME = home
  db = openDb(path.join(home, 'kg.db'))
})

afterEach(async () => {
  db.close()
  delete process.env.KG_HOME
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('first-run 5-minute core flow', () => {
  it('supports empty state -> raw Day 0 capture -> starter pack -> delete/restore consistency', async () => {
    // 1. Fresh DB starts cleanly with 0 sources
    const empty = todayOverview(db)
    expect(empty.totalSources).toBe(0)
    expect(empty.readings).toHaveLength(0)
    expect(empty.continueReading).toHaveLength(0)

    // 2. Saving a first undigested item without AI model surfaces immediately on Today
    const now = Date.now()
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
       VALUES ('first_raw', 'paste://first-raw', 'text', '第一篇未消化笔记', ?, 'h-raw', 'paste://first-raw', 'pending', ?)`,
      now,
      now,
    )
    const afterFirst = todayOverview(db)
    expect(afterFirst.totalSources).toBe(1)
    expect(afterFirst.continueReading.map((r) => r.sourceId)).toContain('first_raw')

    // 3. Loading starter pack works idempotently and populates reader, citation anchor, graph, and notes
    const pack1 = loadStarterPack(db)
    expect(pack1.added).toBe(3)
    const pack2 = loadStarterPack(db)
    expect(pack2.added).toBe(0)

    const withStarter = todayOverview(db)
    expect(withStarter.totalSources).toBe(4)
    expect(withStarter.readings.length).toBeGreaterThan(0)

    const detail = itemDetail(db, 'starter_team_standards', true)
    expect(detail.item).not.toBeNull()
    expect(detail.passages.length).toBeGreaterThan(0)
    expect(detail.claims.length).toBeGreaterThan(0)
    expect(detail.report).not.toBeNull()
    const passageIds = new Set(detail.passages.map((p) => p.id))
    for (const claim of detail.claims) {
      expect(passageIds.has(claim.passageId)).toBe(true)
    }

    const graph = topicGraph(db)
    expect(graph.nodes.some((n) => n.conceptId === 'starter_concept_standards')).toBe(true)
    expect(graph.nodes.some((n) => n.conceptId === 'starter_concept_reading')).toBe(true)

    const notes = listNotes(db)
    expect(notes.some((n) => n.id === 'starter_note_1')).toBe(true)

    // 4. Soft delete & restore keeps totalSources consistent
    await softDeleteResource(db, 'starter_product_tradeoffs')
    expect(todayOverview(db).totalSources).toBe(3)
    restoreSource(db, 'starter_product_tradeoffs')
    expect(todayOverview(db).totalSources).toBe(4)
  })
})
