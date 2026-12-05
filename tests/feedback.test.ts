import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { ignoreSignals } from '../src/core/discovery/discovery.js'
import { getFeedback, saveFeedback } from '../src/core/query/feedback.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

describe('feedback', () => {
  it('stores one latest value per target', () => {
    saveFeedback(db, 'thread', 't1', 1)
    expect(getFeedback(db, 'thread', 't1')).toBe(1)
    saveFeedback(db, 'thread', 't1', -1)
    expect(getFeedback(db, 'thread', 't1')).toBe(-1)
  })

  it('turns negative source feedback into a weak discovery signal', () => {
    const now = Date.now()
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path,
                           summary, created_at, status)
       VALUES ('s1', 'https://news.example/post', 'web', '一个没用的新闻',
               ?, 'h1', '/tmp/s1', '空泛内容', ?, 'ready')`,
      now,
      now,
    )
    saveFeedback(db, 'source', 's1', -1)
    const signals = ignoreSignals(db)
    expect(signals.domains.get('news.example')).toBe(1)
    expect(signals.terms.size).toBeGreaterThan(0)
  })
})
