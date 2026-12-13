import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import {
  mergeTopics,
  shouldMergeNames,
  suggestTopicMerges,
} from '../src/core/query/concepts.js'
import { conceptDetail, topicGraph, topicOverview } from '../src/core/query/read.js'
import { searchText } from '../src/core/util/tokenize.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function addSource(id: string, title: string, fetchedAt: number): void {
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path,
                         created_at, status)
     VALUES (?, ?, 'text', ?, ?, ?, ?, ?, 'ready')`,
    id,
    `paste://${id}`,
    title,
    fetchedAt,
    `hash-${id}`,
    `/tmp/${id}`,
    fetchedAt,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version,
                                 code_version, started_at)
     VALUES (?, ?, 'extract', 'mock', 'mock', 'extract@v2', 'local', ?)`,
    `run-${id}`,
    id,
    fetchedAt,
  )
}

function addPassage(id: string, sourceId: string, text: string): void {
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES (?, ?, 0, ?, ?, 0, ?, ?)`,
    id,
    sourceId,
    text,
    searchText(text),
    text.length,
    Date.now(),
  )
}

function addClaim(id: string, sourceId: string, passageId: string, quote: string): void {
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text,
                        search_text, kind, confidence, salience, fingerprint, created_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'fact', 0.9, 0.9, ?, ?)`,
    id,
    passageId,
    `run-${sourceId}`,
    quote,
    quote.length,
    quote,
    searchText(quote),
    `fp-${id}`,
    Date.now(),
  )
}

function addConcept(id: string, name: string, tier = 'peripheral'): void {
  db.run(
    `INSERT INTO concept (id, canonical_name, tier, created_at) VALUES (?, ?, ?, ?)`,
    id,
    name,
    tier,
    Date.now(),
  )
}

function addMention(id: string, claimId: string, conceptId: string): void {
  db.run(
    `INSERT INTO mention (id, claim_id, surface, concept_id, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    id,
    claimId,
    conceptId,
    conceptId,
    Date.now(),
  )
}

