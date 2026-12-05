import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import {
  mergeSources,
  pairSimilarSources,
  similarSourceRows,
} from '../src/core/query/source-merge.js'
import { searchText } from '../src/core/util/tokenize.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function addSource(id: string, title: string, summary: string): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path,
                         summary, created_at, status)
     VALUES (?, ?, 'web', ?, ?, ?, ?, ?, ?, 'ready')`,
    id,
    `https://example.com/${id}`,
    title,
    now,
    `hash-${id}`,
    `/tmp/${id}`,
    summary,
    now,
  )
}

function addPassage(id: string, sourceId: string, seq: number, text: string): void {
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    id,
    sourceId,
    seq,
    text,
    searchText(text),
    text.length,
    Date.now(),
  )
}

describe('pairSimilarSources', () => {
  it('pairs near-identical sources with vectors and ignores unrelated ones', () => {
    addSource('a', 'Attention explained', 'Self-attention and parallel training.')
    addSource('b', 'Attention explained', 'Self-attention and parallel training.')
    addSource('c', 'Gardening', 'Growing tomatoes in summer.')
    const rows = similarSourceRows(db)
    const vectorById: Record<string, number[]> = {
      a: [1, 0],
      b: [0.99, 0.01],
      c: [0, 1],
    }
    const pairs = pairSimilarSources(
      rows,
      rows.map((row) => new Float32Array(vectorById[row.id] ?? [0, 1])),
    )
    expect(pairs).toHaveLength(1)
    expect(pairs[0]?.similarity).toBeGreaterThan(0.9)
    expect(new Set([pairs[0]?.left.id, pairs[0]?.right.id])).toEqual(new Set(['a', 'b']))
  })
})

describe('mergeSources', () => {
  it('moves passages, notes, thread and discovery references, then deletes the duplicate', () => {
    addSource('keep', 'Keep this', 'summary')
    addSource('drop', 'Drop this', 'summary')
    addPassage('p1', 'keep', 0, 'first passage')
    addPassage('p2', 'drop', 0, 'second passage')
    db.run(
      `INSERT INTO note (id, title, body, source_ids, created_at, updated_at)
       VALUES ('n1', 'note', 'body', '["drop"]', ?, ?)`,
      Date.now(),
      Date.now(),
    )
    db.run(
      `INSERT INTO discovery_run (id, trigger, seed_key, seed_question, seed_reason, created_at)
       VALUES ('run1', 'manual', '', '', '', ?)`,
      Date.now(),
    )
    db.run(
      `INSERT INTO discovery_candidate (id, run_id, title, url, source_id, created_at)
       VALUES ('cand1', 'run1', 'candidate', 'https://example.com/drop', 'drop', ?)`,
      Date.now(),
    )

    const result = mergeSources(db, 'keep', 'drop')
    expect(result).toEqual({ moved: 1, rawPath: '/tmp/drop' })
    expect(db.get('SELECT id FROM source WHERE id = ?', 'drop')).toBeUndefined()
    expect(
      db.all<{ id: string }>('SELECT id FROM passage WHERE source_id = ? ORDER BY seq', 'keep').map(
        (row) => row.id,
      ),
    ).toEqual(['p1', 'p2'])
    expect(db.get<{ source_ids: string }>('SELECT source_ids FROM note WHERE id = ?', 'n1')?.source_ids).toBe(
      '["keep"]',
    )
    expect(
      db.get<{ source_id: string }>('SELECT source_id FROM discovery_candidate WHERE id = ?', 'cand1')
        ?.source_id,
    ).toBe('keep')
  })

  it('reassigns extraction runs and corroborations so the duplicate can be deleted', () => {
    addSource('keep', 'Keep this', 'summary')
    addSource('drop', 'Drop this', 'summary')
    addPassage('p1', 'keep', 0, 'first passage')
    addPassage('p2', 'drop', 0, 'second passage')
    const now = Date.now()
    db.run(
      `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
       VALUES ('r2','drop','extract','mock','mock','extract@v2','local','ok',?)`,
      now,
    )
    db.run(
      `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
         kind, confidence, salience, derivation_depth, fingerprint, created_at)
       VALUES ('c2','p2','r2','second passage',0,14,'second passage','second passage','fact',0.9,0.9,0,'fp2',?)`,
      now,
    )
    db.run(
      `INSERT INTO corroboration (claim_id, source_id, passage_id, added_at) VALUES ('c2','drop','p2',?)`,
      now,
    )
    db.run(
      `INSERT INTO corroboration (claim_id, source_id, passage_id, added_at) VALUES ('c2','keep','p1',?)`,
      now + 1,
    )

    expect(() => mergeSources(db, 'keep', 'drop')).not.toThrow()
    expect(db.get('SELECT id FROM source WHERE id = ?', 'drop')).toBeUndefined()
    expect(
      db.get<{ source_id: string }>('SELECT source_id FROM extraction_run WHERE id = ?', 'r2')
        ?.source_id,
    ).toBe('keep')
    expect(
      db.get<{ n: number }>('SELECT COUNT(*) n FROM corroboration WHERE source_id = ?', 'drop')?.n,
    ).toBe(0)
  })
})
