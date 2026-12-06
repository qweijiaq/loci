import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { dailyReadings, todayOverview } from '../src/core/query/read.js'
import { saveFeedback } from '../src/core/query/feedback.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function addSource(id: string, title: string, digestTldr: string): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, title_zh, fetched_at, content_hash, raw_path,
                         created_at, status, digest)
     VALUES (?, ?, 'web', ?, ?, ?, ?, ?, ?, 'ready', ?)`,
    id,
    `https://example.com/${id}`,
    title,
    `${title}（中文）`,
    now,
    `h-${id}`,
    `/tmp/${id}`,
    now,
    JSON.stringify({
      tldr: digestTldr,
      learnings: [{ text: `${title} 的结论。`, claimIds: [] }],
      facts: [],
      opinions: [],
      limitations: [],
      worthReading: 'summary_only',
      readingMinutes: 7,
      suggestedQuestions: [],
    }),
  )
  const passageId = `p-${id}`
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES (?, ?, 0, ?, ?, 0, ?, ?)`,
    passageId,
    id,
    `${title} 的原文内容。`,
    `${title} 的原文内容。`,
    `${title} 的原文内容。`.length,
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version,
                                 code_version, started_at)
     VALUES (?, ?, 'extract', 'mock', 'rules', 'v1', '0.1', ?)`,
    `run-${id}`,
    id,
    now,
  )
  for (let index = 0; index < 2; index++) {
    const claimId = `c-${id}-${index}`
    db.run(
      `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text,
                          search_text, kind, confidence, salience, fingerprint, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'fact', 0.9, 0.9, ?, ?)`,
      claimId,
      passageId,
      `run-${id}`,
      `${title} 的原文内容。`,
      `${title} 的原文内容。`.length,
      `${title} 的第 ${index + 1} 条结论。`,
      `${title} 的第 ${index + 1} 条结论。`,
      `fp-${claimId}`,
      now,
    )
  }
}

describe('dailyReadings', () => {
  it('returns curated readings and hides negatively rated sources', () => {
    addSource('s1', 'Deep article 1', '第一篇中文导读。')
    addSource('s2', 'Deep article 2', '第二篇中文导读。')
    db.run(
      `INSERT INTO discovery_run (id, trigger, seed_key, seed_question, seed_reason, created_at)
       VALUES ('run1', 'manual', '', '', '', ?)`,
      Date.now(),
    )
    db.run(
      `INSERT INTO discovery_candidate (id, run_id, title, url, source, summary, score, reason,
                                        status, source_id, created_at)
       VALUES ('c1', 'run1', 'Deep article 1', 'https://example.com/s1', 'InfoQ', '摘要', 0.8, '补机制',
               'ingested', 's1', ?)`,
      Date.now(),
    )
    const readings = dailyReadings(db, 3)
    expect(readings.map((item) => item.sourceId)).toContain('s1')
    expect(readings.find((item) => item.sourceId === 's1')?.tldr).toBe('第一篇中文导读。')
    expect(readings.find((item) => item.sourceId === 's1')?.readingMinutes).toBe(7)

    saveFeedback(db, 'source', 's1', -1)
    expect(dailyReadings(db, 3).map((item) => item.sourceId)).not.toContain('s1')
  })

  it('mixes a new discovery with saved backlog and builds a weekly overview', () => {
    addSource('s1', 'New discovery', '新发现的导读。')
    addSource('s2', 'Saved backlog', '存过的导读。')
    addSource('s3', 'Read article', '读过的导读。')
    addSource('s4', 'In progress', '正在读的导读。')
    db.run(
      `INSERT INTO discovery_run (id, trigger, seed_key, seed_question, seed_reason, created_at)
       VALUES ('run1', 'manual', '', '', '', ?)`,
      Date.now(),
    )
    db.run(
      `INSERT INTO discovery_candidate (id, run_id, title, url, source, summary, score, reason,
                                        status, source_id, created_at)
       VALUES ('c1', 'run1', 'New discovery', 'https://example.com/s1', 'InfoQ', '', 0.9, '',
               'ingested', 's1', ?)`,
      Date.now(),
    )
    db.run(
      `INSERT INTO reading_state (source_id, passage_id, mode, updated_at)
       VALUES ('s3', 'p-s3', 'original', ?), ('s4', 'p-s4', 'original', ?)`,
      Date.now(),
      Date.now(),
    )

    const overview = todayOverview(db)
    expect(overview.readings[0]?.sourceId).toBe('s1')
    expect(overview.readings.slice(0, 2).map((item) => item.sourceId)).toEqual([
      's1',
      's2',
    ])
    expect(overview.readings).toHaveLength(3)
    const third = overview.readings[2]?.sourceId
    expect(['s3', 's4']).toContain(third)
    expect(overview.continueReading.map((item) => item.sourceId)).toContain(
      third === 's3' ? 's4' : 's3',
    )
    expect(overview.weekly.saved).toBe(4)
    expect(overview.weekly.read).toBe(2)
    expect(overview.weekly.takeaways.length).toBeGreaterThan(0)
  })
})

function addAgedSource(id: string, title: string, tldr: string, ageDays: number): void {
  const stamp = Date.now() - ageDays * 24 * 60 * 60 * 1000
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at, status, digest)
     VALUES (?, ?, 'web', ?, ?, ?, ?, ?, 'ready', ?)`,
    id,
    `https://example.com/${id}`,
    title,
    stamp,
    `h-${id}`,
    `/tmp/${id}`,
    stamp,
    JSON.stringify({
      tldr,
      learnings: [],
      facts: [],
      opinions: [],
      limitations: [],
      worthReading: 'summary_only',
      readingMinutes: 5,
      suggestedQuestions: [],
    }),
  )
}

describe('todayOverview encounter + totalSources', () => {
  it('reports totalSources excluding removed ones', () => {
    addAgedSource('a', '旧文 A', 'A 的一句话脉络。', 60)
    addAgedSource('b', '旧文 B', 'B 的一句话脉络。', 45)
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at, status, removed_at)
       VALUES ('gone','u','web','删掉的',?,?,?,?,'ready',?)`,
      Date.now(), 'h', '/tmp/gone', Date.now(), Date.now(),
    )
    const overview = todayOverview(db)
    expect(overview.totalSources).toBe(2)
  })

  it('surfaces an encounter from a source older than 30 days', () => {
    addAgedSource('recent', '刚存的', '太新，不该被偶遇。', 5)
    addAgedSource('old', '很久以前', '这条应该被偶遇。', 90)
    const overview = todayOverview(db)
    expect(overview.encounter).not.toBeNull()
    expect(overview.encounter?.sourceId).toBe('old')
    expect(overview.encounter?.ageDays).toBeGreaterThanOrEqual(30)
  })

  it('has no encounter when nothing is older than 30 days', () => {
    addAgedSource('fresh', '新的', '都还新。', 3)
    expect(todayOverview(db).encounter).toBeNull()
  })

  it('encounter is stable within the same day', () => {
    addAgedSource('x', 'X', 'X 的脉络。', 40)
    addAgedSource('y', 'Y', 'Y 的脉络。', 50)
    const first = todayOverview(db).encounter
    const second = todayOverview(db).encounter
    expect(first?.sourceId).toBe(second?.sourceId)
  })
})
