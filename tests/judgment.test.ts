import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import {
  currentJudgment,
  judgmentHistory,
  judgmentTimeline,
  saveJudgment,
} from '../src/core/query/judgments.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
     VALUES ('s1','paste://note','text','标题',?,?,?,'ready',?)`,
    now,
    'hash',
    '/tmp/s1',
    now,
  )
})

afterEach(() => {
  db.close()
})

describe('judgments', () => {
  it('saves the first judgment as current', () => {
    saveJudgment(db, 's1', '我更相信前者，因为样本更大')
    expect(currentJudgment(db, 's1')?.text).toBe('我更相信前者，因为样本更大')
    expect(judgmentHistory(db, 's1')).toHaveLength(1)
  })

  it('overwrites with a new version and keeps the old one in the chain', () => {
    saveJudgment(db, 's1', '第一版判断')
    saveJudgment(db, 's1', '第二版判断')
    expect(currentJudgment(db, 's1')?.text).toBe('第二版判断')
    const history = judgmentHistory(db, 's1')
    expect(history.map((item) => item.text)).toEqual(['第二版判断', '第一版判断'])
    expect(history[1]?.supersededBy).toBeTruthy()
  })

  it('ignores an unchanged rewrite', () => {
    saveJudgment(db, 's1', '同样的话')
    saveJudgment(db, 's1', '同样的话')
    expect(judgmentHistory(db, 's1')).toHaveLength(1)
  })

  it('allows clearing the judgment back to empty', () => {
    saveJudgment(db, 's1', '想过但后来清空')
    saveJudgment(db, 's1', '')
    expect(currentJudgment(db, 's1')).toBeNull()
    expect(judgmentHistory(db, 's1')).toHaveLength(1)
  })

  it('removes judgments with the source', () => {
    saveJudgment(db, 's1', '随来源一起消失')
    db.run('DELETE FROM source WHERE id = ?', 's1')
    expect(db.get('SELECT 1 FROM judgment')).toBeUndefined()
  })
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
    `h-${id}`,
    `/tmp/${id}`,
    now,
  )
}

describe('judgmentTimeline', () => {
  it('lists current judgments across sources newest-first with superseded text', () => {
    addSource('a', '关于拖延')
    addSource('b', '关于专注')
    saveJudgment(db, 'a', '拖延是时间管理问题')
    saveJudgment(db, 'a', '拖延其实是情绪调节问题')
    saveJudgment(db, 'b', '专注靠环境而非意志力')

    const timeline = judgmentTimeline(db)
    expect(timeline.map((item) => item.sourceId)).toEqual(['b', 'a'])
    const a = timeline.find((item) => item.sourceId === 'a')
    expect(a?.judgment.text).toBe('拖延其实是情绪调节问题')
    expect(a?.previousText).toBe('拖延是时间管理问题')
    expect(a?.sourceTitle).toBe('关于拖延')
    expect(timeline.find((item) => item.sourceId === 'b')?.previousText).toBeNull()
  })

  it('excludes cleared judgments and removed sources', () => {
    addSource('c', '会被删的')
    saveJudgment(db, 'c', '这条判断')
    saveJudgment(db, 'c', '')
    expect(judgmentTimeline(db).some((item) => item.sourceId === 'c')).toBe(false)
    saveJudgment(db, 'c', '又写回来了')
    db.run('UPDATE source SET removed_at = ? WHERE id = ?', Date.now(), 'c')
    expect(judgmentTimeline(db).some((item) => item.sourceId === 'c')).toBe(false)
  })
})
