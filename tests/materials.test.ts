import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { searchMaterials } from '../src/core/query/read.js'
import { searchText } from '../src/core/util/tokenize.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function seed(): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at, status)
     VALUES ('s1', 'paste://s1', 'text', '注意力资料', ?, 'h1', '/tmp/s1', ?, 'ready')`,
    now,
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
     VALUES ('r1', 's1', 'extract', 'mock', 'mock', 'v1', '1', ?)`,
    now,
  )
  const text = '自注意力机制本身没有顺序概念，因此需要位置编码来区分不同位置。'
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
}

describe('searchMaterials', () => {
  it('finds claims and returns source context for insertion', () => {
    seed()
    const results = searchMaterials(db, '位置编码')
    expect(results).toHaveLength(1)
    expect(results[0]?.claimId).toBe('c1')
    expect(results[0]?.quote).toContain('位置编码')
    expect(results[0]?.sourceId).toBe('s1')
  })

  it('returns nothing for an empty query', () => {
    seed()
    expect(searchMaterials(db, '   ')).toEqual([])
  })
})
