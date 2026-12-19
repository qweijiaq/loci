import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { ingest, type IngestContext } from '../src/core/pipeline/ingest.js'
import type { ExtractOptions, ExtractResult } from '../src/core/pipeline/extract.js'
import { EXTRACT_VERSION } from '../src/core/pipeline/extract.js'
import type { SourceDigest } from '../src/shared/models.js'

const extractMode = vi.hoisted(() => ({ mode: 'actual' as 'actual' | 'fake' | 'fail' }))

vi.mock('../src/core/pipeline/extract.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/pipeline/extract.js')>()
  return {
    ...actual,
    extractPassage: async (options: ExtractOptions): Promise<ExtractResult> => {
      if (extractMode.mode === 'fail') throw new Error('抽取服务不可用')
      if (extractMode.mode === 'fake') {
        return actual.validateClaims(options.passage.text, [
          {
            quote: '自注意力机制没有顺序概念',
            text: '自注意力机制不具备顺序概念',
            kind: 'fact',
            confidence: 0.9,
            salience: 0.9,
            concepts: [],
            relations: [],
          },
        ])
      }
      return actual.extractPassage(options)
    },
  }
})

const PASSAGE_TEXT = '自注意力机制没有顺序概念，因此需要位置编码来区分位置。'

const DIGEST: SourceDigest = {
  tldr: '自注意力本身没有顺序信息，需要位置编码。',
  learnings: [{ text: '需要位置编码补充顺序信息', claimIds: ['claim-1'] }],
  facts: [],
  opinions: [],
  limitations: [],
  worthReading: 'summary_only',
  readingMinutes: 2,
  suggestedQuestions: ['为什么需要位置编码？', '位置编码怎么加？', '不加会怎样？'],
}

function usableRuntime() {
  return {
    connections: [{ name: 'mock', provider: 'openai', apiKey: 'sk-test' }],
  }
}

function context(db: Db, overrides: Partial<IngestContext> = {}): IngestContext {
  return {
    db,
    runtime: { connections: [] },
    fastModel: 'mock:fast',
    strongModel: 'mock:strong',
    demoMode: false,
    ...overrides,
  }
}

interface SourceRow {
  id: string
  status: string
  status_error: string | null
  digest: string | null
  processed_at: number | null
}

function readSource(db: Db): SourceRow | undefined {
  return db.get<SourceRow>(
    'SELECT id, status, status_error, digest, processed_at FROM source ORDER BY created_at DESC LIMIT 1',
  )
}

