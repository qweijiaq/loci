import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import {
  applyCorrections,
  correctTranscriptTerms,
  transcriptCorrections,
} from '../src/core/pipeline/transcript-correct.js'
import { buildTranscriptDigest } from '../src/core/pipeline/transcript-digest.js'
import { usesTranscriptPipeline } from '../src/core/pipeline/transcript-digest.js'
import type { LlmRequest } from '../src/core/ai/llm.js'
import { searchText } from '../src/core/util/tokenize.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function seedMedia(sourceId: string, passages: Array<{ text: string; startMs: number }>): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at, meta)
     VALUES (?, ?, 'video', 'B站视频', ?, ?, ?, 'ready', ?, ?)`,
    sourceId,
    `https://www.bilibili.com/video/${sourceId}`,
    now,
    `h-${sourceId}`,
    `/tmp/${sourceId}`,
    now,
    JSON.stringify({ platform: 'bilibili', source: 'asr' }),
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
     VALUES (?, ?, 'extract', 'mock', 'mock', 'extract@v2', 'local', 'ok', ?)`,
    `run-${sourceId}`,
    sourceId,
    now,
  )
  passages.forEach((p, index) => {
    db.run(
      `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, start_ms, end_ms, modality, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'text', ?)`,
      `p-${sourceId}-${index}`,
      sourceId,
      index,
      p.text,
      searchText(p.text),
      p.text.length,
      p.startMs,
      p.startMs + 60_000,
      now,
    )
  })
}

describe('transcript term correction (M2)', () => {
  it('stores corrections and applies only supported ones, keeping a reverse map', async () => {
    seedMedia('m1', [{ text: '传没行么很好用，盖泡面也行。这一句是为了让转写长度达到术语求证的最低门槛而补充的说明文字，实际视频转写通常远长于此。', startMs: 0 }])
    const fake = async (req: LlmRequest<unknown>) => ({
      corrections: [
        { from: '传没行么', to: 'Transformer', evidence: '标题含 Transformer', status: 'supported' },
        { from: '盖泡面', to: 'GPU', evidence: '仅凭发音猜测', status: 'candidate' },
      ],
    })
    const count = await correctTranscriptTerms(db, 'm1', {
      runtime: { connections: [] },
      modelRef: 'mock:strong',
      generateJson: fake as never,
    })
    expect(count).toBe(2)
    const stored = transcriptCorrections(db, 'm1')
    expect(stored).toHaveLength(2)

    const applied = applyCorrections('传没行么很好用，盖泡面也行。', stored)
    expect(applied.text).toBe('Transformer很好用，盖泡面也行。')
    expect(applied.reverse.get('Transformer')).toBe('传没行么')
    expect(applied.reverse.has('GPU')).toBe(false)
  })

  it('does not let a later correction rewrite an already-corrected name (no IO loop)', () => {
    const stored = [
      { from: 'Ori Studio', to: 'Oyo Studio', evidence: '', status: 'supported' as const },
      { from: 'Oyo Studio', to: 'Ori Studio', evidence: '', status: 'supported' as const },
    ]
    const applied = applyCorrections('我在开发 Ori Studio，也用 Oyo Studio 录屏。', stored)
    // 正确写法 Oyo Studio 一旦产生，就不能被反向改回 Ori Studio
    expect(applied.text).toBe('我在开发 Oyo Studio，也用 Oyo Studio 录屏。')
    expect(applied.text).not.toContain('Ori Studio')
  })

  it('skips correction when the source already has subtitles', async () => {
    seedMedia('m2', [{ text: '已有字幕内容。', startMs: 0 }])
    db.run(
      `UPDATE source SET meta = ? WHERE id = ?`,
      JSON.stringify({ platform: 'bilibili', source: 'subtitle' }),
      'm2',
    )
    let called = false
    const count = await correctTranscriptTerms(db, 'm2', {
      runtime: { connections: [] },
      modelRef: 'mock:strong',
      generateJson: (async () => {
        called = true
        return { corrections: [] }
      }) as never,
    })
    expect(count).toBe(0)
    expect(called).toBe(false)
  })
})

describe('transcript-level digest (M1)', () => {
  it('routes video/audio through the transcript pipeline', () => {
    expect(usesTranscriptPipeline('video')).toBe(true)
    expect(usesTranscriptPipeline('audio')).toBe(true)
    expect(usesTranscriptPipeline('web')).toBe(false)
  })

  it.each(['unmatched', 'edited', 'removed'])('rolls back incomplete transcript results (%s)', async reason => {
    seedMedia('late', [{ text:'第一段内容是如何反复练习。',startMs:0 }])
    const run = async () => {
      if (reason === 'edited') db.run("UPDATE source SET body_override='手改后的内容' WHERE id='late'")
      if (reason === 'removed') db.run("UPDATE source SET removed_at=12 WHERE id='late'")
      return {
        tldr:'练习要点', facts:[], opinions:[{ text:'观点',quote:'第一段内容是如何反复练习' }],
        learnings:[{ text:'练习',quote: reason==='unmatched' ? '原文里不存在的这段话' : '第一段内容是如何反复练习' }],
        limitations:[], worthReading:'summary_only', readingMinutes:2, suggestedQuestions:[],
      }
    }
    const result = await buildTranscriptDigest(db, 'late', {
      runtime:{ connections:[] }, modelRef:'mock:strong', generateJson:run as never,
    })
    expect(result).toBeNull()
    expect(db.all("SELECT id FROM extraction_run WHERE source_id='late' AND stage='transcript'")).toEqual([])
    expect(db.all("SELECT id FROM claim WHERE text IN ('观点','练习')")).toEqual([])
  })

  it('builds digest + verbatim-anchored claims from one full-transcript call', async () => {
    seedMedia('d1', [
      { text: '传没行么的核心是并行处理整个序列。', startMs: 0 },
      { text: '第二段讲了位置编码的必要性，这段没有要点。', startMs: 60_000 },
    ])
    // 先落一条 supported 纠错
    db.run(
      `UPDATE source SET meta = ? WHERE id = ?`,
      JSON.stringify({
        platform: 'bilibili',
        source: 'asr',
        termCorrections: [
          { from: '传没行么', to: 'Transformer', evidence: '标题', status: 'supported' },
        ],
      }),
      'd1',
    )

    const fake = async () => ({
      tldr: '在解决Transformer为什么能并行处理序列的问题——答案是自注意力放弃了循环结构。',
      learnings: [
        { text: 'Transformer 可以并行处理整个序列', quote: 'Transformer的核心是并行处理整个序列' },
        { text: '位置编码是必要的补充', quote: '完全不在原文里的一句话' },
      ],
      facts: [{ text: '自注意力放弃了循环结构', quote: '第二段讲了位置编码的必要性' }],
      opinions: [],
      limitations: ['样例内容较短'],
      worthReading: 'summary_only',
      readingMinutes: 2,
      suggestedQuestions: ['位置编码怎么加？'],
    })
    const digest = await buildTranscriptDigest(db, 'd1', {
      runtime: { connections: [] },
      modelRef: 'mock:strong',
      generateJson: fake as never,
    })
    expect(digest).not.toBeNull()
    // 幻觉 quote 被丢弃，纠错后的 quote 反向映射回原文并逐字命中
    expect(digest!.learnings).toHaveLength(1)
    expect(digest!.facts).toHaveLength(1)
    const claims = db.all<{ quote: string; passage_id: string }>(
      `SELECT c.quote, c.passage_id FROM claim c JOIN passage p ON p.id = c.passage_id WHERE p.source_id = 'd1'`,
    )
    expect(claims).toHaveLength(2)
    for (const claim of claims) {
      const text = db.get<{ text: string }>('SELECT text FROM passage WHERE id = ?', claim.passage_id)!.text
      expect(text).toContain(claim.quote) // 逐字命中原始转写
    }
    const stored = db.get<{ digest_version: string | null; digest_model: string | null }>(
      'SELECT digest_version, digest_model FROM source WHERE id = ?',
      'd1',
    )
    expect(stored?.digest_version).toContain('transcript')
  })
})

// —— 分支集成测试用独立 mock，放单独文件避免污染本文件的模块图 ——
