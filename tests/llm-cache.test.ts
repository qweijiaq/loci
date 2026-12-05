import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { openDb, type Db } from '../src/core/db/db.js'

// 主模型（modelId=boom）固定抛额度错误；其他模型直接成功返回
vi.mock('ai', () => ({
  generateObject: async (options: { model?: { modelId?: string } }) => {
    const id = options?.model?.modelId ?? ''
    if (id === 'boom') {
      const error = new Error('OpenCode Go usage limit reached (weekly)') as Error & {
        statusCode: number
      }
      error.statusCode = 429
      throw error
    }
    return { object: { answer: `from-${id}` } }
  },
  generateText: async () => {
    throw new Error('unexpected generateText')
  },
}))

const { generateJson } = await import('../src/core/ai/llm.js')

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

const runtime = {
  connections: [
    { name: 'main', provider: 'deepseek', baseUrl: '', apiKey: 'sk-1' },
    { name: 'spare', provider: 'deepseek', baseUrl: '', apiKey: 'sk-2' },
  ],
}

describe('generateJson cache hygiene', () => {
  it('does not cache a fallback model answer under the primary model key', async () => {
    const result = await generateJson({
      db,
      runtime,
      modelRef: 'main:boom',
      promptVersion: 'test@v1',
      system: 's',
      prompt: 'p',
      schema: z.object({ answer: z.string() }),
    })
    expect(result.answer).toBe('from-deepseek-flash')
    expect(db.get('SELECT 1 FROM llm_cache')).toBeUndefined()
  })

  it('caches answers served by the requested model itself', async () => {
    await generateJson({
      db,
      runtime,
      modelRef: 'spare:deepseek-flash',
      promptVersion: 'test@v1',
      system: 's',
      prompt: 'p2',
      schema: z.object({ answer: z.string() }),
    })
    expect(db.get<{ model: string }>('SELECT model FROM llm_cache')?.model).toBe(
      'spare:deepseek-flash',
    )
  })
})
