import { afterEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import {
  generateDigest,
  validateDigest,
  type DigestOptions,
} from '../src/core/pipeline/digest.js'

const GENERIC_QUESTIONS = [
  '这篇的核心结论是什么？',
  '哪些说法有原文依据？',
  '这篇和我存过的内容有什么冲突？',
]

const VALID_CLAIM_IDS = new Set(['c1', 'c2', 'c3'])

function validRaw() {
  return {
    tldr: '这篇讲了三件事。',
    learnings: [{ text: '学习点一', claimIds: ['c1'] }],
    facts: [{ text: '事实一', claimIds: ['c2'] }],
    opinions: [{ text: '观点一', claimIds: ['c1', 'c2'] }],
    limitations: ['样本很小'],
    worthReading: 'read_original',
    readingMinutes: 8,
    suggestedQuestions: ['q1', 'q2', 'q3'],
  }
}

function seedSource(
  db: Db,
  claims: Array<{ id: string; text: string; salience?: number; kind?: string }>,
): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at)
     VALUES ('s1', 'paste://digest', 'text', '测试资料', ?, 'h-digest', '/tmp/digest', ?)`,
    now,
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
     VALUES ('r1', 's1', 'extract', 'mock', 'rules', 'v1', '0.1', ?)`,
    now,
  )
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, section_path, created_at)
     VALUES ('p1', 's1', 0, '测试段落。', '', 0, 5, '[]', ?)`,
    now,
  )
  claims.forEach((claim, index) => {
    db.run(
      `INSERT INTO claim
         (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
          kind, confidence, salience, fingerprint, created_at)
       VALUES (?, 'p1', 'r1', ?, 0, ?, ?, '', ?, 0.9, ?, ?, ?)`,
      claim.id,
      claim.text,
      claim.text.length,
      claim.text,
      claim.kind ?? 'fact',
      claim.salience ?? 0.5,
      `fp-${claim.id}`,
      now + index,
    )
  })
}

type FakeJson = NonNullable<DigestOptions['generateJson']>

interface CapturedRequest {
  prompt: string
  promptVersion: string
  modelRef: string
}

function fakeJson(
  result: unknown,
  capture?: (request: CapturedRequest) => void,
): FakeJson {
  return (async (request: CapturedRequest) => {
    capture?.(request)
    if (result instanceof Error) throw result
    return result
  }) as FakeJson
}

function options(json: FakeJson, extra: Partial<DigestOptions> = {}): DigestOptions {
  return {
    runtime: { connections: [] },
    modelRef: 'mock:model',
    generateJson: json,
    ...extra,
  }
}

describe('validateDigest', () => {
  it('keeps valid items and normalizes fields', () => {
    const digest = validateDigest(VALID_CLAIM_IDS, validRaw())

    expect(digest).not.toBeNull()
    expect(digest?.tldr).toBe('这篇讲了三件事。')
    expect(digest?.learnings).toEqual([{ text: '学习点一', claimIds: ['c1'] }])
    expect(digest?.facts).toEqual([{ text: '事实一', claimIds: ['c2'] }])
    expect(digest?.opinions[0]?.claimIds).toEqual(['c1', 'c2'])
    expect(digest?.limitations).toEqual(['样本很小'])
    expect(digest?.worthReading).toBe('read_original')
    expect(digest?.readingMinutes).toBe(8)
    expect(digest?.suggestedQuestions).toEqual(['q1', 'q2', 'q3'])
  })

  it('preserves inferred marks', () => {
    const raw = validRaw() as Record<string, unknown>
    raw.learnings = [{ text: '综合得出的判断', claim_ids: ['c1', 'c2'], inferred: true }]
    const digest = validateDigest(VALID_CLAIM_IDS, raw)
    expect(digest?.learnings[0]?.inferred).toBe(true)
  })

  it('keeps conflicts with valid evidence and drops ones without', () => {
    const raw = validRaw() as Record<string, unknown>
    raw.conflicts = [
      { topic: '税负', a: { text: '甲', claim_ids: ['c1'] }, b: { text: '乙', claim_ids: ['c2'] } },
      { topic: '无效', a: { text: '甲', claim_ids: ['ghost'] }, b: { text: '乙', claim_ids: ['c2'] } },
    ]
    const digest = validateDigest(VALID_CLAIM_IDS, raw)
    expect(digest?.conflicts).toEqual([
      { topic: '税负', a: { text: '甲', claimIds: ['c1'] }, b: { text: '乙', claimIds: ['c2'] } },
    ])
  })

  it('filters invalid claim ids and drops items with no valid id', () => {
    const raw = validRaw()
    raw.learnings = [
      { text: '保留', claimIds: ['ghost', 'c1'] },
      { text: '丢弃', claimIds: ['ghost'] },
    ]

    const digest = validateDigest(VALID_CLAIM_IDS, raw)

    expect(digest?.learnings).toEqual([{ text: '保留', claimIds: ['c1'] }])
  })

  it('returns null when every learning, fact and opinion is dropped', () => {
    const raw = validRaw()
    raw.learnings = [{ text: '丢弃', claimIds: ['ghost'] }]
    raw.facts = []
    raw.opinions = []

    expect(validateDigest(VALID_CLAIM_IDS, raw)).toBeNull()
  })

  it('returns null when tldr is empty', () => {
    const raw = validRaw()
    raw.tldr = '   '

    expect(validateDigest(VALID_CLAIM_IDS, raw)).toBeNull()
  })

  it('fills the three generic questions when none are provided', () => {
    const raw = validRaw()
    raw.suggestedQuestions = []

    expect(validateDigest(VALID_CLAIM_IDS, raw)?.suggestedQuestions).toEqual(
      GENERIC_QUESTIONS,
    )
  })

  it('tops up fewer than three questions with generic ones', () => {
    const raw = validRaw()
    raw.suggestedQuestions = ['q1']

    const questions = validateDigest(VALID_CLAIM_IDS, raw)?.suggestedQuestions ?? []

    expect(questions[0]).toBe('q1')
    expect(questions.length).toBeGreaterThanOrEqual(3)
    expect(questions).toEqual(expect.arrayContaining(GENERIC_QUESTIONS))
  })

  it('falls back for invalid worthReading and clamps readingMinutes to at least 1', () => {
    const raw = validRaw()
    raw.worthReading = 'maybe' as never
    raw.readingMinutes = 0

    const digest = validateDigest(VALID_CLAIM_IDS, raw)

    expect(digest?.worthReading).toBe('summary_only')
    expect(digest?.readingMinutes).toBe(1)
  })

  it('truncates limitations to four non-empty strings', () => {
    const raw = validRaw()
    raw.limitations = ['一', '  ', '二', '三', '四', '五']

    expect(validateDigest(VALID_CLAIM_IDS, raw)?.limitations).toEqual(['一', '二', '三', '四'])
  })

  it('accepts the model wire format with snake_case keys', () => {
    const digest = validateDigest(VALID_CLAIM_IDS, {
      tldr: '一段总结。',
      learnings: [{ text: '学习点', claim_ids: ['c1'] }],
      facts: [],
      opinions: [],
      limitations: [],
      worth_reading: 'summary_only',
      reading_minutes: '7',
      suggested_questions: ['a'],
    })

    expect(digest?.learnings[0]?.claimIds).toEqual(['c1'])
    expect(digest?.readingMinutes).toBe(7)
    expect(digest?.suggestedQuestions.length).toBeGreaterThanOrEqual(3)
    expect(digest?.suggestedQuestions).toEqual(expect.arrayContaining(GENERIC_QUESTIONS))
  })
})

describe('generateDigest', () => {
  let db: Db | null = null

  afterEach(() => {
    db?.close()
    db = null
  })

  it.each([
    "digest='手改导读', digest_edited_at=9",
    "body_override='手改正文'",
    'removed_at=101',
  ])('refuses a late result if the source changed during the call (%s)', async change => {
    const library = db = openDb(':memory:')
    seedSource(library, [{ id: 'c1', text: '第一条知识点。' }, { id: 'c2', text: '第二条知识点。' }])
    const result = await generateDigest(library, 's1', options(fakeJson(validRaw(), () =>
      library.run(`UPDATE source SET ${change} WHERE id='s1'`))))
    expect(result).toBeNull()
    expect(library.get('SELECT digest_model FROM source')).toMatchObject({ digest_model:null })
    if (change.startsWith('digest')) expect(library.get('SELECT digest FROM source')).toMatchObject({ digest:'手改导读' })
  })

  it('does not replace an existing digest when the model fails', async () => {
    db = openDb(':memory:')
    seedSource(db, [{ id:'c1', text:'知识点一' }, { id:'c2', text:'知识点二' }])
    const old = JSON.stringify(validRaw())
    db.run("UPDATE source SET digest=?, digest_edited_at=7 WHERE id='s1'", old)
    expect(await generateDigest(db, 's1', options(fakeJson(new Error('unavailable'))))).toBeNull()
    expect(db.get('SELECT digest,digest_edited_at FROM source')).toEqual({ digest:old, digest_edited_at:7 })
  })

  it('writes a validated digest and metadata on success', async () => {
    db = openDb(':memory:')
    seedSource(db, [
      { id: 'c1', text: '第一条知识点。', salience: 0.9 },
      { id: 'c2', text: '第二条知识点。', salience: 0.8 },
    ])
    let captured: CapturedRequest | null = null

    const digest = await generateDigest(
      db,
      's1',
      options(
        fakeJson(
          {
            tldr: '核心总结。',
            learnings: [{ text: '学习点', claim_ids: ['c1'] }],
            facts: [{ text: '事实', claim_ids: ['c2'] }],
            opinions: [],
            limitations: ['样本小'],
            worth_reading: 'read_original',
            reading_minutes: 6,
            suggested_questions: ['一个问题？'],
          },
          (request) => {
            captured = request
          },
        ),
      ),
    )

    expect(digest).not.toBeNull()
    expect(captured).not.toBeNull()
    expect(captured!.promptVersion).toBe('digest@v1')
    expect(captured!.modelRef).toBe('mock:model')
    expect(captured!.prompt).toContain('c1')
    expect(captured!.prompt).toContain('c2')

    const row = db.get<{
      digest: string | null
      digest_model: string | null
      digest_version: string | null
      processed_at: number | null
    }>('SELECT digest, digest_model, digest_version, processed_at FROM source WHERE id = ?', 's1')

    expect(row?.digest_version).toBe('digest@v1')
    expect(row?.digest_model).toBe('mock:model')
    expect(row?.processed_at).toBeGreaterThan(0)
    expect(JSON.parse(row!.digest!)).toEqual(digest)
  })

  it('falls back to an extractive digest when the model fails', async () => {
    db = openDb(':memory:')
    seedSource(db, [
      { id: 'c1', text: '第一条知识点。' },
      { id: 'c2', text: '第二条知识点。' },
    ])

    const digest = await generateDigest(db, 's1', options(fakeJson(new Error('boom'))))

    expect(digest).not.toBeNull()
    expect(digest?.learnings.length).toBeGreaterThan(0)
    const row = db.get<{ digest: string | null; digest_model: string | null; digest_version: string | null }>(
      'SELECT digest, digest_model, digest_version FROM source WHERE id = ?',
      's1',
    )
    expect(row?.digest).not.toBeNull()
    expect(row?.digest_model).toBe('extractive')
    expect(row?.digest_version).toBe('digest-extractive@v1')
  })

  it('falls back to an extractive digest when citations cannot be validated', async () => {
    db = openDb(':memory:')
    seedSource(db, [
      { id: 'c1', text: '第一条知识点。' },
      { id: 'c2', text: '第二条知识点。' },
    ])

    const digest = await generateDigest(
      db,
      's1',
      options(
        fakeJson({
          tldr: '核心总结。',
          learnings: [{ text: '凭空捏造', claim_ids: ['ghost'] }],
          facts: [],
          opinions: [],
          limitations: [],
          worth_reading: 'summary_only',
          reading_minutes: 3,
          suggested_questions: [],
        }),
      ),
    )

    expect(digest).not.toBeNull()
    expect(digest?.limitations[0]).toContain('原文')
    expect(
      db.get<{ digest_model: string | null }>('SELECT digest_model FROM source WHERE id = ?', 's1')
        ?.digest_model,
    ).toBe('extractive')
  })

  it('does not call the model with fewer than two claims', async () => {
    db = openDb(':memory:')
    seedSource(db, [{ id: 'c1', text: '只有一条知识点。' }])
    let called = false

    const digest = await generateDigest(
      db,
      's1',
      options(
        fakeJson(validRaw(), () => {
          called = true
        }),
      ),
    )

    expect(digest).toBeNull()
    expect(called).toBe(false)
  })

  it('skips generation in demo mode', async () => {
    db = openDb(':memory:')
    seedSource(db, [
      { id: 'c1', text: '第一条知识点。' },
      { id: 'c2', text: '第二条知识点。' },
    ])
    let called = false

    const digest = await generateDigest(
      db,
      's1',
      options(
        fakeJson(validRaw(), () => {
          called = true
        }),
        { demoMode: true },
      ),
    )

    expect(digest).toBeNull()
    expect(called).toBe(false)
  })

  it('sends at most 24 claims ordered by salience', async () => {
    db = openDb(':memory:')
    const claims = Array.from({ length: 45 }, (_, index) => ({
      id:
        index === 0
          ? 'top-claim'
          : index === 44
            ? 'dropped-claim'
            : `claim-${String(index).padStart(2, '0')}`,
      text: `知识点 ${index}。`,
      salience: 1 - index * 0.01,
    }))
    seedSource(db, claims)
    let prompt = ''

    await generateDigest(
      db,
      's1',
      options(
        fakeJson(
          {
            tldr: '核心总结。',
            learnings: [{ text: '学习点', claim_ids: ['top-claim'] }],
            facts: [],
            opinions: [],
            limitations: [],
            worth_reading: 'summary_only',
            reading_minutes: 1,
            suggested_questions: [],
          },
          (request) => {
            prompt = request.prompt
          },
        ),
      ),
    )

    expect(prompt).toContain('top-claim')
    expect(prompt).not.toContain('dropped-claim')
    expect((prompt.match(/\n\[[^\]]+\]/g) ?? []).length).toBe(24)
  })
})
