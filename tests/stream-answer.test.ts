import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { openDb, type Db } from '../src/core/db/db.js'
import { searchText } from '../src/core/util/tokenize.js'

// 流式在吐出一半后断开：应该明确提示“答案可能不完整”，而不是静默当成完整答案
vi.mock('ai', () => ({
  streamText: () => ({
    textStream: (async function* () {
      yield '这是前半段答案。'
      throw new Error('connection reset')
    })(),
  }),
  generateText: async () => ({ text: '', finishReason: 'stop' }),
}))

const { streamAnswer } = await import('../src/core/query/ask.js')

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at, status)
     VALUES ('A','paste://a','text','资料A',?,?,?,'ready',?)`,
    now,
    'h1',
    '/tmp/a',
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
     VALUES ('rA','A','extract','mock','rules','v1','0.1',?)`,
    now,
  )
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, section_path, created_at)
     VALUES ('pA','A',0,'注意力机制需要位置编码','注意力 机制 位置 编码',0,11,'[]',?)`,
    now,
  )
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
                        kind, confidence, salience, fingerprint, created_at)
     VALUES ('cA','pA','rA','注意力机制需要位置编码',0,11,'注意力机制需要位置编码','注意力 机制 位置 编码','fact',0.9,0.9,'fpA',?)`,
    now,
  )
})

describe('streamAnswer truncation feedback', () => {
  it('emits a notice when the stream breaks after partial output', async () => {
    const events: Array<{ type: string; message?: string; answer?: string }> = []
    await streamAnswer(
      '注意力 位置编码',
      {
        db,
        runtime: { connections: [{ name: 'mock', provider: 'openai', apiKey: 'sk' }] },
        fastModel: 'mock:fast',
        strongModel: 'mock:strong',
        demoMode: false,
      },
      (event) => events.push(event as { type: string; message?: string; answer?: string }),
    )

    expect(events.some((event) => event.type === 'delta')).toBe(true)
    expect(
      events.some((event) => event.type === 'notice' && /中断|不完整/.test(event.message ?? '')),
    ).toBe(true)
  })
})
