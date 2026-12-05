import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  discoveryCandidateById,
  discoveryOverview,
  discoverySeeds,
  gapSeedForConcept,
  ignoreSignals,
  markDiscoveryCandidate,
  recordDiscoveryCandidates,
  setDiscoveryCandidateIgnored,
  recordDiscoveryRun,
} from '../src/core/discovery/discovery.js'
import { openDb, type Db } from '../src/core/db/db.js'
import { searchText } from '../src/core/util/tokenize.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function seedLibrary(): void {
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
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES ('p1', 's1', 0, '自注意力可以并行训练。', ?, 0, 11, ?)`,
    searchText('自注意力可以并行训练。'),
    now,
  )
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
                        kind, confidence, salience, fingerprint, created_at)
     VALUES ('c1', 'p1', 'r1', '自注意力可以并行训练。', 0, 11, '自注意力可以并行训练。', ?, 'fact', 0.9, 0.9, 'f1', ?)`,
    searchText('自注意力可以并行训练。'),
    now,
  )
  db.run(
    `INSERT INTO concept (id, canonical_name, tier, created_at) VALUES ('attn', '自注意力', 'peripheral', ?)`,
    now,
  )
  db.run(
    `INSERT INTO concept (id, canonical_name, tier, created_at) VALUES ('ai', 'AI', 'core', ?)`,
    now,
  )
  db.run(
    `INSERT INTO mention (id, claim_id, surface, concept_id, created_at)
     VALUES ('m1', 'c1', '自注意力', 'attn', ?)`,
    now,
  )
  db.run(
    `INSERT INTO mention (id, claim_id, surface, concept_id, created_at)
     VALUES ('m2', 'c1', 'AI', 'ai', ?)`,
    now,
  )
  db.run(
    `INSERT INTO concept_coverage (concept_id, slot, filled, claim_count, source_count, updated_at)
     VALUES ('attn', 'definition', 1, 1, 1, ?)`,
    now,
  )
  db.run(
    `INSERT INTO note (id, title, body, source_ids, created_at, updated_at)
     VALUES ('n1', '并行训练笔记', 'note body', '[]', ?, ?)`,
    now,
    now,
  )
  db.run(
    `INSERT INTO qa_thread (id, title, created_at, updated_at) VALUES ('t1', '问题', ?, ?)`,
    now,
    now,
  )
  db.run(
    `INSERT INTO qa_message (id, thread_id, role, content, citations, created_at)
     VALUES ('msg1', 't1', 'user', '自注意力为什么能并行？', '[]', ?)`,
    now,
  )
}

describe('discoverySeeds', () => {
  it('suggests gap, note and question seeds', () => {
    seedLibrary()
    const seeds = discoverySeeds(db)
    const keys = seeds.map((seed) => seed.key)
    expect(keys).toContain('gap:attn:case')
    expect(keys).not.toContain('gap:ai:case')
    expect(keys).toContain('note:n1')
    expect(keys).toContain('question:msg1')
    expect(seeds.find((seed) => seed.key === 'gap:attn:case')?.reason).toContain('缺案例')
  })

  it('adds interest seeds for enabled directions', () => {
    seedLibrary()
    const seeds = discoverySeeds(db, Date.now(), {
      tech: true,
      growth: true,
      health: true,
    })
    const interests = seeds.filter((seed) => seed.kind === 'interest')
    expect(interests.length).toBeGreaterThan(0)
    expect(interests[0]?.reason).toMatch(/技术深度|个人成长|健康/)
  })

  it('uses selected categories and custom tags', () => {
    seedLibrary()
    const seeds = discoverySeeds(db, Date.now(), {
      tech: false,
      growth: false,
      health: false,
      categories: ['ai'],
      tags: ['Rust'],
    })
    const interests = seeds.filter((seed) => seed.kind === 'interest')
    expect(interests.some((seed) => seed.reason.includes('AI / Agent'))).toBe(true)
    expect(interests.some((seed) => seed.key === 'tag:Rust')).toBe(true)
  })

  it('can use only custom tags without re-adding default categories', () => {
    seedLibrary()
    const seeds = discoverySeeds(db, Date.now(), {
      tech: false,
      growth: false,
      health: false,
      categories: [],
      tags: ['Rust'],
    })
    const interests = seeds.filter((seed) => seed.kind === 'interest')
    expect(interests.map((seed) => seed.key)).toEqual(['tag:Rust'])
  })

  it('does not repeat a seed used in the last seven days', () => {
    seedLibrary()
    recordDiscoveryRun(db, {
      trigger: 'scheduled',
      seed: { key: 'gap:attn:case', kind: 'gap', question: 'q', reason: 'r' },
      queries: [],
      candidateCount: 0,
      ingestedCount: 0,
      failedCount: 0,
      elapsedMs: 0,
      now: Date.now(),
    })
    const seeds = discoverySeeds(db)
    expect(seeds.some((seed) => seed.key === 'gap:attn:case')).toBe(false)
    expect(seeds.some((seed) => seed.key === 'note:n1')).toBe(true)
  })
})

