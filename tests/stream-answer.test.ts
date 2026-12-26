import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StreamEvent } from '../src/core/query/ask.js'

import { openDb, type Db } from '../src/core/db/db.js'
import { searchText } from '../src/core/util/tokenize.js'

// 流式在吐出一半后断开：应该明确提示“答案可能不完整”，而不是静默当成完整答案
const scenario = vi.hoisted(() => ({ mode: 'reset' }))
vi.mock('ai', () => ({
  streamText: () => ({
    finishReason: Promise.resolve(scenario.mode === 'length' ? 'length' : 'stop'),
    textStream: (async function* () {
      if (scenario.mode === 'offline') throw new Error('connection refused')
      if (scenario.mode === 'complete') {
        yield '正文 [claim:cA]'
        return
      }
      yield '这是前半段答案。'
      if (scenario.mode === 'reset') throw new Error('connection reset')
    })(),
  }),
  generateText: async () => ({ text: '', finishReason: 'stop' }),
}))

const { streamAnswer } = await import('../src/core/query/ask.js')

let db: Db

beforeEach(() => {
  scenario.mode = 'reset'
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

afterEach(() => db.close())

const runtime = { connections: [{ name: 'mock', provider: 'openai' as const, apiKey: 'sk' }] }
const getAnswer = async () => {
  const events: StreamEvent[] = []
  await streamAnswer('注意力 位置编码', {
    db, runtime, fastModel: 'mock:fast', strongModel: 'mock:strong', demoMode: false,
  }, event => events.push(event))
  return events
}

describe('streamAnswer truncation feedback', () => {
  it('marks a normal answer separately from a model failure', async () => {
    scenario.mode = 'complete'
    expect((await getAnswer()).at(-1)).toMatchObject({ type: 'done', origin: 'model', answer: '正文 [claim:cA]' })
    scenario.mode = 'offline'
    expect((await getAnswer()).at(-1)).toMatchObject({ type: 'done', origin: 'fallback', sufficient: false })
  })

  it('does not mark a length-limited answer as complete', async () => {
    scenario.mode = 'length'
    const events = await getAnswer()
    expect(events.at(-1)).toMatchObject({ type: 'done', origin: 'interrupted', sufficient: false, answer: '这是前半段答案。' })
    expect(events.filter(event => event.type === 'delta')).toHaveLength(1)
  })

  it('does not count a length-limited article as a finished draft', async () => {
    const { streamMarkdown } = await import('../src/core/ai/llm.js')
    scenario.mode = 'length'
    await expect(streamMarkdown({ db, runtime, modelRef: 'mock:fast', prompt: '写一段话' })).rejects.toThrow(/截断|TRUNCATED|上限/)
  })

  it('emits a notice when the stream breaks after partial output', async () => {
    const events = await getAnswer()
    expect(events.at(-1)).toMatchObject({ type: 'done', origin: 'interrupted', sufficient: false })
    expect(events.some((event) => event.type === 'delta')).toBe(true)
    expect(
      events.some((event) => event.type === 'notice' && /中断|不完整/.test(event.message ?? '')),
    ).toBe(true)
  })
})