describe('ingest status transitions', () => {
  let db: Db | null = null
  let kgHome: string | null = null
  let previousKgHome: string | undefined

  beforeEach(async () => {
    previousKgHome = process.env.KG_HOME
    kgHome = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-ingest-status-'))
    process.env.KG_HOME = kgHome
    db = openDb(':memory:')
    extractMode.mode = 'actual'
  })

  afterEach(async () => {
    db?.close()
    db = null
    if (previousKgHome === undefined) delete process.env.KG_HOME
    else process.env.KG_HOME = previousKgHome
    if (kgHome) await fs.rm(kgHome, { recursive: true, force: true })
    kgHome = null
  })

  it('leaves demo ingests in raw without a digest', async () => {
    const result = await ingest(
      { kind: 'text', text: PASSAGE_TEXT },
      context(db!, { demoMode: true }),
    )

    const source = readSource(db!)
    expect(source?.status).toBe('raw')
    expect(source?.status_error).toBeNull()
    expect(source?.digest).toBeNull()
    expect(source?.processed_at).toBeGreaterThan(0)
    expect(result.receipts[0]?.digest).toBe(false)
  })

  it('其他网址的无知识点资料不能被同内容导入删除', async () => {
    const input = { kind: 'text' as const, text: PASSAGE_TEXT }
    const first = await ingest(input, context(db!))
    const oldId = first.receipts[0]!.sourceId
    db!.run("UPDATE source SET uri='https://example.org/old' WHERE id=?", oldId)
    db!.run("INSERT INTO judgment(id,source_id,text,written_at) VALUES('j',?,'保留',1)", oldId)
    await ingest(input, context(db!))
    expect(db!.get("SELECT source_id FROM judgment WHERE id='j'")?.source_id).toBe(oldId)
  })

  it('同一份原文再次导入时，迁移已有判断并保留可用的阅读位置', async () => {
    const input = { kind: 'text' as const, text: PASSAGE_TEXT }
    const first = await ingest(input, context(db!))
    const oldId = first.receipts[0]!.sourceId
    db!.run("INSERT INTO judgment(id,source_id,text,written_at) VALUES('j',?,'保留',1)", oldId)
    db!.run("INSERT INTO reading_state SELECT source_id,id,'zh',1 FROM passage WHERE source_id=? LIMIT 1", oldId)
    const next = (await ingest(input, context(db!))).receipts[0]!.sourceId
    expect(db!.get("SELECT source_id FROM judgment WHERE id='j'")?.source_id).toBe(next)
    expect(db!.get('SELECT r.source_id FROM reading_state r JOIN passage p ON p.id=r.passage_id')?.source_id).toBe(next)
    expect(db!.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('显式重新整理以原编号为准，新数据提交前旧链接可读，保留手工修改', async () => {
    const input = { kind: 'text' as const, text: PASSAGE_TEXT }
    const id = (await ingest(input, context(db!))).receipts[0]!.sourceId
    db!.run(`UPDATE source SET uri='https://example.org/old',body_override='手改正文',
      body_edited_at=2,digest='手改导读',digest_edited_at=3,report='手改报告',report_edited_at=4 WHERE id=?`, id)
    const result = await ingest(input, context(db!, {replacementFor:id}))
    const next = result.receipts[0]!.sourceId
    expect(db!.get('SELECT uri,body_override,digest,report FROM source WHERE id=?', next)).toEqual({
      uri:'https://example.org/old',body_override:'手改正文',digest:'手改导读',report:'手改报告'
    })
    expect(db!.get('SELECT 1 FROM source WHERE id=?', id)).toBeUndefined()
    expect(db!.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('重新整理失败不隐藏旧资料、不清除同网址的另一个版本', async () => {
    const input = { kind:'text' as const, text:PASSAGE_TEXT }
    const id = (await ingest(input, context(db!))).receipts[0]!.sourceId
    db!.exec(`INSERT INTO source(id,uri,kind,fetched_at,content_hash,raw_path,created_at)
      VALUES('other','paste://inline','text',1,'other','',1);
      CREATE TRIGGER refuse BEFORE DELETE ON source WHEN old.id='${id}'
      BEGIN SELECT RAISE(ABORT,'停止替换'); END`)
    await expect(ingest(input, context(db!, {replacementFor:id}))).rejects.toThrow('停止替换')
    expect(db!.all("SELECT id FROM source WHERE uri='paste://inline'")).toHaveLength(2)
    expect(db!.get("SELECT 1 FROM source WHERE uri LIKE 'retry:%'")).toBeUndefined()
  })

  it('creates a new source instead of treating a processing source as a duplicate', async () => {
    extractMode.mode = 'fake'
    const first = await ingest(
      { kind: 'text', text: PASSAGE_TEXT },
      context(db!, { demoMode: true }),
    )
    const oldId = first.receipts[0]?.sourceId
    expect(oldId).toBeTruthy()
    db!.run(
      `UPDATE source SET status = 'processing', uri = 'retry:' || id WHERE id = ?`,
      oldId,
    )

    const second = await ingest(
      { kind: 'text', text: PASSAGE_TEXT },
      context(db!, { demoMode: true }),
    )

    expect(second.receipts[0]?.duplicate).toBe(false)
    expect(second.receipts[0]?.sourceId).not.toBe(oldId)
    expect(
      db!.get<{ n: number }>('SELECT COUNT(*) n FROM source')?.n,
    ).toBe(2)
  })

  it('marks ready when the injected digest succeeds', async () => {
    extractMode.mode = 'fake'
    const result = await ingest(
      { kind: 'text', text: PASSAGE_TEXT },
      context(db!, {
        runtime: usableRuntime(),
        digest: async (innerDb, sourceId) => {
          innerDb.run(
            'UPDATE source SET digest = ?, digest_version = ? WHERE id = ?',
            JSON.stringify(DIGEST),
            'digest@v1',
            sourceId,
          )
          return DIGEST
        },
      }),
    )

    const source = readSource(db!)
    expect(source?.status).toBe('ready')
    expect(source?.status_error).toBeNull()
    expect(source?.digest).not.toBeNull()
    expect(JSON.parse(source!.digest!)).toEqual(DIGEST)
    expect(source?.processed_at).toBeGreaterThan(0)
    expect(result.receipts[0]?.digest).toBe(true)
    const run = db!.get<{ prompt_version: string; status: string }>(
      'SELECT prompt_version, status FROM extraction_run ORDER BY started_at DESC LIMIT 1',
    )
    expect(run?.prompt_version).toBe(EXTRACT_VERSION)
    expect(run?.status).toBe('ok')
  })

  it('marks failed with the error when extraction throws after the source is created', async () => {
    extractMode.mode = 'fail'

    await expect(
      ingest(
        { kind: 'text', text: PASSAGE_TEXT },
        context(db!, { runtime: usableRuntime() }),
      ),
    ).rejects.toThrow(/抽取失败/)

    const source = readSource(db!)
    expect(source).toBeDefined()
    expect(source?.status).toBe('failed')
    expect(source?.status_error).toBeTruthy()
    expect(source?.digest).toBeNull()
    const run = db!.get<{ status: string; finished_at: number | null }>(
      'SELECT status, finished_at FROM extraction_run ORDER BY started_at DESC LIMIT 1',
    )
    expect(run?.status).toBe('failed')
    expect(run?.finished_at).toBeGreaterThan(0)
  })

  it('rejects a parse failure before a source row exists', async () => {
    const missing = path.join(kgHome!, 'missing.txt')

    await expect(
      ingest({ kind: 'file', path: missing }, context(db!)),
    ).rejects.toThrow(/文件不存在/)

    expect(readSource(db!)).toBeUndefined()
  })

  it('falls back to raw with a digest error when digest generation fails', async () => {
    extractMode.mode = 'fake'

    await ingest(
      { kind: 'text', text: PASSAGE_TEXT },
      context(db!, {
        runtime: usableRuntime(),
        digest: async () => null,
      }),
    )

    const source = readSource(db!)
    expect(source?.status).toBe('raw')
    expect(source?.status_error).toBe('导读生成失败')
    expect(source?.digest).toBeNull()
    expect(source?.processed_at).toBeGreaterThan(0)
  })

  it('keeps ingests in raw when no model is available', async () => {
    await ingest({ kind: 'text', text: PASSAGE_TEXT }, context(db!))

    const source = readSource(db!)
    expect(source?.status).toBe('raw')
    expect(source?.status_error).toBeNull()
    expect(source?.digest).toBeNull()
  })
})
