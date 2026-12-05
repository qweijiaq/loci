import { describe, expect, it } from 'vitest'

import { Db } from '../src/core/db/db.js'
import { persistClaims, recomputeCoverage } from '../src/core/pipeline/persist.js'

function seed(db: Db) {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at)
     VALUES ('s1', 'paste://1', 'text', 't', ?, 'h1', '/tmp/x', ?)`,
    now,
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
     VALUES ('r1', 's1', 'extract', 'mock', 'rules', 'v1', '0.1', ?)`,
    now,
  )
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, section_path, created_at)
     VALUES ('p1', 's1', 0, '自注意力机制允许模型关注序列中的所有位置。', '自注 注意', 0, 24, '[]', ?)`,
    now,
  )
}

const quote = '自注意力机制允许模型关注序列中的所有位置。'
const passageText = '自注意力机制允许模型关注序列中的所有位置。'

describe('persistClaims', () => {
  it('writes claims, concepts, mentions and coverage', () => {
    const db = new Db(':memory:')
    seed(db)

    const result = persistClaims(
      db,
      's1',
      'p1',
      passageText,
      [
        {
          quote,
          text: quote,
          kind: 'definition',
          confidence: 0.9,
          salience: 0.8,
          concepts: [{ name: '自注意力机制', type: 'method', role: 'subject' }],
          relations: [],
        },
      ],
      { trust: 0.8, derivationDepth: 0, runId: 'r1' },
    )

    expect(result.claimsInserted).toBe(1)
    expect(result.newConcepts).toBe(1)

    const claim = db.get<{ quote: string; kind: string }>('SELECT quote, kind FROM claim')
    expect(claim?.quote).toBe(quote)
    expect(claim?.kind).toBe('definition')

    const concept = db.get<{ canonical_name: string }>('SELECT canonical_name FROM concept')
    expect(concept?.canonical_name).toBe('自注意力机制')

    const mention = db.get<{ role: string }>('SELECT role FROM mention')
    expect(mention?.role).toBe('subject')

    const coverage = db.get<{ filled: number }>(
      "SELECT filled FROM concept_coverage WHERE slot = 'definition'",
    )
    expect(coverage?.filled).toBe(1)

    db.close()
  })

  it('merges cross-source corroborating quotes into claim.evidence', () => {
    const db = new Db(':memory:')
    seed(db)
    const now = Date.now()
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at)
       VALUES ('s2', 'paste://2', 'text', 't2', ?, 'h2', '/tmp/y', ?)`,
      now,
      now,
    )
    db.run(
      `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
       VALUES ('r2', 's2', 'extract', 'mock', 'rules', 'v1', '0.1', ?)`,
      now,
    )
    db.run(
      `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, section_path, created_at)
       VALUES ('p2', 's2', 0, ?, '自注 注意', 0, 24, '[]', ?)`,
      passageText,
      now,
    )

    persistClaims(
      db,
      's1',
      'p1',
      passageText,
      [{ quote, text: quote, kind: 'fact', confidence: 0.8, salience: 0.7, concepts: [], relations: [] }],
      { trust: 0.8, derivationDepth: 0, runId: 'r1' },
    )
    const result = persistClaims(
      db,
      's2',
      'p2',
      passageText,
      [{ quote, text: quote, kind: 'fact', confidence: 0.8, salience: 0.7, concepts: [], relations: [] }],
      { trust: 0.8, derivationDepth: 0, runId: 'r2' },
    )

    expect(result.corroborations).toBe(1)
    expect(result.claimsInserted).toBe(0)
    const claim = db.get<{ evidence: string | null; confidence: number }>(
      'SELECT evidence, confidence FROM claim',
    )
    const entries = JSON.parse(claim?.evidence ?? '[]') as Array<{ passageId: string; quote: string }>
    expect(entries.some((entry) => entry.passageId === 'p1' && entry.quote === quote)).toBe(true)
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM claim')?.n).toBe(1)
    db.close()
  })

  it('reuses the same concept across claims instead of duplicating', () => {
    const db = new Db(':memory:')
    seed(db)

    for (const text of ['第一句断言内容足够长。', '第二句断言内容足够长。']) {
      persistClaims(
        db,
        's1',
        'p1',
        passageText,
        [
          {
            quote,
            text,
            kind: 'fact',
            confidence: 0.8,
            salience: 0.8,
            concepts: [{ name: '自注意力机制', type: 'method', role: 'subject' }],
            relations: [],
          },
        ],
        { trust: 0.8, derivationDepth: 0, runId: 'r1' },
      )
    }

    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM concept')?.n).toBe(1)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM claim')?.n).toBe(2)
    db.close()
  })

  it('marks evidence slot only when two independent sources support a concept', () => {
    const db = new Db(':memory:')
    seed(db)
    persistClaims(
      db,
      's1',
      'p1',
      passageText,
      [
        {
          quote,
          text: quote,
          kind: 'definition',
          confidence: 0.9,
          salience: 0.8,
          concepts: [{ name: '自注意力机制', type: 'method', role: 'subject' }],
          relations: [],
        },
      ],
      { trust: 0.8, derivationDepth: 0, runId: 'r1' },
    )

    const conceptId = db.get<{ id: string }>('SELECT id FROM concept')!.id
    expect(
      db.get<{ filled: number }>(
        "SELECT filled FROM concept_coverage WHERE concept_id = ? AND slot = 'evidence'",
        conceptId,
      )?.filled,
    ).toBe(0)

    recomputeCoverage(db, [conceptId])
    expect(
      db.get<{ filled: number }>(
        "SELECT filled FROM concept_coverage WHERE concept_id = ? AND slot = 'evidence'",
        conceptId,
      )?.filled,
    ).toBe(0)
    db.close()
  })
})
