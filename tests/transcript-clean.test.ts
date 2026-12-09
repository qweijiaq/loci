import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { cleanTranscript, cleanTranscriptFor } from '../src/core/pipeline/transcript-clean.js'
import { buildTranscriptDigest } from '../src/core/pipeline/transcript-digest.js'
import type { LlmRequest } from '../src/core/ai/llm.js'
import { searchText } from '../src/core/util/tokenize.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function seed(
  sourceId: string,
  passages: string[],
  meta: Record<string, unknown> = { platform: 'bilibili', source: 'asr' },
): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at, meta)
     VALUES (?, ?, 'video', '测试视频', ?, ?, ?, 'raw', ?, ?)`,
    sourceId,
    `https://www.bilibili.com/video/${sourceId}`,
    now,
    `h-${sourceId}`,
    `/tmp/${sourceId}`,
    now,
    JSON.stringify(meta),
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
     VALUES (?, ?, 'extract', 'mock', 'mock', 'extract@v1', 'local', 'ok', ?)`,
    `run-${sourceId}`,
    sourceId,
    now,
  )
  passages.forEach((text, index) => {
    db.run(
      `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, start_ms, end_ms, modality, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'text', ?)`,
      `p-${sourceId}-${index}`,
      sourceId,
      index,
      text,
      searchText(text),
      text.length,
      index * 5000,
      index * 5000 + 4000,
      now,
    )
  })
}

const opts = { runtime: {} as never, modelRef: 'mock:model' }

describe('cleanTranscript', () => {
  it('缝合碎片并落库 transcript_clean，模型输入含已求证的术语修正', async () => {
    seed('s1', [
      '今天聊 A派克 的会晤成果，很多值得关注的细节被语音转写切碎了，',
      '比如这句话本来是一句完整的话，被拆成了两段显示，读起来非常不连贯，',
      '我们需要把这样的碎片重新缝合起来，让读者能看到流畅的转写整理稿，',
      '同时保证不改变讲述者的原意，也不添加转写里没有的任何新信息。',
    ])
    db.run(
      `UPDATE source SET meta = json_set(meta, '$.termCorrections', json(?)) WHERE id = 's1'`,
      JSON.stringify([
        { from: 'A派克', to: 'APEC', evidence: '标题', status: 'supported' },
      ]),
    )
    const prompts: string[] = []
    const fake = async (req: LlmRequest<unknown>) => {
      prompts.push(String(req.prompt))
      return { text: (req.prompt.split('碎屑）：\n')[1] ?? '') + '，内容连贯。' }
    }
    const out = await cleanTranscript(db, 's1', { ...opts, generateJson: fake as never })
    expect(out).toContain('APEC')
    expect(prompts[0]).toContain('APEC')
    const row = db.get<{ transcript_clean: string | null }>(
      'SELECT transcript_clean FROM source WHERE id = ?',
      's1',
    )
    expect(row?.transcript_clean).toContain('内容连贯')
  })

  it('字幕来源跳过，不产出整理稿', async () => {
    seed('s2', ['一'.repeat(200), '二'.repeat(200)], { source: 'subtitle' })
    let called = false
    const out = await cleanTranscript(db, 's2', {
      ...opts,
      generateJson: (async () => {
        called = true
        return { text: 'x' }
      }) as never,
    })
    expect(out).toBeNull()
    expect(called).toBe(false)
  })

  it('过短转写不值得整理', async () => {
    seed('s3', ['太短了'])
    const out = await cleanTranscript(db, 's3', {
      ...opts,
      generateJson: (async () => ({ text: 'x' })) as never,
    })
    expect(out).toBeNull()
  })

  it('模型失败返回 null，不覆盖已有整理稿', async () => {
    seed('s4', ['一'.repeat(200), '二'.repeat(200)])
    db.run(`UPDATE source SET transcript_clean = '旧整理稿' WHERE id = 's4'`)
    const out = await cleanTranscript(db, 's4', {
      ...opts,
      generateJson: (async () => {
        throw new Error('boom')
      }) as never,
    })
    expect(out).toBeNull()
    const row = db.get<{ transcript_clean: string | null }>(
      'SELECT transcript_clean FROM source WHERE id = ?',
      's4',
    )
    expect(row?.transcript_clean).toBe('旧整理稿')
  })

  it('cleanTranscriptFor 优先整理稿、无则回退', () => {
    seed('s5', ['一'.repeat(200), '二'.repeat(200)])
    expect(cleanTranscriptFor(db, 's5', '回退文本')).toBe('回退文本')
    db.run(`UPDATE source SET transcript_clean = '整理文本' WHERE id = 's5'`)
    expect(cleanTranscriptFor(db, 's5', '回退文本')).toBe('整理文本')
  })

  it('手改正文（body_override）优先级最高，重生成导读/精读读到改后版本', () => {
    seed('s6', ['一'.repeat(200)])
    db.run(`UPDATE source SET transcript_clean = '整理文本' WHERE id = 's6'`)
    db.run(`UPDATE source SET body_override = '人工校订后的正文' WHERE id = 's6'`)
    expect(cleanTranscriptFor(db, 's6', '回退文本')).toBe('人工校订后的正文')
  })
})

describe('整理稿优先锚定', () => {
  it('有 transcript_clean 时模型读整理稿、引语映射回原始碎片入库', async () => {
    seed('s7', ['前半句讲述一致性哈希适合', '均匀打散的场景很多团队误解了这一点'])
    db.run(
      `UPDATE source SET transcript_clean = ? WHERE id = 's7'`,
      '前半句讲述一致性哈希适合均匀打散的场景，但很多团队误解了这一点，实际落地时还要看访问模式。' +
        '很多人以为分库分表能解决所有性能问题，这个想法是不对的。' +
        '正确的做法是先判断访问模式，再选择合适的分片策略，避免为了分库而分库带来的跨库事务的大麻烦，这一点非常关键。',
    )
    let promptSeen = ''
    const fake = async (req: LlmRequest<unknown>) => {
      promptSeen = String(req.prompt)
      return {
        tldr: '讲了分片策略选型。',
        learnings: [
          {
            text: '一致性哈希适合均匀打散，但常被误解',
            quote: '前半句讲述一致性哈希适合均匀打散的场景，但很多团队误解了这一点',
          },
        ],
        facts: [],
        opinions: [],
        limitations: [],
        worthReading: 'read_original',
        readingMinutes: 5,
        suggestedQuestions: [],
      }
    }
    const digest = await buildTranscriptDigest(db, 's7', {
      runtime: {} as never,
      modelRef: 'mock:m',
      generateJson: fake as never,
    })
    expect(promptSeen).toContain('但很多团队误解了这一点，实际落地')
    expect(digest?.learnings.length).toBe(1)
    const claim = db.get<{ quote: string; passage_id: string }>(
      `SELECT c.quote, c.passage_id FROM claim c
       JOIN passage p ON p.id = c.passage_id WHERE p.source_id = 's7'`,
    )
    // 入库引语必须是原始碎片里的逐字文本
    expect(claim?.passage_id).toBe('p-s7-0')
    expect(claim!.quote.length).toBeGreaterThan(0)
    const hostText = db.get<{ text: string }>(
      'SELECT text FROM passage WHERE id = ?',
      claim!.passage_id,
    )!.text
    // 入库引语逐字存在于宿主原始片段中
    expect(hostText.includes(claim!.quote)).toBe(true)
  })
})

describe('跨碎片引语锚定', () => {
  it('引语横跨两个碎片段时挂到起点段而不是丢弃', async () => {
    seed('s6', [
      '前半句讲述一致性哈希适合',
      '均匀打散且扩容平滑的场景',
      '而 range 分表适合按时间范围查询较多的情况，别为了分库而分库。',
    ])
    const fake = async () => ({
      tldr: '讲了分片策略选型。',
      learnings: [
        {
          text: '一致性哈希适合均匀打散场景',
          // 完整引语横跨第 0、1 段的拼接文本
          quote: '一致性哈希适合 均匀打散且扩容平滑的场景'.replace(' ', ''),
        },
      ],
      facts: [],
      opinions: [],
      limitations: [],
      worthReading: 'read_original',
      readingMinutes: 5,
      suggestedQuestions: [],
    })
    const digest = await buildTranscriptDigest(db, 's6', {
      runtime: {} as never,
      modelRef: 'mock:m',
      generateJson: fake as never,
    })
    // 「一致性哈希适合均匀打散且扩容平滑的场景」在原始拼接文本中可定位（跨段），
    // 单段内找不到 → 走新的夹取路径，条目保留
    expect(digest).not.toBeNull()
    expect(digest!.learnings.length).toBe(1)
    const claims = db.all<{ quote: string; passage_id: string }>(
      `SELECT c.quote, c.passage_id FROM claim c
       JOIN passage p ON p.id = c.passage_id WHERE p.source_id = 's6'`,
    )
    expect(claims.length).toBe(1)
    expect(claims[0]?.passage_id).toBe('p-s6-0')
    expect((claims[0]?.quote ?? '').length).toBeGreaterThan(0)
  })
})
