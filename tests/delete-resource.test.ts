import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { deleteResource } from '../src/core/pipeline/delete-resource.js'

const dirs: string[] = []

async function setup(): Promise<{ db: Db; home: string; raw: string }> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-delete-'))
  dirs.push(home)
  process.env.KG_HOME = home
  const raw = path.join(home, 'raw', 'note.md')
  await fs.mkdir(path.dirname(raw), { recursive: true })
  await fs.writeFile(raw, '# 标题\n\n正文', 'utf8')

  const db = openDb(path.join(home, 'kg.db'))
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
  db.run(
    `INSERT INTO topic (id, name, description, salience, created_at, updated_at)
     VALUES ('t1','测试主题','',0.5,?,?)`,
    now,
    now,
  )
  db.run(`INSERT INTO topic_claim (topic_id, claim_id) VALUES ('t1','c1')`)
  db.run(
    `INSERT INTO knowledge_unit (id, topic_id, concept_id, title, body, sentences, epistemic, kind, salience, source_count, created_at, updated_at)
     VALUES ('u1','t1',NULL,'测试','正文内容','[]','assertion','definition',0.5,1,?,?)`,
    now,
    now,
  )
  db.run(`INSERT INTO knowledge_unit_claim (unit_id, claim_id) VALUES ('u1','c1')`)
  db.run(
    `INSERT INTO qa_thread (id, source_id, title, created_at, updated_at) VALUES ('th1','s1','问题',?,?)`,
    now,
    now,
  )
  db.run(
    `INSERT INTO qa_message (id, thread_id, role, content, citations, created_at)
     VALUES ('m1','th1','user','问题','[]',?)`,
    now,
  )
  return { db, home, raw }
}

afterEach(async () => {
  delete process.env.KG_HOME
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('deleteResource', () => {
  it('removes the source, evidence, digest unit and raw file, but keeps QA history', async () => {
    const { db, raw } = await setup()
    const result = await deleteResource(db, 's1')
    expect(result.ok).toBe(true)

    expect(db.get('SELECT 1 FROM source WHERE id = ?', 's1')).toBeUndefined()
    expect(db.get('SELECT 1 FROM claim WHERE id = ?', 'c1')).toBeUndefined()
    expect(db.get('SELECT 1 FROM passage WHERE id = ?', 'p1')).toBeUndefined()
    expect(db.get('SELECT 1 FROM knowledge_unit WHERE id = ?', 'u1')).toBeUndefined()
    expect(db.get('SELECT 1 FROM topic WHERE id = ?', 't1')).toBeUndefined()

    const thread = db.get<{ source_id: string | null }>(
      'SELECT source_id FROM qa_thread WHERE id = ?',
      'th1',
    )
    expect(thread?.source_id).toBeNull()
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM qa_message')?.n).toBe(1)

    await expect(fs.stat(raw)).rejects.toThrow()
    db.close()
  })

  it('ignores an already deleted source', async () => {
    const { db } = await setup()
    await deleteResource(db, 's1')
    expect(await deleteResource(db, 's1')).toEqual({ ok: false })
    db.close()
  })

  it('deletes a source whose passages corroborate claims owned by other sources', async () => {
    const { db } = await setup()
    const now = Date.now()
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
       VALUES ('s2','https://example.com/2','web','另一篇',?,?,?,'ready',?)`,
      now,
      'hash2',
      '/tmp/kg-test-s2',
      now,
    )
    db.run(
      `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
       VALUES ('r2','s2','extract','mock','mock','extract@v2','local','ok',?)`,
      now,
    )
    db.run(
      `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
       VALUES ('p2','s2',0,'另一篇正文','另一篇 正文',0,5,?)`,
      now,
    )
    db.run(
      `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
         kind, confidence, salience, derivation_depth, fingerprint, created_at)
       VALUES ('c2','p2','r2','另一篇正文',0,5,'另一篇正文','另一篇 正文','fact',0.9,0.9,0,'fp2',?)`,
      now,
    )
    // s1 的 p1 佐证了归属 s2 的 claim c2
    db.run(
      `INSERT INTO corroboration (claim_id, source_id, passage_id, added_at) VALUES ('c2','s1','p1',?)`,
      now,
    )

    const result = await deleteResource(db, 's1')
    expect(result.ok).toBe(true)
    expect(db.get('SELECT 1 FROM source WHERE id = ?', 's1')).toBeUndefined()
    expect(
      db.get<{ n: number }>('SELECT COUNT(*) n FROM corroboration WHERE source_id = ?', 's1')?.n,
    ).toBe(0)
    expect(db.get('SELECT 1 FROM claim WHERE id = ?', 'c2')).toBeDefined()
    db.close()
  })

  it('keeps topics that still have claims after the delete and drops truly empty ones', async () => {
    const { db } = await setup()
    const now = Date.now()
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
       VALUES ('s2','https://example.com/2','web','另一篇',?,?,?,'ready',?)`,
      now,
      'hash2',
      '/tmp/kg-test-s2',
      now,
    )
    db.run(
      `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
       VALUES ('r2','s2','extract','mock','mock','extract@v2','local','ok',?)`,
      now,
    )
    db.run(
      `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
       VALUES ('p2','s2',0,'另一篇正文','另一篇 正文',0,5,?)`,
      now,
    )
    db.run(
      `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
         kind, confidence, salience, derivation_depth, fingerprint, created_at)
       VALUES ('c2','p2','r2','另一篇正文',0,5,'另一篇正文','另一篇 正文','fact',0.9,0.9,0,'fp2',?)`,
      now,
    )
    // t2 有别的来源的 claim，但没有知识单元 —— 不该被清掉
    db.run(
      `INSERT INTO topic (id, name, description, salience, created_at, updated_at)
       VALUES ('t2','有claim无单元','',0.5,?,?)`,
      now,
      now,
    )
    db.run(`INSERT INTO topic_claim (topic_id, claim_id) VALUES ('t2','c2')`)
    // t3 完全空 —— 该被清掉
    db.run(
      `INSERT INTO topic (id, name, description, salience, created_at, updated_at)
       VALUES ('t3','空主题','',0.5,?,?)`,
      now,
      now,
    )

    await deleteResource(db, 's1')
    expect(db.get('SELECT 1 FROM topic WHERE id = ?', 't2')).toBeDefined()
    expect(db.get('SELECT 1 FROM topic WHERE id = ?', 't3')).toBeUndefined()
    db.close()
  })
})
