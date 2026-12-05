import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import {
  detectContradictions,
  sourceLinks,
} from '../src/core/query/links.js'
import { searchText } from '../src/core/util/tokenize.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function addSource(id: string, title: string): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
     VALUES (?, ?, 'web', ?, ?, ?, ?, 'ready', ?)`,
    id,
    `https://example.com/${id}`,
    title,
    now,
    `hash-${id}`,
    `/tmp/${id}`,
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
     VALUES (?, ?, 'extract', 'mock', 'mock', 'extract@v2', 'local', 'ok', ?)`,
    `run-${id}`,
    id,
    now,
  )
}

function addClaim(sourceId: string, claimId: string, text: string): void {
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
        kind, confidence, salience, derivation_depth, fingerprint, created_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'fact', 0.9, 0.9, 0, ?, ?)`,
    claimId,
    `p-${claimId}`,
    `run-${sourceId}`,
    text,
    text.length,
    text,
    searchText(text),
    `fp-${claimId}`,
    now,
  )
}

function seedLibrary(): void {
  // 库内至少 minSources 篇才会跑检测
  addSource('old1', '旧资料一')
  addSource('old2', '旧资料二')
  addSource('old3', '旧资料三')
  addClaim('old1', 'k1', '拖延是时间管理失误，应该用计划工具解决。')
  addClaim('old2', 'k2', '多头注意力把表示分成多组。')
  addClaim('old3', 'k3', '数据库索引可以加速查询。')
  addSource('new', '新资料')
  addClaim('new', 'n1', '拖延其实是情绪调节问题，计划工具解决不了。')
}

describe('detectContradictions', () => {
  it('skips when the library is too small', async () => {
    addSource('only', '唯一一篇')
    addClaim('only', 'c1', '这条判断没有对手。')
    const judge = async () => {
      throw new Error('不该被调用')
    }
    const count = await detectContradictions(db, 'only', { minSources: 5, judge })
    expect(count).toBe(0)
  })

  it('only offers other-source claims to the judge', async () => {
    seedLibrary()
    let seenIds: string[] = []
    const count = await detectContradictions(db, 'new', {
      minSources: 3,
      judge: async (mine, candidates) => {
        seenIds = candidates.map((item) => item.claimId)
        expect(mine.map((item) => item.claimId)).toContain('n1')
        return [{ a: 'n1', b: 'k1', reason: '一个说是情绪问题，一个说是时间管理问题' }]
      },
    })
    expect(count).toBe(1)
    expect(seenIds).toContain('k1')
    expect(seenIds).not.toContain('n1')
  })

  it('writes open contradictions and exposes them via sourceLinks both ways', async () => {
    seedLibrary()
    await detectContradictions(db, 'new', {
      minSources: 3,
      judge: async () => [{ a: 'n1', b: 'k1', reason: '对拖延成因的判断相反' }],
    })

    const fromNew = sourceLinks(db, 'new')
    expect(fromNew).toHaveLength(1)
    expect(fromNew[0]?.other.sourceId).toBe('old1')
    expect(fromNew[0]?.reason).toContain('相反')

    const fromOld = sourceLinks(db, 'old1')
    expect(fromOld).toHaveLength(1)
    expect(fromOld[0]?.other.sourceId).toBe('new')
  })

  it('is idempotent: the same pair is not recorded twice', async () => {
    seedLibrary()
    const judge = async () => [{ a: 'n1', b: 'k1', reason: '重复检测' }]
    await detectContradictions(db, 'new', { minSources: 3, judge })
    await detectContradictions(db, 'new', { minSources: 3, judge })
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM contradiction')?.n).toBe(1)
  })

  it('ignores ids that do not exist and same-source pairs', async () => {
    seedLibrary()
    const count = await detectContradictions(db, 'new', {
      minSources: 3,
      judge: async () => [
        { a: 'n1', b: 'ghost', reason: '不存在' },
        { a: 'n1', b: 'n1', reason: '自己' },
      ],
    })
    expect(count).toBe(0)
  })
})
