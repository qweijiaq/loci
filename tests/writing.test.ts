import { describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import {
  auditArticle,
  draftArticle,
  outlineArticle,
  rewriteSection,
  suggestHeadings,
  suggestTransitions,
  type WritingOptions,
} from '../src/core/writing/article.js'

function seed(db: Db): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, digest, created_at)
     VALUES ('s1','paste://write','text','写作资料',?, 'h-write', '/tmp/write', 'ready', ?, ?)`,
    now,
    JSON.stringify({ tldr: '这是一份写作资料。', learnings: [{ text: '关键结论' }] }),
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
     VALUES ('r1','s1','extract','mock','mock','extract@v2','local',?)`,
    now,
  )
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES ('p1','s1',0,'关键结论是 A 会带来 B。','关键 结论',0,12,?)`,
    now,
  )
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
       kind, confidence, salience, derivation_depth, fingerprint, created_at)
     VALUES ('c1','p1','r1','关键结论是 A 会带来 B。',0,12,'关键结论是 A 会带来 B。','关键 结论',
       'fact',0.9,0.9,0,'fp-write',?)`,
    now,
  )
}

function options(overrides: Partial<WritingOptions> = {}): WritingOptions {
  return {
    runtime: { connections: [] },
    modelRef: 'mock:model',
    ...overrides,
  }
}

describe('article writing', () => {
  it('generates an outline and drops points without valid evidence', async () => {
    const db = openDb(':memory:')
    seed(db)

    const outline = await outlineArticle(db, ['s1'], '测试主题', options({
      generateJson: (async () => ({
        title: '测试标题',
        thesis: '核心论点',
        sections: [
          {
            title: '第一节',
            points: [
              { text: '有效要点', claim_ids: ['c1', 'ghost'] },
              { text: '无依据要点', claim_ids: ['ghost'] },
            ],
          },
          { title: '空节', points: [] },
        ],
      })) as never,
    }))

    expect(outline.title).toBe('测试标题')
    expect(outline.sections).toHaveLength(1)
    expect(outline.sections[0]?.points).toEqual([{ text: '有效要点', claimIds: ['c1'] }])
    db.close()
  })

  it('strips citations that are not part of the selected sources', async () => {
    const db = openDb(':memory:')
    seed(db)

    const outline = {
      title: '标题',
      thesis: '论点',
      sections: [
        { title: '一节', points: [{ text: '要点', claimIds: ['c1'] }] },
      ],
    }
    const draft = await draftArticle(db, ['s1'], outline, options({
      generateMarkdown: (async () => '# 标题\n\n事实 [claim:c1]，假的 [claim:ghost]。') as never,
    }))

    expect(draft.markdown).toContain('[claim:c1]')
    expect(draft.markdown).not.toContain('ghost')
    expect(draft.claims[0]?.claimId).toBe('c1')
    db.close()
  })

  it('rewrites one section and strips headings and invalid citations', async () => {
    const db = openDb(':memory:')
    seed(db)

    const section = {
      title: '一节',
      points: [{ text: '要点', claimIds: ['c1'] }],
    }
    const result = await rewriteSection(db, ['s1'], section, '旧正文', options({
      generateMarkdown: (async () =>
        '## 不该出现的标题\n\n新正文 [claim:c1]，假的 [claim:ghost]。') as never,
    }))

    expect(result.markdown).not.toContain('##')
    expect(result.markdown).toContain('新正文 [claim:c1]')
    expect(result.markdown).not.toContain('ghost')
    db.close()
  })

  it('passes rewrite modes into the prompt', async () => {
    const db = openDb(':memory:')
    seed(db)
    let prompt = ''

    await rewriteSection(
      db,
      ['s1'],
      { title: '一节', points: [{ text: '要点', claimIds: ['c1'] }] },
      '旧正文',
      options({
        generateMarkdown: (async (request: { prompt: string }) => {
          prompt = request.prompt
          return '扩写后的正文 [claim:c1]'
        }) as never,
      }),
      'expand',
    )

    expect(prompt).toContain('扩写到约原来的 1.5 倍')
    db.close()
  })

  it('filters transition suggestions to real sections', async () => {
    const db = openDb(':memory:')
    seed(db)
    const outline = {
      title: '标题',
      thesis: '论点',
      sections: [
        { title: '第一节', points: [{ text: '要点', claimIds: ['c1'] }] },
        { title: '第二节', points: [{ text: '要点二', claimIds: ['c1'] }] },
      ],
    }

    const transitions = await suggestTransitions(db, ['s1'], outline, '# 标题\n\n正文', options({
      generateJson: (async () => ({
        transitions: [
          { after_section: '第一节', text: '接下来看第二节。' },
          { after_section: '不存在', text: '丢弃' },
        ],
      })) as never,
    }))

    expect(transitions).toEqual([{ afterSection: '第一节', text: '接下来看第二节。' }])
    db.close()
  })

  it('filters heading suggestions to real sections', async () => {
    const db = openDb(':memory:')
    seed(db)
    const outline = {
      title: '标题',
      thesis: '论点',
      sections: [
        { title: '第一节', points: [{ text: '要点', claimIds: ['c1'] }] },
        { title: '第二节', points: [{ text: '要点二', claimIds: ['c1'] }] },
      ],
    }

    const headings = await suggestHeadings(db, ['s1'], outline, '# 标题\n\n正文', options({
      generateJson: (async () => ({
        headings: [
          { section: '第一节', title: '为什么流程纪律重要', reason: '更具体' },
          { section: '第二节', title: '  ', reason: '空标题' },
          { section: '不存在', title: '丢弃', reason: '' },
          { section: '第一节', title: '重复', reason: '' },
        ],
      })) as never,
    }))

    expect(headings).toEqual([
      { section: '第一节', title: '为什么流程纪律重要', reason: '更具体' },
    ])
    db.close()
  })

  it('normalizes audit issues and drops unknown kinds', async () => {
    const db = openDb(':memory:')
    seed(db)

    const audit = await auditArticle(db, ['s1'], '# 标题\n\n正文', options({
      generateJson: (async () => ({
        summary: '整体可用。',
        issues: [
          { kind: 'unsupported', text: '某句', detail: '没有引用' },
          { kind: 'bogus', text: '丢弃', detail: '未知类型' },
        ],
      })) as never,
    }))

    expect(audit.summary).toBe('整体可用。')
    expect(audit.issues).toEqual([{ kind: 'unsupported', text: '某句', detail: '没有引用' }])
    db.close()
  })
})


