import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { toBlob } from '../src/core/ai/embeddings.js'
import { evidenceRelevance, retrieve } from '../src/core/query/ask.js'

type Row = { claimId: string; score: number; relation: 'primary' | 'related'; semantic?: number }
import { searchText } from '../src/core/util/tokenize.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function seed(sourceId: string, title: string): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
     VALUES (?, ?, 'web', ?, ?, ?, ?, 'ready', ?)`,
    sourceId,
    `https://example.com/${sourceId}`,
    title,
    now,
    `hash-${sourceId}`,
    `/tmp/${sourceId}`,
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
     VALUES (?, ?, 'extract', 'mock', 'mock', 'extract@v2', 'local', 'ok', ?)`,
    `run-${sourceId}`,
    sourceId,
    now,
  )
}

function seedClaim(
  sourceId: string,
  claimId: string,
  text: string,
  vector?: number[],
  concept?: string,
): void {
  const now = Date.now()
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES (?, ?, 0, ?, ?, 0, ?, ?)`,
    `p-${claimId}`,
    sourceId,
    text,
    searchText(text),
    text.length,
    now,
  )
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
        kind, confidence, salience, derivation_depth, fingerprint, embedding, created_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'fact', 0.9, 0.9, 0, ?, ?, ?)`,
    claimId,
    `p-${claimId}`,
    `run-${sourceId}`,
    text,
    text.length,
    text,
    searchText(text),
    `fp-${claimId}`,
    vector ? toBlob(new Float32Array(vector)) : null,
    now,
  )
  if (concept) {
    db.run(
      `INSERT INTO concept (id, canonical_name, type, status, created_at) VALUES (?, ?, 'term', 'active', ?)`,
      `con-${claimId}`,
      concept,
      now,
    )
    db.run(
      `INSERT INTO mention (id, claim_id, surface, concept_id, created_at) VALUES (?, ?, ?, ?, ?)`,
      `men-${claimId}`,
      claimId,
      concept,
      `con-${claimId}`,
      now,
    )
  }
}

describe('retrieve hybrid fusion', () => {
  it('lets a strong semantic hit outrank keyword-noise that appears in every lexical list', () => {
    // 问题：水平扩展的前提
    // noise：词面命中「扩展/前提」，还挂了同名概念，但语义向量正交
    // good：词面完全不相交，但向量和问句高度对齐
    seed('noise', '面试笔记')
    seed('good', '架构设计')
    seedClaim('noise', 'n1', '扩展面试要准备前提问题', [0, 1], '水平扩展')
    seedClaim('good', 'g1', '通过增加服务器数量而非提升单机来扩容', [1, 0])

    const ranked = retrieve(db, '水平扩展的前提', undefined, new Float32Array([1, 0]))

    expect(ranked[0]?.claimId).toBe('g1')
    expect(ranked[0]?.semantic).toBeGreaterThan(0.9)
  })

  it('exposes semantic similarity on ranked rows', () => {
    seed('a', 'A')
    seedClaim('a', 'c1', '完全无关的文本内容', [0.8, 0.6])
    const ranked = retrieve(db, '水平扩展', undefined, new Float32Array([1, 0]))
    const row = ranked.find((item) => item.claimId === 'c1')
    expect(row?.semantic).toBeCloseTo(0.8, 1)
  })
})

describe('evidenceRelevance', () => {
  it('is true when at least one hit is semantically relevant', () => {
    const rows: Row[] = [
      { claimId: 'a', score: 0.05, relation: 'primary', semantic: 0.42 },
      { claimId: 'b', score: 0.04, relation: 'primary', semantic: 0.61 },
    ]
    expect(evidenceRelevance(rows)).toBe(true)
  })

  it('is false when semantic signal exists but everything is weak', () => {
    const rows: Row[] = [
      { claimId: 'a', score: 0.05, relation: 'primary', semantic: 0.4 },
      { claimId: 'b', score: 0.04, relation: 'primary', semantic: 0.38 },
    ]
    expect(evidenceRelevance(rows)).toBe(false)
  })

  it('falls back to two-source heuristic when there is no vector signal', () => {
    const two: Row[] = [
      { claimId: 'a', score: 0.02, relation: 'primary' },
      { claimId: 'b', score: 0.01, relation: 'related' },
    ]
    const one: Row[] = [{ claimId: 'a', score: 0.02, relation: 'primary' }]
    expect(evidenceRelevance(two)).toBe(true)
    expect(evidenceRelevance(one)).toBe(false)
  })
})
