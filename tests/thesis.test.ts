import { describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import {
  decideThesis,
  discoverTheses,
  listTheses,
  promoteThesisToSource,
  writeThesisArticle,
} from '../src/core/synthesis/thesis.js'
import { retrieve } from '../src/core/query/ask.js'
import { searchText } from '../src/core/util/tokenize.js'

function seedWorld(): Db {
  const db = openDb(':memory:')
  const now = Date.now()
  const addSource = (id: string, title: string) => {
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at)
       VALUES (?, ?, 'web', ?, ?, ?, ?, 'ready', ?)`,
      id, `https://e.com/${id}`, title, now, `h-${id}`, `/tmp/${id}`, now,
    )
    db.run(
      `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
       VALUES (?, ?, 'extract', 'm', 'm', 'v2', 'l', 'ok', ?)`, `run-${id}`, id, now,
    )
    db.run(
      `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
       VALUES (?, ?, 0, ?, ?, 0, ?, ?)`, `p-${id}`, id, `${title}的正文内容，讲述核心观点。`, searchText(`${title}的正文内容`), 10, now,
    )
    db.run(
      `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text, kind, confidence, salience, fingerprint, created_at)
       VALUES (?, ?, ?, ?, 0, 10, ?, ?, 'fact', 0.9, 0.8, ?, ?)`,
      `c-${id}`, `p-${id}`, `run-${id}`, `${title}的正文内容，讲述核心观点。`, `${title}主张：好代码在于少写代码`, searchText('好代码在于少写代码'), `fp-${id}`, now,
    )
  }
  addSource('s1', '效率文章')
  addSource('s2', '工程文章')
  db.run(
    `INSERT INTO contradiction (id, claim_a, claim_b, reason, confidence, status, created_at)
     VALUES ('x1','c-s1','c-s2','两篇对“重构时机”给出相反建议',0.6,'open',?)`, now,
  )
  db.run(
    `INSERT INTO judgment (id, source_id, text, written_at) VALUES ('j1','s1','我暂时认为：过早抽象比重复更贵',?)`, now,
  )
  return db
}

function fakeDiscover(overrides: Record<string, unknown> = {}) {
  return async (req: { promptVersion: string }) => {
    const v = req.promptVersion
    if (v.startsWith('discover@')) {
      return overrides[v] ?? {
        theses: [
          {
            kind: 'tension',
            statement: '关于重构时机，效率派与工程派的主张直接冲突，值得写一篇裁决笔记',
            claimIds: ['c-s1', 'c-s2'],
          },
        ],
      }
    }
    if (v.startsWith('article@')) {
      return overrides[v] ?? {
        article:
          '# 系统发散：重构时机的两种立场\n\n证据一指出好代码在于少写代码 [来源：效率文章]。证据二相反 [来源：工程文章]。两篇材料在“重构应该在什么时候做”这个问题上给出了方向相反的建议，这不是术语差异，而是对成本函数的不同估计。\n\n**系统的推断（非原文观点）**：过早抽象比重复更贵这一用户判断，可能偏向工程派；而效率派的主张在原型期更成立。把两者按阶段划分，冲突大部分可以消解。\n\n这个推断可能错在：样本只有两篇，且都来自工程背景的作者，缺少创业公司视角的反例。',
      }
    }
    throw new Error(`unexpected ${v}`)
  }
}

