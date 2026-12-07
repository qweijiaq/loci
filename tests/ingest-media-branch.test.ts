import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import type { ParsedDoc } from '../src/core/ingest/types.js'

const videoDoc: ParsedDoc = {
  kind: 'video',
  title: '测试视频',
  trust: 0.7,
  blocks: [
    { text: '第一段转写内容，讲了主题背景和整体结构安排。', modality: 'text', startMs: 0, endMs: 60000 },
    { text: '第二段转写内容，给出了结论、数字和适用条件。', modality: 'text', startMs: 60000, endMs: 120000 },
  ],
  meta: { platform: 'bilibili', source: 'asr' },
  quality: 1,
}

const extractCalls = vi.hoisted(() => ({ count: 0 }))

vi.mock('../src/core/ingest/resolve.js', () => ({
  resolveInputs: async () => [{ doc: videoDoc, uri: 'https://www.bilibili.com/video/BVtest' }],
}))

vi.mock('ai', () => ({
  generateObject: async () => {
    throw new Error('offline test')
  },
  generateText: async () => {
    throw new Error('offline test')
  },
}))

vi.mock('../src/core/pipeline/extract.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/pipeline/extract.js')>()
  return {
    ...actual,
    extractPassage: async (options: Parameters<typeof actual.extractPassage>[0]) => {
      extractCalls.count++
      return actual.extractPassage(options)
    },
  }
})

let db: Db
let home: string
let previousHome: string | undefined

beforeEach(async () => {
  previousHome = process.env.KG_HOME
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-media-branch-'))
  process.env.KG_HOME = home
  db = openDb(':memory:')
  extractCalls.count = 0
})

afterEach(async () => {
  db.close()
  if (previousHome === undefined) delete process.env.KG_HOME
  else process.env.KG_HOME = previousHome
  await fs.rm(home, { recursive: true, force: true })
})

describe('ingest media branch', () => {
  it('does not run per-passage extraction for video sources', async () => {
    const { ingest } = await import('../src/core/pipeline/ingest.js')
    const result = await ingest({ kind: 'url', url: 'https://www.bilibili.com/video/BVtest' }, {
      db,
      runtime: { connections: [{ name: 'mock', provider: 'openai', apiKey: 'sk-test' }] },
      fastModel: 'mock:fast',
      strongModel: 'mock:strong',
      demoMode: false,
    })
    expect(extractCalls.count).toBe(0)
    const receipt = result.receipts[0]!
    expect(receipt.kind).toBe('video')
    expect(receipt.passages).toBe(2)
    // 模型不可用（mock key 走真实调用会失败）→ 导读为空，状态 raw，原文保留
    expect(receipt.digest).toBe(false)
    const source = db.get<{ status: string; status_error: string | null }>(
      'SELECT status, status_error FROM source WHERE id = ?',
      receipt.sourceId,
    )
    expect(source?.status).toBe('raw')
    expect(source?.status_error).toContain('转写导读没有生成')
  })
})
