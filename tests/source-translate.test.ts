import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { translatePendingSources } from '../src/core/pipeline/source-translate.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function addSource(id: string, title: string, summary: string): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path,
                         summary, created_at, status)
     VALUES (?, ?, 'web', ?, ?, ?, ?, ?, ?, 'ready')`,
    id,
    `https://example.com/${id}`,
    title,
    now,
    `hash-${id}`,
    `/tmp/${id}`,
    summary,
    now,
  )
}

describe('translatePendingSources', () => {
  it('fills Chinese display fields and leaves original evidence untouched', async () => {
    addSource('en', 'Attention Is All You Need', 'Self-attention removes recurrence.')
    addSource('zh', '自注意力机制入门', '自注意力可以并行训练。')

    const translated = await translatePendingSources({
      db,
      runtime: { connections: [] },
      modelRef: 'mock:model',
      generateJson: (async () => ({
        translations: [
          {
            id: 'en',
            titleZh: '注意力就是全部所需',
            summaryZh: '自注意力去掉了循环结构，可以并行训练。',
          },
        ],
      })) as never,
    })

    expect(translated).toBe(1)
    const en = db.get<{
      title: string
      title_zh: string | null
      summary_zh: string | null
      translated_at: number | null
    }>('SELECT title, title_zh, summary_zh, translated_at FROM source WHERE id = ?', 'en')
    expect(en?.title).toBe('Attention Is All You Need')
    expect(en?.title_zh).toBe('注意力就是全部所需')
    expect(en?.summary_zh).toContain('并行训练')
    expect(en?.translated_at).toBeTruthy()

    const zh = db.get<{ title_zh: string | null; translated_at: number | null }>(
      'SELECT title_zh, translated_at FROM source WHERE id = ?',
      'zh',
    )
    expect(zh?.title_zh).toBeNull()
    expect(zh?.translated_at).toBeTruthy()
  })

  it('keeps foreign rows pending when the model fails', async () => {
    addSource('en', 'Attention Is All You Need', 'Self-attention removes recurrence.')
    const translated = await translatePendingSources({
      db,
      runtime: { connections: [] },
      modelRef: 'mock:model',
      generateJson: (async () => {
        throw new Error('model down')
      }) as never,
    })
    expect(translated).toBe(0)
    const row = db.get<{ translated_at: number | null; translate_attempts: number }>(
      'SELECT translated_at, translate_attempts FROM source WHERE id = ?',
      'en',
    )
    expect(row?.translated_at).toBeNull()
    expect(row?.translate_attempts).toBe(1)
  })

  it('stops retrying after three failed attempts', async () => {
    addSource('en', 'Attention Is All You Need', 'Self-attention removes recurrence.')
    db.run('UPDATE source SET translate_attempts = 3 WHERE id = ?', 'en')
    let called = 0
    const translated = await translatePendingSources({
      db,
      runtime: { connections: [] },
      modelRef: 'mock:model',
      generateJson: (async () => {
        called++
        return { translations: [] }
      }) as never,
    })
    expect(translated).toBe(0)
    expect(called).toBe(0)
  })
})
