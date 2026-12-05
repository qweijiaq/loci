import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import {
  currentJudgment,
  judgmentHistory,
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