function addCoverage(conceptId: string, slot: string, filled: number, sources: number): void {
  db.run(
    `INSERT INTO concept_coverage (concept_id, slot, filled, claim_count, source_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    conceptId,
    slot,
    filled,
    filled + 1,
    sources,
    Date.now(),
  )
}

function seed(): void {
  addSource('s1', '资料一', 1_000)
  addSource('s2', '资料二', 2_000)
  addPassage('p1', 's1', '自注意力需要位置编码来区分顺序。')
  addPassage('p2', 's2', '自注意力可以并行处理整个序列。')
  addClaim('c1', 's1', 'p1', '自注意力需要位置编码。')
  addClaim('c2', 's2', 'p2', '自注意力可以并行处理。')
  addClaim('c3', 's1', 'p1', '位置编码用来区分顺序。')

  addConcept('attn', '自注意力', 'core')
  addConcept('pe', '位置编码')
  addMention('m1', 'c1', 'attn')
  addMention('m2', 'c2', 'attn')
  addMention('m3', 'c3', 'pe')

  addCoverage('attn', 'definition', 1, 2)
  addCoverage('attn', 'evidence', 1, 2)
  addCoverage('pe', 'definition', 1, 1)
}

describe('topicOverview', () => {
  it('counts cross-source topics and ranks them first', () => {
    seed()
    const overview = topicOverview(db)

    expect(overview.total).toBe(2)
    expect(overview.crossSource).toBe(1)
    expect(overview.singleSource).toBe(1)
    expect(overview.controversial).toBe(0)
    expect(overview.topics[0]?.name).toBe('自注意力')
    expect(overview.topics[0]?.sourceCount).toBe(2)
    expect(overview.topics[0]?.filled).toEqual(['definition', 'evidence'])
    expect(overview.topics[0]?.coverage).toBeCloseTo(2 / 6)
  })
})

describe('topicGraph', () => {
  it('connects topics that share a source', () => {
    seed()
    const graph = topicGraph(db)
    expect(graph.nodes).toHaveLength(2)
    expect(graph.edges).toEqual([
      { source: 'attn', target: 'pe', weight: 1 },
    ])
  })
})

describe('conceptDetail', () => {
  it('returns sources, quoted claims, coverage and related topics', () => {
    seed()
    const detail = conceptDetail(db, 'attn')

    expect(detail?.concept.name).toBe('自注意力')
    expect(detail?.sources.map((source) => source.id)).toEqual(['s2', 's1'])
    expect(detail?.sources[0]?.claimCount).toBe(1)
    expect(detail?.claims.map((claim) => claim.quote)).toEqual([
      '自注意力需要位置编码。',
      '自注意力可以并行处理。',
    ])
    expect(detail?.claims[0]?.passageId).toBe('p1')
    expect(detail?.related).toEqual([
      { conceptId: 'pe', name: '位置编码', sharedSources: 1, sharedClaims: 1 },
    ])
  })

  it('returns null for a missing concept', () => {
    seed()
    expect(conceptDetail(db, 'missing')).toBeNull()
  })
})

describe('shouldMergeNames', () => {
  it('merges contained Chinese names but keeps distinct or Latin names apart', () => {
    expect(shouldMergeNames('自注意力', '注意力')).toBe(true)
    expect(shouldMergeNames('自注意力机制', '自注意力机')).toBe(true)
    expect(shouldMergeNames('编码器', '解码器')).toBe(false)
    expect(shouldMergeNames('Claude', 'Claude Code')).toBe(false)
    expect(shouldMergeNames('OpenAI', 'Open AI')).toBe(true)
    expect(shouldMergeNames('AI', 'AI 编程')).toBe(false)
    expect(shouldMergeNames('10000', '100000多种商品')).toBe(false)
  })
})

describe('suggestTopicMerges / mergeTopics', () => {
  it('groups similar names, merges evidence and hides the old topics', () => {
    seed()
    addConcept('attn2', '自注意力机制')
    addMention('m4', 'c1', 'attn2')
    addConcept('attn3', '注意力')
    addMention('m5', 'c2', 'attn3')
    addConcept('encoder', '编码器')
    addMention('m6', 'c1', 'encoder')
    addConcept('decoder', '解码器')
    addMention('m7', 'c2', 'decoder')
    addConcept('claude', 'Claude')
    addMention('m8', 'c1', 'claude')
    addConcept('claudecode', 'Claude Code')
    addMention('m9', 'c2', 'claudecode')

    const suggestions = suggestTopicMerges(db)
    const cluster = suggestions.find((suggestion) =>
      suggestion.members.some((member) => member.conceptId === 'attn'),
    )
    expect(cluster?.members.map((member) => member.name).sort()).toEqual([
      '注意力',
      '自注意力',
      '自注意力机制',
    ].sort())
    expect(cluster?.targetId).toBe('attn')
    expect(
      suggestions.some((suggestion) =>
        suggestion.members.some((member) => member.conceptId === 'encoder'),
      ),
    ).toBe(false)
    expect(
      suggestions.some((suggestion) =>
        suggestion.members.some((member) => member.conceptId === 'claude'),
      ),
    ).toBe(false)

    const memberIds = cluster?.members.map((member) => member.conceptId) ?? []
    expect(mergeTopics(db, 'attn', memberIds)).toEqual({ merged: 2 })

    expect(
      db.get<{ status: string; merged_into: string }>(
        'SELECT status, merged_into FROM concept WHERE id = ?',
        'attn2',
      ),
    ).toEqual({ status: 'merged', merged_into: 'attn' })
    expect(
      db.get<{ n: number }>('SELECT COUNT(*) AS n FROM merge_log')?.n,
    ).toBe(2)
    expect(
      db
        .all<{ alias: string }>(
          'SELECT alias FROM concept_alias WHERE concept_id = ?',
          'attn',
        )
        .map((row) => row.alias)
        .sort(),
    ).toEqual(['注意力', '自注意力机制'])

    const detail = conceptDetail(db, 'attn')
    expect(detail?.sources.map((source) => source.id)).toEqual(['s2', 's1'])
    expect(detail?.claims).toHaveLength(2)
    expect(topicOverview(db).total).toBe(6)
    expect(
      suggestTopicMerges(db).some((suggestion) =>
        suggestion.members.some((member) => member.conceptId === 'attn'),
      ),
    ).toBe(false)
  })
})

it('omits removed sources from graph paths and evidence', () => {
  seed()
  db.run('UPDATE source SET removed_at = 1 WHERE id = ?', 's1')
  expect(topicGraph(db).edges).toEqual([])
  expect(conceptDetail(db, 'attn')?.sources.map(s => s.id)).toEqual(['s2'])
  expect(conceptDetail(db, 'attn')?.claims.map(c => c.sourceId)).toEqual(['s2'])
})
