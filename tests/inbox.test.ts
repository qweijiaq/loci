import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { deleteSource } from '../src/core/db/delete-source.js'
import {
  itemDetail,
  listInbox,
  mergeSemanticSources,
  relatedSources,
  saveReadingState,
  searchInbox,
  semanticSourceMatches,
} from '../src/core/query/inbox.js'
import { toBlob } from '../src/core/ai/embeddings.js'
import { searchText } from '../src/core/util/tokenize.js'
import type { SourceDigest, SourceStatus } from '../src/shared/models.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

interface SourceSeed {
  id: string
  title?: string
  fetchedAt?: number
  status?: SourceStatus
  openedAt?: number | null
  digest?: SourceDigest
}

function addSource(seed: SourceSeed): void {
  const fetchedAt = seed.fetchedAt ?? Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path,
                         created_at, status, opened_at, digest)
     VALUES (?, ?, 'text', ?, ?, ?, ?, ?, ?, ?, ?)`,
    seed.id,
    `paste://${seed.id}`,
    seed.title ?? null,
    fetchedAt,
    `hash-${seed.id}`,
    `/tmp/${seed.id}`,
    fetchedAt,
    seed.status ?? 'raw',
    seed.openedAt ?? null,
    seed.digest ? JSON.stringify(seed.digest) : null,
  )
}

interface PassageSeed {
  id: string
  sourceId: string
  seq: number
  text: string
  sectionPath?: string[]
  page?: number | null
  startMs?: number | null
}

function addPassage(seed: PassageSeed): void {
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end,
                          start_ms, end_ms, page, section_path, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
    seed.id,
    seed.sourceId,
    seed.seq,
    seed.text,
    searchText(seed.text),
    seed.text.length,
    seed.startMs ?? null,
    seed.startMs == null ? null : seed.startMs + 1000,
    seed.page ?? null,
    JSON.stringify(seed.sectionPath ?? []),
    Date.now(),
  )
}

function addRun(sourceId: string): void {
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version,
                                 code_version, started_at)
     VALUES (?, ?, 'extract', 'mock', 'rules', 'v1', '0.1', ?)`,
    `run-${sourceId}`,
    sourceId,
    Date.now(),
  )
}

interface ClaimSeed {
  id: string
  sourceId: string
  passageId: string
  text: string
}

function addClaim(seed: ClaimSeed): void {
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text,
                        search_text, kind, confidence, salience, fingerprint, created_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'fact', 0.9, 0.9, ?, ?)`,
    seed.id,
    seed.passageId,
    `run-${seed.sourceId}`,
    seed.text,
    seed.text.length,
    seed.text,
    searchText(seed.text),
    `fp-${seed.id}`,
    Date.now(),
  )
}

function addConcept(id: string, name: string): void {
  db.run(
    `INSERT INTO concept (id, canonical_name, created_at) VALUES (?, ?, ?)`,
    id,
    name,
    Date.now(),
  )
}