describe('thesis discovery & synthesis loop', () => {
  it('discovers theses and rejects hallucinated evidence ids', async () => {
    const db = seedWorld()
    const n = await discoverTheses(db, {
      runtime: { connections: [] },
      modelRef: 'm:fast',
      generateJson: fakeDiscover({
        'discover@v1': {
          theses: [
            { kind: 'tension', statement: '两派对重构时机的建议直接冲突，值得裁决', claimIds: ['c-s1', 'c-s2'] },
            { kind: 'converge', statement: '这是一个引用了不存在证据的伪造命题', claimIds: ['c-ghost'] },
          ],
        },
      } as never) as never,
    })
    expect(n).toBe(1)
    const list = listTheses(db)
    expect(list).toHaveLength(1)
    expect(list[0]!.statement).toBe('两派对重构时机的建议直接冲突，值得裁决')
    expect(list[0]!.evidence.map((e) => e.claimId).sort()).toEqual(['c-s1', 'c-s2'])
    db.close()
  })

  it('is idempotent on the same statement', async () => {
    const db = seedWorld()
    const opts = { runtime: { connections: [] }, modelRef: 'm:fast', generateJson: fakeDiscover() as never }
    await discoverTheses(db, opts as never)
    await discoverTheses(db, opts as never)
    expect(listTheses(db)).toHaveLength(1)
    db.close()
  })

  it('writes an article with evidence attribution and marks system inference', async () => {
    const db = seedWorld()
    await discoverTheses(db, { runtime: { connections: [] }, modelRef: 'm:fast', generateJson: fakeDiscover() as never } as never)
    const thesis = listTheses(db)[0]!
    const article = await writeThesisArticle(db, thesis.id, {
      runtime: { connections: [] },
      modelRef: 'm:strong',
      generateJson: fakeDiscover() as never,
    } as never)
    expect(article).toContain('系统')
    expect(article).toContain('来源：')
    const after = listTheses(db)[0]!
    expect(after.status).toBe('written')
    db.close()
  })

  it('approve → promote creates a synthesis source excluded from evidence retrieval', async () => {
    const db = seedWorld()
    await discoverTheses(db, { runtime: { connections: [] }, modelRef: 'm:fast', generateJson: fakeDiscover() as never } as never)
    const thesis = listTheses(db)[0]!
    await writeThesisArticle(db, thesis.id, { runtime: { connections: [] }, modelRef: 'm:strong', generateJson: fakeDiscover() as never } as never)
    decideThesis(db, thesis.id, 'approved')
    const sourceId = promoteThesisToSource(db, thesis.id)
    expect(sourceId).toBeTruthy()
    const row = db.get<{ is_synthesis: number; derivation_depth: number }>(
      'SELECT is_synthesis, derivation_depth FROM source WHERE id = ?',
      sourceId!,
    )
    expect(row?.is_synthesis).toBe(1)
    expect(row?.derivation_depth).toBe(1)
    // 文章成为可检索素材，但 synthesis 来源不进入证据检索
    const hits = retrieve(db, '重构 时机 效率 工程')
    const synthesisClaims = hits.filter((r) => r.claimId.startsWith('c-syn-'))
    expect(synthesisClaims).toHaveLength(0)
    // 但普通搜索仍能搜到（listInbox 级别）——这里只验证 retrieve 排除
    db.close()
  })

  it('promote 幂等，且 listTheses 回填 promotedSourceId', async () => {
    const db = seedWorld()
    await discoverTheses(db, { runtime: { connections: [] }, modelRef: 'm:fast', generateJson: fakeDiscover() as never } as never)
    const thesis = listTheses(db)[0]!
    await writeThesisArticle(db, thesis.id, { runtime: { connections: [] }, modelRef: 'm:strong', generateJson: fakeDiscover() as never } as never)
    decideThesis(db, thesis.id, 'approved')
    const first = promoteThesisToSource(db, thesis.id)
    const second = promoteThesisToSource(db, thesis.id)
    expect(first).toBeTruthy()
    expect(second).toBe(first) // 重复存回返回同一条，不产生重复资料
    const count = db.get<{ n: number }>(
      "SELECT COUNT(*) n FROM source WHERE uri = ?",
      `synthesis://thesis/${thesis.id}`,
    )?.n
    expect(count).toBe(1)
    const reloaded = listTheses(db).find((t) => t.id === thesis.id)
    expect(reloaded?.promotedSourceId).toBe(first)
    db.close()
  })

  it('reject hides the thesis', async () => {
    const db = seedWorld()
    await discoverTheses(db, { runtime: { connections: [] }, modelRef: 'm:fast', generateJson: fakeDiscover() as never } as never)
    const thesis = listTheses(db)[0]!
    decideThesis(db, thesis.id, 'rejected')
    expect(listTheses(db, 'candidate')).toHaveLength(0)
    expect(listTheses(db).some((t) => t.id === thesis.id)).toBe(false)
    db.close()
  })
})
