import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { translatePassages } from '../src/core/pipeline/passage-translate.js'
import { searchText } from '../src/core/util/tokenize.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function addPassage(id: string, text: string): void {
  const now = Date.now()
  if (!db.get('SELECT id FROM source WHERE id = ?', 's1')) {
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at, status)
       VALUES ('s1', 'paste://s1', 'text', 'source', ?, 'h1', '/tmp/s1', ?, 'ready')`,
      now,
      now,
    )
  }
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES (?, 's1', 0, ?, ?, 0, ?, ?)`,
    id,
    text,
    searchText(text),
    text.length,
    now,
  )
}

describe('translatePassages', () => {
  it('stores Chinese translations without changing the original text', async () => {
    addPassage('p1', 'Self-attention allows the model to attend to all positions.')
    addPassage('p2', '自注意力允许模型关注所有位置。')
    const result = await translatePassages({
      db,
      runtime: { connections: [] },
      modelRef: 'mock:model',
      passageIds: ['p1', 'p2'],
      generateJson: (async () => ({
        translations: [
          { id: 'p1', text: '自注意力允许模型关注所有位置。' },
          { id: 'p2', text: '' },
        ],
      })) as never,
    })
    expect(result.translations).toEqual([
      { passageId: 'p1', text: '自注意力允许模型关注所有位置。' },
    ])
    expect(result.missing).toBe(0)
    expect(
      db.get<{ text: string }>('SELECT text FROM passage WHERE id = ?', 'p1')?.text,
    ).toContain('Self-attention')
    expect(
      db.get<{ text: string }>('SELECT text FROM passage_translation WHERE passage_id = ?', 'p1')
        ?.text,
    ).toContain('自注意力')
  })

  it('reuses an existing translation', async () => {
    addPassage('p1', 'Self-attention allows the model to attend to all positions.')
    db.run(
      `INSERT INTO passage_translation (passage_id, text, model, created_at)
       VALUES ('p1', '已有译文', 'mock', ?)`,
      Date.now(),
    )
    const result = await translatePassages({
      db,
      runtime: { connections: [] },
      modelRef: 'mock:model',
      passageIds: ['p1'],
      generateJson: (async () => {
        throw new Error('should not be called')
      }) as never,
    })
    expect(result.translations).toEqual([{ passageId: 'p1', text: '已有译文' }])
    expect(result.missing).toBe(0)
  })
})