describe('写作失败反馈', () => {
  const section = { title: '第一节', points: [{ text: '要点', claimIds: ['c1'] }] }
  const outline = { title: '标题', thesis: '论点', sections: [section, { ...section, title: '第二节' }] }
  const offline = async (): Promise<never> => { throw new Error('模拟连接失败') }
  const failed = options({ generateJson: offline, generateMarkdown: offline })

  it('区分本地大纲、要点和简易检查，不能误报模型完成', async () => {
    const db = openDb(':memory:')
    try {
      seed(db)
      expect(await outlineArticle(db, ['s1'], '主题', failed)).toMatchObject({ fallback: true })
      expect(await draftArticle(db, ['s1'], outline, failed)).toMatchObject({ fallback: true })
      expect(await auditArticle(db, ['s1'], '正文', failed)).toMatchObject({ fallback: true })
    } finally { db.close() }
  })

  it('改写失败时不得把原段落替换为大纲要点或空行', async () => {
    const db = openDb(':memory:')
    try {
      seed(db)
      await expect(rewriteSection(db, ['s1'], section, '完整的原段落', failed)).rejects.toThrow(/原文|改写/)
      const empty = options({ generateMarkdown: async () => '## 一个标题\n\n[claim:unknown]' })
      await expect(rewriteSection(db, ['s1'], section, '完整的原段落', empty)).rejects.toThrow(/原文|改写/)
    } finally { db.close() }
  })

  it('请求失败时不能提示没有建议', async () => {
    const db = openDb(':memory:')
    try {
      seed(db)
      await expect(suggestTransitions(db, ['s1'], outline, '正文', failed)).rejects.toThrow(/过渡句/)
      await expect(suggestHeadings(db, ['s1'], outline, '正文', failed)).rejects.toThrow(/标题/)
    } finally { db.close() }
  })
})
