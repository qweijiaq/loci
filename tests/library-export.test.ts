import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { searchText } from '../src/core/util/tokenize.js'
import { exportLibraryMarkdown } from '../src/main/library-export.js'

let db: Db
let temp: string

beforeEach(async () => {
  db = openDb(':memory:')
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-export-'))
})

afterEach(async () => {
  db.close()
  await fs.rm(temp, { recursive: true, force: true })
})

function seed(): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, title_zh, fetched_at, content_hash, raw_path,
                         created_at, status, digest)
     VALUES ('s1', 'https://example.com/post', 'web', 'Original title', '中文标题',
             ?, 'h1', '/tmp/s1', ?, 'ready', ?)`,
    now,
    now,
    JSON.stringify({
      tldr: '这是一段中文导读。',
      learnings: [{ text: '关键结论', claimIds: ['c1'] }],
      facts: [],
      opinions: [],
      limitations: [],
      worthReading: 'summary_only',
      readingMinutes: 2,
      suggestedQuestions: [],
    }),
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
     VALUES ('r1', 's1', 'extract', 'mock', 'mock', 'v1', '1', ?)`,
    now,
  )
  const text = '自注意力可以并行处理。'
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES ('p1', 's1', 0, ?, ?, 0, ?, ?)`,
    text,
    searchText(text),
    text.length,
    now,
  )
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
                        kind, confidence, salience, fingerprint, created_at)
     VALUES ('c1', 'p1', 'r1', ?, 0, ?, ?, ?, 'fact', 0.9, 0.9, 'fp1', ?)`,
    text,
    text.length,
    text,
    searchText(text),
    now,
  )
  db.run(
    `INSERT INTO note (id, title, body, source_ids, created_at, updated_at)
     VALUES ('n1', '我的笔记', '笔记正文', '["s1"]', ?, ?)`,
    now,
    now,
  )
}

describe('exportLibraryMarkdown', () => {
  it('writes index, notes, topics and per-source markdown', async () => {
    seed()
    const result = await exportLibraryMarkdown(db, temp)
    expect(result).toMatchObject({ sources: 1, notes: 1 })
    const index = await fs.readFile(path.join(result.dir, 'index.md'), 'utf8')
    expect(index).toContain('Second Brain 导出')
    const notes = await fs.readFile(path.join(result.dir, 'notes.md'), 'utf8')
    expect(notes).toContain('我的笔记')
    expect(notes).toContain('中文标题')
    const sources = await fs.readdir(path.join(result.dir, 'sources'))
    expect(sources).toHaveLength(1)
    const source = await fs.readFile(
      path.join(result.dir, 'sources', sources[0]!),
      'utf8',
    )
    expect(source).toContain('# 中文标题')
    expect(source).toContain('> 原标题：Original title')
    expect(source).toContain('自注意力可以并行处理。')
    expect(source).toContain('这是一段中文导读。')
  })
})
