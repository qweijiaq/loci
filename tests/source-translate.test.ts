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
  it('does not let Chinese documents hide remaining work or process deleted records', async () => {
    addSource('en','Attention Is All You Need', 'Self-attention removes recurrence.')
    addSource('removed','Another example of external research', 'An overview of this research.')
    db.run("UPDATE source SET removed_at=1 WHERE id='removed'")
    for (let i=0; i<61; i++) addSource('cn'+i,'注意力机制入门','这是一段中文。')
    db.run("UPDATE source SET fetched_at=1 WHERE id='en'")
    let attempted = 0
    const count = await translatePendingSources({
      db, runtime:{connections:[]}, modelRef:'mock:model', limit:1,
      onAttempt: n => { attempted=n },
      generateJson:(async () => ({translations:[{ id:'en',titleZh:'注意力机制', summaryZh:'并行处理序列' }]})) as never,
    })
    expect(count).toBe(1)
    expect(attempted).toBe(1)
    expect(db.get("SELECT translated_at FROM source WHERE id='removed'")).toMatchObject({ translated_at:null })
  })

  it('counts only rows that still match their source at commit time', async () => {
    addSource('en', 'Learning through repetition', 'A long term experiment.')
    addSource('en2', 'Learning by doing', 'A research paper about learning.')
    const count = await translatePendingSources({
      db, runtime:{connections:[]}, modelRef:'mock:model',
      generateJson:(async () => {
        db.run("UPDATE source SET removed_at=1 WHERE id='en'")
        db.run("UPDATE source SET title='Changed while processing' WHERE id='en2'")
        return {translations:['en','en2'].map(id=>({id,titleZh:'学习方式',summaryZh:'有效复习'}))}
      }) as never,
    })
    expect(count).toBe(0)
    expect(db.all('SELECT id FROM source WHERE translated_at IS NOT NULL')).toEqual([])
  })

  it('does not report partial translations as complete', async () => {
    addSource('en','Learning through repetition','A research paper about learning.')
    const count = await translatePendingSources({
      db, runtime:{connections:[]}, modelRef:'mock:model',
      generateJson:(async () => ({translations:[{id:'en',titleZh:'学习方式',summaryZh:''}]})) as never,
    })
    expect(count).toBe(0)
    expect(db.get('SELECT translated_at,translate_attempts FROM source')).toMatchObject({ translated_at:null,translate_attempts:1 })
  })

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
