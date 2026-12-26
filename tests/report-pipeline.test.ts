import { describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { generateReport } from '../src/core/report/report.js'
import type { LlmRequest } from '../src/core/ai/llm.js'
import { searchText } from '../src/core/util/tokenize.js'

function seed(sourceId: string, passageTexts: string[], meta = '{}'): Db {
  const db = openDb(':memory:')
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at, meta)
     VALUES (?, ?, 'web', '测试文章', ?, ?, ?, 'ready', ?, ?)`,
    sourceId,
    `https://example.com/${sourceId}`,
    now,
    `h-${sourceId}`,
    `/tmp/${sourceId}`,
    now,
    meta,
  )
  passageTexts.forEach((text, index) => {
    db.run(
      `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      `p-${sourceId}-${index}`,
      sourceId,
      index,
      text,
      searchText(text),
      text.length,
      now,
    )
  })
  return db
}

const WRITE_REPLY = {
  title: '一致性哈希为什么适合分布式缓存',
  dek: '这篇文章在解决缓存集群扩缩容时命中率崩塌的问题。答案是引入一致性哈希，把键和数据按哈希环分布，扩缩容只影响相邻节点。',
  sections: [
    {
      title: '取模分片在扩容时为什么会全崩',
      paragraphs: [
        '作者认为，取模分片的问题在于节点数变化会让几乎所有键的归属重新计算，扩容瞬间缓存大面积失效。',
        '以 3 个节点扩到 4 个为例，约 3/4 的键需要迁移，数据库会在短时间内承受全部回源流量。',
      ],
    },
    {
      title: '一致性哈希如何把迁移面缩到最小',
      paragraphs: [
        '一致性哈希把节点和键都映射到同一个哈希环上，键归属于顺时针方向最近的节点。',
        '扩容时只有新节点相邻区间的数据需要迁移，理论上只有 1/4 的键受影响。',
      ],
    },
  ],
  closing: ['扩缩容频繁的缓存系统应优先选择一致性哈希，并配合虚拟节点平衡负载。'],
  uncertain: ['文中提到的 3/4 迁移比例未给出具体实验数据。'],
}

function fakeReplies(overrides: Partial<Record<string, unknown>> = {}) {
  return async (req: LlmRequest<unknown>): Promise<unknown> => {
    const v = String(req.promptVersion)
    if (overrides[v] !== undefined) return overrides[v]
    if (v.startsWith('key@')) {
      return {
        entities: ['一致性哈希', '虚拟节点', '取模分片'],
        viewpoints: ['扩缩容频繁的缓存应优先用一致性哈希'],
      }
    }
    if (v.startsWith('write@')) return WRITE_REPLY
    if (v.startsWith('condense@')) return { text: '这一段是读薄后的中文概述，保留了一致性哈希与扩缩容的关键结论。' }
    if (v.startsWith('viewcheck@')) return { missing: [] }
    if (v.startsWith('repair@')) return WRITE_REPLY
    throw new Error(`unexpected promptVersion ${v}`)
  }
}

describe('generateReport', () => {
  it('produces a structured Chinese report and persists it', async () => {
    const db = seed('r1', ['取模分片在扩容时几乎全部键要重排。一致性哈希把节点映射到环上……', '虚拟节点让负载更均衡。'])
    const report = await generateReport(db, 'r1', {
      runtime: { connections: [{ name: 'm', provider: 'openai', apiKey: 'k' }] },
      modelRef: 'm:strong',
      generateJson: fakeReplies() as never,
    })
    expect(report).not.toBeNull()
    expect(report!.dek).toContain('一致性哈希')
    expect(report!.sections.length).toBeGreaterThanOrEqual(2)
    expect(report!.sections[0]!.paragraphs.length).toBeGreaterThan(0)
    const row = db.get<{ report: string | null; report_version: string | null; report_model: string | null }>(
      'SELECT report, report_version, report_model FROM source WHERE id = ?',
      'r1',
    )
    expect(row?.report).toBeTruthy()
    expect(row?.report_version).toContain('report@')
    expect(row?.report_model).toBe('m:strong')
    db.close()
  })

  it('condenses long sources before writing', async () => {
    const long = '这是一段很长的原文内容，用于触发读薄阈值。'.repeat(2000) // ~70k chars
    const db = seed('r2', [long])
    let condenseCalls = 0
    const fake = async (req: LlmRequest<unknown>) => {
      if (String(req.promptVersion).startsWith('condense@')) {
        condenseCalls++
        return { text: '读薄概述。' }
      }
      return fakeReplies()(req)
    }
    const report = await generateReport(db, 'r2', {
      runtime: { connections: [{ name: 'm', provider: 'openai', apiKey: 'k' }] },
      modelRef: 'm:strong',
      generateJson: fake as never,
    })
    expect(condenseCalls).toBeGreaterThan(1)
    expect(report!.sections.length).toBeGreaterThan(0)
    db.close()
  })

  it('repairs when entities are missing, keeps repair when it helps', async () => {
    const missingReport = {
      title: '只谈缓存',
      dek: '这段内容讨论缓存集群在扩缩容时遇到的命中率问题。',
      sections: [
        {
          title: '只谈缓存',
          paragraphs: ['文章讨论了缓存扩容的问题，但没有提到具体算法名称。'],
        },
      ],
      closing: [],
      uncertain: [],
    }
    const repaired = WRITE_REPLY
    let writeDone = 0
    const db = seed('r3', ['一致性哈希与虚拟节点的内容。取模分片在扩缩容时会让大量键重新分布，带来回源风暴的问题。'])
    const report = await generateReport(db, 'r3', {
      runtime: { connections: [{ name: 'm', provider: 'openai', apiKey: 'k' }] },
      modelRef: 'm:strong',
      generateJson: (async (req: LlmRequest<unknown>) => {
        const v = String(req.promptVersion)
        if (v.startsWith('key@')) return { entities: ['一致性哈希', '虚拟节点'], viewpoints: [] }
        if (v.startsWith('write@')) {
          writeDone++
          return missingReport
        }
        if (v.startsWith('viewcheck@')) return { missing: [] }
        if (v.startsWith('repair@')) return repaired
        throw new Error(`unexpected ${v}`)
      }) as never,
    })
    expect(writeDone).toBe(1)
    // 修复版把缺失实体补回来了 → 采用修复版（结构完整、实体齐全）
    expect(report!.sections.length).toBe(2)
    expect(report!.coverage.missingEntities).toEqual([])
    db.close()
  })

  it('keeps original when repair does not improve coverage', async () => {
    const missingReport = {
      title: '泛泛之谈',
      dek: '这段内容讨论了一些权衡，但没有落到具体方案。',
      sections: [{ title: '缺失一切', paragraphs: ['这里只有泛泛而谈，没有任何具体实体和数字。'] }],
      closing: [],
      uncertain: [],
    }
    const db = seed('r4', ['一致性哈希与虚拟节点的内容，取模分片的缺陷，环上映射与顺时针归属的规则说明，虚拟节点数量与负载方差的关系也值得展开。'])
    const report = await generateReport(db, 'r4', {
      runtime: { connections: [{ name: 'm', provider: 'openai', apiKey: 'k' }] },
      modelRef: 'm:strong',
      generateJson: (async (req: LlmRequest<unknown>) => {
        const v = String(req.promptVersion)
        if (v.startsWith('key@')) return { entities: ['一致性哈希'], viewpoints: [] }
        if (v.startsWith('write@')) return missingReport
        if (v.startsWith('viewcheck@')) return { missing: [] }
        if (v.startsWith('repair@')) return missingReport // 修复无效
        throw new Error(`unexpected ${v}`)
      }) as never,
    })
    expect(report).not.toBeNull()
    expect(report!.coverage.missingEntities).toContain('一致性哈希')
    db.close()
  })

  it('records error and returns null when writing fails', async () => {
    const db = seed('r5', ['这是一段足够长的正文内容，用于让报告管线越过最短素材门槛，进入关键信息提取阶段，然后在那里遇到模型调用失败。'])
    const report = await generateReport(db, 'r5', {
      runtime: { connections: [{ name: 'm', provider: 'openai', apiKey: 'k' }] },
      modelRef: 'm:strong',
      generateJson: (async () => {
        throw new Error('quota')
      }) as never,
    })
    expect(report).toBeNull()
    const row = db.get<{ report_error: string | null }>('SELECT report_error FROM source WHERE id = ?', 'r5')
    expect(row?.report_error).toContain('quota')
    db.close()
  })
})

describe('精读 v2', () => {
  const options = { runtime: { connections: [] }, modelRef: 'm:strong' }
  const start = '先问共同的假设是什么，再观察客户是否在收到报价之前就已经停止回复，最后核对原始资料。'
  const draft = { title: '验证', dek: '先检验假设。', sections: [
    { title: '一', paragraphs: ['假设是价格太贵。'] },
    { title: '二', paragraphs: ['假设是价格太贵。\n\n报价前就不回复了。'] },
  ], closing: ['报价前就不回复了。'] }

  it('证据只分配一次，未分配的材料保留，短节无需扩写', async () => {
    const db = seed('a', [start, '最后保留选择理由。'])
    const steps: string[] = []
    let prompt = ''
    const result = await generateReport(db, 'a', { ...options, generateJson: async req => {
      steps.push(req.promptVersion)
      if (req.promptVersion === 'key@v2') return { sections: [
        { title: '一', refs: [1] }, { title: '二', refs: [1, 99] },
      ] }
      if (req.promptVersion === 'write@v2') { prompt = req.prompt; return draft }
      return { missing: [] }
    } })
    expect(steps).toEqual(['key@v2', 'write@v2', 'viewcheck@v2'])
    expect(prompt.split(start)).toHaveLength(2)
    expect(prompt).toContain('最后保留选择理由')
    expect(result?.sections[1]?.paragraphs).toEqual(['报价前就不回复了。'])
    expect(result?.closing).toEqual([])
    db.close()
  })

  it.each([true, false])('语义去重复核，修订丢失原观点时回退 (%s)', async losesPoint => {
    const db = seed('b', [start])
    let checks = 0
    const report = await generateReport(db, 'b', { ...options, generateJson: async req => {
      if (req.promptVersion === 'key@v2') return { viewpoints: ['报价之前'] }
      if (req.promptVersion === 'write@v2') return draft
      if (req.promptVersion === 'repair@v2') return { ...draft, title: '修订', sections: losesPoint ? draft.sections.slice(0, 1) : draft.sections }
      if (++checks === 1) return { missing: [], duplicates: ['复述'], errors: [{ source: '共同的假设', issue: '假设未经验证' }] }
      return { missing: losesPoint ? [1] : [] }
    } })
    expect(checks).toBe(2)
    expect(report?.title).toBe(losesPoint ? '验证' : '修订')
    expect(report?.coverage.missingViewpoints).toEqual([])
    db.close()
  })

  it('手改内容取代转写，生成期间的新编辑也不会被覆盖', async () => {
    const db = seed('c', ['旧的口述资料'])
    db.run("UPDATE source SET body_override=?, transcript_clean='旧的整理稿'", start)
    const prompts: string[] = []
    const report = await generateReport(db, 'c', { ...options, generateJson: async req => {
      prompts.push(req.prompt)
      if (req.promptVersion === 'write@v2') db.run("UPDATE source SET report='新的手改稿'")
      return fakeReplies()(req)
    } })
    expect(prompts.join('')).not.toContain('旧的')
    expect(prompts[0]).toContain(start)
    expect(report).toBeNull()
    expect(db.get('SELECT report FROM source')).toMatchObject({ report: '新的手改稿' })
    db.close()
  })

  it('超长材料末尾的反例也进入撰写和核对', async () => {
    const db = seed('d', ['材料。'.repeat(60000) + '末尾反例'])
    const prompts: string[] = []
    await generateReport(db, 'd', { ...options, generateJson: async req => {
      if (req.promptVersion === 'condense@v2') {
        return { text: '摘要。'.repeat(320) + (req.prompt.includes('末尾反例') ? '末尾反例' : '') }
      }
      prompts.push(req.prompt)
      return fakeReplies()(req)
    } })
    expect(prompts).toHaveLength(3)
    expect(prompts.every(p => p.includes('末尾反例'))).toBe(true)
    db.close()
  })

  it('编号材料按原文划分，模型合并主题时仍保留末尾补充', async () => {
    const db = seed('e', ['背景。', '第一，检查假设。', start, '第二，记录反馈。', '记下为什么选择这次修改。'])
    let prompt = ''
    const result = await generateReport(db, 'e', { ...options, generateJson: async req => {
      if (req.promptVersion === 'key@v2') return { sections: [{ title: '合并方案', refs: [1, 2] }] }
      if (req.promptVersion === 'write@v2') { prompt = req.prompt; return draft }
      return { missing: [] }
    } })
    expect(result?.sections).toHaveLength(2)
    expect(prompt).not.toContain('合并方案')
    expect(prompt).toContain('第一，检查假设')
    expect(prompt).toContain('第二，记录反馈')
    expect(prompt).toContain('记下为什么选择这次修改')
    db.close()
  })

  it('复核接口异常不覆盖首稿，仍提示尚未覆盖的观点', async () => {
    const db = seed('f', [start])
    let checks = 0
    const report = await generateReport(db, 'f', { ...options, generateJson: async req => {
      if (req.promptVersion === 'key@v2') return { viewpoints: ['验证原始资料'] }
      if (req.promptVersion === 'write@v2') return draft
      if (req.promptVersion === 'repair@v2') return { ...draft, title: '未核验' }
      if (++checks > 1) throw Error('timeout')
      return { missing: [1] }
    } })
    expect(report?.title).toBe('验证')
    expect(report?.coverage.missingViewpoints).toEqual(['验证原始资料'])
    db.close()
  })

  it('口述长句照搬触发修订，完整引语除外', async () => {
    const db = seed('g', ['原始转写片段'])
    const copied = '各位先看一下这个结果然后我还想让大家先看一下这个例子'.repeat(3)
    const quote = '请再核对一次实际发生的时间与先前预测的时间'.repeat(4)
    db.run('UPDATE source SET transcript_clean=?', copied + '。' + quote)
    let repairs = 0
    const report = await generateReport(db, 'g', { ...options, generateJson: async req => {
      if (req.promptVersion === 'key@v2') return { viewpoints: ['核对时间'] }
      if (req.promptVersion === 'write@v2') return { ...draft, sections: [{ title: '例子', paragraphs: [copied] }] }
      if (req.promptVersion === 'repair@v2') {
        repairs++
        return { ...draft, sections: [{ title: '核验', paragraphs: ['“' + quote + '”'] }] }
      }
      return { missing: [] }
    } })
    expect(repairs).toBe(1)
    expect(report?.sections[0]?.title).toBe('核验')
    db.close()
  })

  it('其他章节提及验证不能抵消本节丢失的限定', async () => {
    const db = seed('h', ['第一，设定目标。', '将速度提高一倍，具体能否实现还需要去验证。', '第二，验证前提。', start])
    const report = await generateReport(db, 'h', { ...options, generateJson: async req => {
      const sections = [
        { title: '目标', paragraphs: [req.promptVersion === 'repair@v2' ? '提速一倍还需实测。' : '一定能提速一倍。'] },
        { title: '前提', paragraphs: [req.promptVersion === 'repair@v2' ? '不应采纳的改写。' : '验证前提。'] },
      ]
      if (req.promptVersion === 'key@v2') return { viewpoints: ['提速'] }
      if (req.promptVersion === 'viewcheck@v2') return { missing: [] }
      return { ...draft, sections }
    } })
    expect(report?.sections[0]?.paragraphs[0]).toContain('需实测')
    expect(report?.sections[1]?.paragraphs).toEqual(['验证前提。'])
    db.close()
  })
})
