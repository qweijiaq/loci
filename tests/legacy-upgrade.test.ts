import { describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { listLegacySources, upgradeLegacySource } from '../src/core/pipeline/legacy-upgrade.js'

function seed(db: Db): { sourceId: string; claimId: string } {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    's1',
    'paste://demo',
    'text',
    '旧资料',
    now,
    'hash',
    '/tmp/raw',
    'raw',
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    'r1',
    's1',
    'extract',
    'mock',
    'mock',
    'extract@v2',
    'local',
    'ok',
    now,
  )
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    'p1',
    's1',
    0,
    '自注意力本身没有顺序概念，需要位置编码。',
    '自注意力 本身 没有 顺序 概念 需要 位置 编码',
    0,
    25,
    now,
  )
  db.run(
    `INSERT INTO claim (
       id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
       kind, confidence, salience, derivation_depth, fingerprint, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    'c1',
    'p1',
    'r1',
    '自注意力本身没有顺序概念',
    0,
    12,
    '自注意力本身没有顺序概念',
    '自注意力 顺序 概念',
    'fact',
    0.9,
    0.9,
    0,
    'fp1',
    now,
  )
  db.run(
    `INSERT INTO claim (
       id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
       kind, confidence, salience, derivation_depth, fingerprint, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    'c2',
    'p1',
    'r1',
    '需要位置编码',
    13,
    19,
    '需要位置编码补充顺序信息',
    '需要 位置 编码 顺序',
    'fact',
    0.9,
    0.8,
    0,
    'fp2',
    now,
  )
  return { sourceId: 's1', claimId: 'c1' }
}

describe('legacy upgrade', () => {
  it('lists only sources with claims and no digest', () => {
    const db = openDb(':memory:')
    seed(db)
    expect(listLegacySources(db).map((item) => item.id)).toEqual(['s1'])

    db.run(`UPDATE source SET digest = '{}' WHERE id = 's1'`)
    expect(listLegacySources(db)).toEqual([])
    db.close()
  })

  it('writes digest and marks ready without touching claims', async () => {
    const db = openDb(':memory:')
    const { sourceId, claimId } = seed(db)

    const ok = await upgradeLegacySource(db, sourceId, {
      runtime: { connections: [] },
      modelRef: 'mock:m',
      generateJson: (async () => ({
        
        tldr: '自注意力没有顺序概念，需要位置编码。',
        learnings: [{ text: '需要位置编码', claim_ids: [claimId] }],
        facts: [],
        opinions: [],
        limitations: [],
        worth_reading: 'read_original',
        reading_minutes: 3,
        suggested_questions: [],
      })) as never,
    })

    expect(ok).toBe(true)
    const row = db.get<{ status: string; digest: string | null }>(
      'SELECT status, digest FROM source WHERE id = ?',
      sourceId,
    )
    expect(row?.status).toBe('ready')
    expect(row?.digest).toContain('位置编码')
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM claim')?.n).toBe(2)
    db.close()
  })

  it('falls back to an extractive digest when the model fails', async () => {
    const db = openDb(':memory:')
    const { sourceId } = seed(db)
    const ok = await upgradeLegacySource(db, sourceId, {
      runtime: { connections: [] },
      modelRef: 'mock:m',
      generateJson: (async () => {
        throw new Error('model down')
      }) as never,
    })
    expect(ok).toBe(true)
    const row = db.get<{ status: string; digest_model: string | null }>(
      'SELECT status, digest_model FROM source WHERE id = ?',
      sourceId,
    )
    expect(row?.status).toBe('ready')
    expect(row?.digest_model).toBe('extractive')
    db.close()
  })
})