describe('gapSeedForConcept', () => {
  it('builds a targeted seed only for an uncovered slot', () => {
    seedLibrary()
    const seed = gapSeedForConcept(db, 'attn', 'case')
    expect(seed?.key).toBe('gap:attn:case')
    expect(seed?.question).toContain('自注意力')
    expect(seed?.reason).toContain('缺案例')
    expect(gapSeedForConcept(db, 'attn', 'definition')).toBeNull()
    expect(gapSeedForConcept(db, 'missing', 'case')).toBeNull()
  })
})

describe('discovery run records', () => {
  it('hides low-quality candidates from the overview', () => {
    seedLibrary()
    const runId = recordDiscoveryRun(db, {
      trigger: 'manual',
      seed: { key: 'note:n1', kind: 'note', question: 'q', reason: 'r' },
      queries: [],
      candidateCount: 1,
      ingestedCount: 0,
      failedCount: 0,
      elapsedMs: 1,
      now: Date.now(),
    })
    recordDiscoveryCandidates(db, runId, [
      {
        title: '活动报名：免费领取课程',
        url: 'https://example.com/ad',
        source: 'RSS',
        summary: '',
        score: 0.8,
        reason: '',
        status: 'candidate',
      },
    ])
    expect(discoveryOverview(db, false).candidates).toHaveLength(0)
  })

  it('stores runs and candidates, and updates candidate status', () => {
    seedLibrary()
    const seed = { key: 'note:n1', kind: 'note' as const, question: '并行训练笔记', reason: '你最近写过' }
    const runId = recordDiscoveryRun(db, {
      trigger: 'manual',
      seed,
      queries: ['q1'],
      candidateCount: 2,
      ingestedCount: 1,
      failedCount: 0,
      elapsedMs: 1234,
      now: Date.now(),
    })
    recordDiscoveryCandidates(db, runId, [
      {
        title: 'Paper A',
        url: 'https://a.example',
        source: 'arXiv',
        summary: 'summary a',
        score: 0.8,
        reason: '补机制',
        status: 'ingested',
        sourceId: 's1',
      },
      {
        title: 'Paper B',
        url: 'https://b.example',
        source: 'arXiv',
        summary: 'summary b',
        score: 0.7,
        reason: '补案例',
        status: 'candidate',
      },
    ])

    const overview = discoveryOverview(db, false)
    expect(overview.runs[0]?.seedQuestion).toBe('并行训练笔记')
    expect(overview.runs[0]?.queries).toEqual(['q1'])
    expect(overview.candidates).toHaveLength(2)
    expect(overview.candidates.find((item) => item.title === 'Paper A')?.sourceId).toBe('s1')

    const pending = overview.candidates.find((item) => item.title === 'Paper B')
    expect(pending?.status).toBe('candidate')
    setDiscoveryCandidateIgnored(db, pending!.id, true)
    expect(discoveryCandidateById(db, pending!.id)?.ignored).toBe(true)
    const signals = ignoreSignals(db)
    expect(signals.domains.get('b.example')).toBe(1)
    expect([...signals.terms].length).toBeGreaterThan(0)
    expect(discoveryOverview(db, false).candidates.find((item) => item.id === pending!.id)?.ignored).toBe(
      true,
    )
    setDiscoveryCandidateIgnored(db, pending!.id, false)
    expect(discoveryCandidateById(db, pending!.id)?.ignored).toBe(false)
    markDiscoveryCandidate(db, pending!.id, 'ingested', 's1')
    expect(discoveryCandidateById(db, pending!.id)?.status).toBe('ingested')
  })
})
