import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { ask, compareSources, type AskContext } from '../src/core/query/ask.js'
import { searchText } from '../src/core/util/tokenize.js'
import type { ClaimEvidence } from '../src/shared/models.js'

let db: Db
let ctx: AskContext

beforeEach(() => {
  db = openDb(':memory:')
  ctx = {
    db,
    runtime: { connections: [] },
    fastModel: 'mock:fast',
    strongModel: 'mock:strong',
    demoMode: true,
  }
})

afterEach(() => {
  db.close()
})

function addSource(id: string, title: string): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at)
     VALUES (?, ?, 'text', ?, ?, ?, ?, ?)`,
    id,
    `paste://${id}`,
    title,
    now,
    `hash-${id}`,
    `/tmp/${id}`,
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
     VALUES (?, ?, 'extract', 'mock', 'rules', 'v1', '0.1', ?)`,
    `run-${id}`,
    id,
    now,
  )
}

function addClaim(sourceId: string, claimId: string, text: string, conceptId?: string): void {
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end,
                          section_path, created_at)
     VALUES (?, ?, 0, ?, ?, 0, ?, '[]', ?)`,
    `p-${claimId}`,
    sourceId,
    text,
    searchText(text),
    text.length,
    Date.now(),
  )
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text,
                        search_text, kind, confidence, salience, fingerprint, created_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'fact', 0.9, 0.9, ?, ?)`,
    claimId,
    `p-${claimId}`,
    `run-${sourceId}`,
    text,
    text.length,
    text,
    searchText(text),
    `fp-${claimId}`,
    Date.now(),
  )
  if (conceptId) {
    db.run(
      `INSERT OR IGNORE INTO concept (id, canonical_name, created_at) VALUES (?, ?, ?)`,
      conceptId,
      conceptId,
      Date.now(),
    )
    db.run(
      `INSERT INTO mention (id, claim_id, surface, concept_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      `m-${claimId}`,
      claimId,
      conceptId,
      conceptId,
      Date.now(),
    )
  }
}

function scopes(claims: ClaimEvidence[]): string[] {
  return claims.map((claim) => claim.scope ?? 'primary')
}

/** A 与 B 共享概念「注意力」，C 完全无关。 */
function seedThreeSources(): void {
  addSource('A', '资料 A')
  addSource('B', '资料 B')
  addSource('C', '资料 C')

  addClaim('A', 'a1', '注意力机制需要位置编码来区分顺序。', 'attention')
  addClaim('A', 'a2', '自注意力可以并行计算。', 'attention')
  addClaim('B', 'b1', '注意力机制也依赖位置编码。', 'attention')
  addClaim('B', 'b2', '多头注意力把表示分成多组。', 'attention')
  addClaim('C', 'c1', '数据库索引可以加速查询。', 'database')
}

describe('ask scope', () => {
  it('restricts evidence to one source and marks it primary', async () => {
    seedThreeSources()

    const result = await ask('注意力 位置编码', ctx, { sourceId: 'A' })

    const ids = result.claims.map((claim) => claim.claimId)
    expect(ids.length).toBeGreaterThan(0)
    expect(ids.every((id) => id.startsWith('a'))).toBe(true)
    expect(scopes(result.claims).every((scope) => scope === 'primary')).toBe(true)
    expect(result.scopeSources).toEqual([
      { id: 'A', title: '资料 A', relation: 'primary' },
    ])
  })

  it('includes related sources and marks their evidence as related', async () => {
    seedThreeSources()

    const result = await ask('注意力 位置编码', ctx, {
      sourceId: 'A',
      includeRelated: true,
    })

    const ids = result.claims.map((claim) => claim.claimId)
    expect(ids.some((id) => id.startsWith('a'))).toBe(true)
    expect(ids.some((id) => id.startsWith('b'))).toBe(true)
    expect(ids.some((id) => id.startsWith('c'))).toBe(false)

    for (const claim of result.claims) {
      expect(claim.scope).toBe(claim.sourceId === 'A' ? 'primary' : 'related')
    }

    expect(result.scopeSources).toEqual(
      expect.arrayContaining([
        { id: 'A', title: '资料 A', relation: 'primary' },
        { id: 'B', title: '资料 B', relation: 'related' },
      ]),
    )
    expect(result.answer).not.toContain('[primary]')
    expect(result.answer).not.toContain('[related]')
  })

  it('filters evidence by sinceDays', async () => {
    seedThreeSources()
    db.run(
      `UPDATE source SET fetched_at = ? WHERE id = 'A'`,
      Date.now() - 30 * 24 * 60 * 60 * 1000,
    )

    const result = await ask('注意力 位置编码', ctx, { sinceDays: 7 })
    const ids = result.claims.map((claim) => claim.claimId)
    expect(ids.some((id) => id.startsWith('a'))).toBe(false)
    expect(ids.some((id) => id.startsWith('b'))).toBe(true)
  })

  it('uses recent salient claims for a time-window brief even without lexical overlap', async () => {
    seedThreeSources()

    const result = await ask('总结一下最近的变化', ctx, { sinceDays: 7 })

    expect(result.claims.length).toBeGreaterThan(0)
    expect(result.claims.every((claim) => claim.scope === 'primary')).toBe(true)
  })

  it('restricts evidence to an explicit list of sources', async () => {
    seedThreeSources()

    const result = await ask('注意力 位置编码 数据库', ctx, { sourceIds: ['A', 'B'] })

    const ids = result.claims.map((claim) => claim.claimId)
    expect(ids.length).toBeGreaterThan(0)
    expect(ids.every((id) => id.startsWith('a') || id.startsWith('b'))).toBe(true)
    expect(ids.some((id) => id.startsWith('c'))).toBe(false)
    expect(result.scopeSources?.map((source) => source.id).sort()).toEqual(['A', 'B'])
    expect(result.scopeSources?.every((source) => source.relation === 'primary')).toBe(true)
  })

  it('keeps global retrieval when no scope is given', async () => {
    seedThreeSources()

    const result = await ask('注意力 位置编码 数据库', ctx)

    const sources = new Set(result.claims.map((claim) => claim.sourceId))
    expect(sources.has('A')).toBe(true)
    expect(sources.has('B')).toBe(true)
    expect(sources.has('C')).toBe(true)
    expect(result.claims.every((claim) => claim.scope === 'primary')).toBe(true)
  })
})

describe('compareSources', () => {
  it('throws when fewer than two sources are selected', async () => {
    seedThreeSources()

    await expect(compareSources(db, ctx, ['A'])).rejects.toThrow(
      '至少选择 2 条资料才能对比',
    )
  })

  it('compares exactly the selected sources with a fixed question', async () => {
    seedThreeSources()

    const result = await compareSources(db, ctx, ['A', 'C'])

    const ids = result.claims.map((claim) => claim.claimId)
    expect(ids.length).toBeGreaterThan(0)
    expect(ids.every((id) => id.startsWith('a') || id.startsWith('c'))).toBe(true)
    expect(ids.some((id) => id.startsWith('b'))).toBe(false)
    expect(ids.some((id) => id.startsWith('a'))).toBe(true)
    expect(ids.some((id) => id.startsWith('c'))).toBe(true)
    expect(result.scopeSources?.map((source) => source.id).sort()).toEqual(['A', 'C'])
  })
})