function addMention(id: string, claimId: string, conceptId: string, surface: string): void {
  db.run(
    `INSERT INTO mention (id, claim_id, surface, concept_id, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    id,
    claimId,
    surface,
    conceptId,
    Date.now(),
  )
}

describe('listInbox', () => {
  it('returns newest first and filters by status', () => {
    const digest: SourceDigest = {
      tldr: '这一篇讲了位置编码的必要性。',
      learnings: [],
      facts: [],
      opinions: [],
      limitations: [],
      worthReading: 'summary_only',
      readingMinutes: 3,
      suggestedQuestions: [],
    }
    addSource({ id: 's1', title: '旧的一篇', fetchedAt: 1_000, status: 'raw' })
    addSource({ id: 's2', title: '最新一篇', fetchedAt: 3_000, status: 'ready', digest })
    addSource({ id: 's3', title: '中间一篇', fetchedAt: 2_000, status: 'ready', openedAt: 2_500 })
    addSource({ id: 's4', title: '失败的一篇', fetchedAt: 500, status: 'failed' })

    const all = listInbox(db)
    expect(all.map((item) => item.id)).toEqual(['s2', 's3', 's1', 's4'])
    expect(all.find((item) => item.id === 's2')?.digest?.tldr).toBe('这一篇讲了位置编码的必要性。')
    expect(all.find((item) => item.id === 's1')?.unread).toBe(true)
    expect(all.find((item) => item.id === 's3')?.unread).toBe(false)

    expect(listInbox(db, { status: 'ready' }).map((item) => item.id)).toEqual(['s2', 's3'])
    expect(listInbox(db, { status: 'failed' }).map((item) => item.id)).toEqual(['s4'])
    expect(listInbox(db, { status: 'processing' })).toEqual([])
    expect(listInbox(db, { limit: 2 }).map((item) => item.id)).toEqual(['s2', 's3'])
  })
})

describe('searchInbox', () => {
  it('finds Chinese two-character terms through passage FTS and returns a snippet', () => {
    addSource({ id: 's1', title: '注意力机制笔记', fetchedAt: 2_000, status: 'ready' })
    addSource({ id: 's2', title: '完全无关', fetchedAt: 1_000, status: 'ready' })

    const text =
      `${'开头铺垫的内容。'.repeat(30)}` +
      '自注意力机制本身没有顺序概念，因此需要位置编码来区分不同位置。' +
      `${'结尾补充的内容。'.repeat(30)}`
    addPassage({ id: 'p1', sourceId: 's1', seq: 0, text })
    addPassage({ id: 'p2', sourceId: 's2', seq: 0, text: '这讲的是数据库索引。' })

    const results = searchInbox(db, '位置编码')
    expect(results).toHaveLength(1)
    expect(results[0]?.id).toBe('s1')
    expect(results[0]?.matchPassageId).toBe('p1')
    expect(results[0]?.snippet).toContain('位置编码')
    expect((results[0]?.snippet ?? '').length).toBeLessThan(text.length)

    const filtered = listInbox(db, { query: '位置编码' })
    expect(filtered.map((item) => item.id)).toEqual(['s1'])
    expect(filtered[0]?.snippet).toContain('位置编码')

    expect(searchInbox(db, '不存在的词')).toEqual([])
  })

  it('returns multiple matching passages for one source', () => {
    addSource({ id: 's1', title: '多段命中', fetchedAt: 1_000, status: 'ready' })
    addPassage({
      id: 'p1',
      sourceId: 's1',
      seq: 0,
      text: '第一段提到位置编码，用来区分位置。',
    })
    addPassage({
      id: 'p2',
      sourceId: 's1',
      seq: 1,
      text: '第二段也提到位置编码，解释它如何注入。',
    })

    const results = searchInbox(db, '位置编码')
    expect(results).toHaveLength(1)
    expect(results[0]?.matches?.length).toBe(2)
    expect(results[0]?.matchPassageId).toBe('p1')
    expect(results[0]?.matches?.map((match) => match.passageId)).toEqual(['p1', 'p2'])
  })

  it('adds semantic-only sources without duplicating keyword hits', () => {
    addSource({ id: 's1', title: '注意力机制', fetchedAt: 2_000, status: 'ready' })
    addSource({ id: 's2', title: '没有相同关键词', fetchedAt: 1_000, status: 'ready' })
    addRun('s1')
    addRun('s2')
    addPassage({
      id: 'p1',
      sourceId: 's1',
      seq: 0,
      text: '自注意力可以并行处理整个序列。',
    })
    addPassage({
      id: 'p2',
      sourceId: 's2',
      seq: 0,
      text: '循环结构和顺序信息是另一条线索。',
    })
    addClaim({
      id: 'claim1',
      sourceId: 's1',
      passageId: 'p1',
      text: '自注意力可以并行处理整个序列。',
    })
    addClaim({
      id: 'claim2',
      sourceId: 's2',
      passageId: 'p2',
      text: '循环结构和顺序信息是另一条线索。',
    })
    db.run(
      'UPDATE claim SET embedding = ? WHERE id = ?',
      toBlob(new Float32Array([1, 0, 0])),
      'claim1',
    )
    db.run(
      'UPDATE claim SET embedding = ? WHERE id = ?',
      toBlob(new Float32Array([0, 1, 0])),
      'claim2',
    )

    const keyword = searchInbox(db, '自注意力')
    expect(keyword.map((item) => item.id)).toEqual(['s1'])

    const same = semanticSourceMatches(db, new Float32Array([1, 0, 0]))
    expect(same.map((match) => match.sourceId)).toEqual(['s1'])
    expect(mergeSemanticSources(db, keyword, same).map((item) => item.id)).toEqual(['s1'])

    const other = semanticSourceMatches(db, new Float32Array([0, 1, 0]))
    expect(other.map((match) => match.sourceId)).toEqual(['s2'])
    const merged = mergeSemanticSources(db, keyword, other)
    expect(merged.map((item) => item.id)).toEqual(['s1', 's2'])
    expect(merged[1]?.matchKind).toBe('semantic')
    expect(merged[1]?.matchPassageId).toBe('p2')
    expect(merged[1]?.snippet).toContain('循环结构')
  })

  it('finds foreign sources through their Chinese display fields', () => {
    addSource({ id: 's1', title: 'Incident postmortems', fetchedAt: 1_000, status: 'ready' })
    db.run(
      'UPDATE source SET title_zh = ?, summary_zh = ? WHERE id = ?',
      '自动生成事故复盘',
      '用最少工具从告警和日志自动生成事故复盘。',
      's1',
    )
    const results = searchInbox(db, '事故复盘')
    expect(results.map((item) => item.id)).toEqual(['s1'])
    expect(results[0]?.snippet).toContain('事故复盘')
  })

  it('falls back to title and passage LIKE when FTS has no hits', () => {
    addSource({ id: 's1', title: '机器学习入门', fetchedAt: 1_000 })
    addSource({ id: 's2', title: '另一篇', fetchedAt: 2_000 })
    addPassage({ id: 'p1', sourceId: 's2', seq: 0, text: '这里讨论梯度下降。' })

    const byTitle = searchInbox(db, '机器学习')
    expect(byTitle.map((item) => item.id)).toEqual(['s1'])

    const byText = searchInbox(db, '梯度')
    expect(byText.map((item) => item.id)).toEqual(['s2'])
    expect(byText[0]?.snippet).toContain('梯度下降')
  })
})

describe('reading state', () => {
  it('returns the last read passage and reader mode', () => {
    addSource({ id: 's1', title: '阅读测试', status: 'ready' })
    addPassage({ id: 'p1', sourceId: 's1', seq: 0, text: '第一段足够长的原文。' })
    addPassage({ id: 'p2', sourceId: 's1', seq: 1, text: '第二段足够长的原文。' })
    saveReadingState(db, 's1', 'p2', 'bilingual')
    const detail = itemDetail(db, 's1')
    expect(detail.reading).toMatchObject({ passageId: 'p2', mode: 'bilingual' })
  })
})

describe('relatedSources', () => {
  it('ranks by shared concepts, excludes self and deleted sources, and explains why', () => {
    for (const id of ['s1', 's2', 's3', 's4']) {
      addSource({ id, title: `资料 ${id}`, fetchedAt: id === 's4' ? 500 : 1_000, status: 'ready' })
    }
    addConcept('c1', '注意力')
    addConcept('c2', '位置编码')
    addConcept('c3', '完全无关')

    addRun('s1')
    addPassage({ id: 'p1', sourceId: 's1', seq: 0, text: '自注意力需要位置编码。' })
    addClaim({ id: 'claim1', sourceId: 's1', passageId: 'p1', text: '自注意力需要位置编码。' })
    addMention('m1', 'claim1', 'c1', '注意力')
    addMention('m2', 'claim1', 'c2', '位置编码')

    addRun('s2')
    addPassage({ id: 'p2', sourceId: 's2', seq: 0, text: '注意力机制也依赖位置编码。' })
    addClaim({ id: 'claim2', sourceId: 's2', passageId: 'p2', text: '注意力机制也依赖位置编码。' })
    addMention('m3', 'claim2', 'c1', '注意力')
    addMention('m4', 'claim2', 'c2', '位置编码')

    addRun('s3')
    addPassage({ id: 'p3', sourceId: 's3', seq: 0, text: '数据库索引与缓存。' })
    addClaim({ id: 'claim3', sourceId: 's3', passageId: 'p3', text: '数据库索引与缓存。' })
    addMention('m5', 'claim3', 'c3', '数据库')

    addRun('s4')
    addPassage({ id: 'p4', sourceId: 's4', seq: 0, text: '注意力机制同样需要位置编码。' })
    addClaim({ id: 'claim4', sourceId: 's4', passageId: 'p4', text: '注意力机制同样需要位置编码。' })
    addMention('m6', 'claim4', 'c1', '注意力')

    const related = relatedSources(db, 's1')
    expect(related.map((item) => item.id)).toEqual(['s2', 's4'])
    const first = related[0]!
    expect(first.reason).toContain('共同主题')
    expect(first.reason).toContain('注意力')
    expect(first.reason).toContain('位置编码')
    expect(first.score).toBe(2)
    expect(related.every((item) => item.id !== 's1')).toBe(true)

    deleteSource(db, 's4')
    expect(relatedSources(db, 's1').map((item) => item.id)).toEqual(['s2'])
  })

  it('returns an empty list when there are no related sources', () => {
    addSource({ id: 's1', title: '孤独的一篇', fetchedAt: 1_000 })
    expect(relatedSources(db, 's1')).toEqual([])
    expect(relatedSources(db, 'missing')).toEqual([])
  })
})

describe('itemDetail', () => {
  it('returns claims and passages and marks the source opened', () => {
    addSource({ id: 's1', title: '带导读的一篇', fetchedAt: 1_000, status: 'ready' })
    addPassage({
      id: 'p1',
      sourceId: 's1',
      seq: 0,
      text: '第一段讲注意力。',
      sectionPath: ['第一章', '1.1'],
    })
    addPassage({
      id: 'p2',
      sourceId: 's1',
      seq: 1,
      text: '第二段讲位置编码。',
      page: 2,
      startMs: 5_000,
    })
    addRun('s1')
    addClaim({ id: 'claim1', sourceId: 's1', passageId: 'p1', text: '第一段讲注意力。' })

    const detail = itemDetail(db, 's1')
    expect(detail.item?.id).toBe('s1')
    expect(detail.item?.unread).toBe(false)
    expect(detail.claims.map((claim) => claim.claimId)).toEqual(['claim1'])
    expect(detail.passages.map((passage) => passage.id)).toEqual(['p1', 'p2'])
    expect(detail.passages[0]?.sectionPath).toEqual(['第一章', '1.1'])
    expect(detail.passages[1]?.page).toBe(2)
    expect(detail.passages[1]?.startMs).toBe(5_000)
    expect(detail.related).toEqual([])

    const openedAt = db.get<{ opened_at: number | null }>(
      'SELECT opened_at FROM source WHERE id = ?',
      's1',
    )?.opened_at
    expect(openedAt).toBeGreaterThan(0)
    expect(listInbox(db).find((item) => item.id === 's1')?.unread).toBe(false)
  })

  it('returns an empty detail for an unknown source', () => {
    expect(itemDetail(db, 'missing')).toEqual({
      item: null,
      claims: [],
      passages: [],
      related: [],
    })
  })
})

describe('empty database', () => {
  it('returns empty results without throwing', () => {
    expect(listInbox(db)).toEqual([])
    expect(listInbox(db, { query: '任何词', status: 'ready' })).toEqual([])
    expect(searchInbox(db, '任何词')).toEqual([])
    expect(searchInbox(db, '')).toEqual([])
    expect(relatedSources(db, 'missing')).toEqual([])
  })
})

describe('library workspace', () => {
  it('previews original text without changing unread state', () => {
    addSource({ id: 'preview' })
    addPassage({ id: 'p', sourceId: 'preview', seq: 0, text: '正文片段' })
    expect(itemDetail(db, 'preview', true).passages[0]?.text).toBe('正文片段')
    expect(listInbox(db, { opened: 'no' })).toHaveLength(1)
    itemDetail(db, 'preview')
    expect(listInbox(db, { opened: 'no' })).toHaveLength(0)
    expect(listInbox(db, { opened: 'yes' })).toHaveLength(1)
  })
  it('combines filters before pagination and breaks timestamp ties consistently', () => {
    for (const id of ['alpha1', 'alpha2', 'alpha3', 'other']) {
      addSource({ id, fetchedAt: 20, status: 'ready' })
    }
    addSource({ id: 'alpha4', fetchedAt: 21, openedAt: 23, status: 'ready' })
    addSource({ id: 'alpha5', fetchedAt: 22 })
    addSource({ id: 'alpha6', fetchedAt: 10, status: 'ready' })
    const filter = { status: 'ready', opened: 'no', since: 15, origin: 'ALPHA', kind: 'text', limit: 2 } as const
    expect(listInbox(db, filter).map(s => s.id)).toEqual(['alpha3', 'alpha2'])
    expect(listInbox(db, { ...filter, offset: 2 }).map(s => s.id)).toEqual(['alpha1'])
    expect(listInbox(db, { ...filter, kind: 'pdf' })).toHaveLength(0)
  })
})
