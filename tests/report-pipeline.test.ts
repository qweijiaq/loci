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

describe('扩写轮 expand@v1', () => {
  const thinWrite = {
    ...WRITE_REPLY,
    sections: [{ title: '一致性哈希的迁移原理', paragraphs: ['键和节点映射到哈希环。', '扩容只影响相邻区间。'] }],
  }
  const fatParagraph = (tag: string) =>
    `${tag}：作者展开论证时说，一致性哈希环上每个节点负责一段区间，新节点插入只接管邻区，` +
    `理论上受影响的键只占总量的一小部分，远小于取模分片接近全部的重新映射；配合虚拟节点可以让负载更均匀，` +
    `每个物理节点在环上放置几十到几百个点，把区间切得足够细。但虚拟节点过多会增加元数据体积与查找开销，` +
    `需要在均匀度和成本之间权衡。他还提醒，缓存雪崩的根因往往不是算法选择而是变更流程，` +
    `灰度发布、连接预热与回源限流这些工程细节比选型本身更影响稳定性，需要结合访问模式逐条判断。`

  it('单薄章节被扩写采用，报告变厚', async () => {
    const db = seed('x1', ['一致性哈希把节点和键都映射到同一个哈希环上，扩容时只迁移相邻区间的数据，配合虚拟节点可以进一步平衡各节点的负载，避免热点集中。'])
    const calls: string[] = []
    const fake = async (req: LlmRequest<unknown>) => {
      calls.push(String(req.promptVersion))
      const v = String(req.promptVersion)
      if (v.startsWith('key@')) return { entities: ['一致性哈希'], viewpoints: ['灰度比选型重要'] }
      if (v.startsWith('write@')) return thinWrite
      if (v.startsWith('expand@')) return { paragraphs: [fatParagraph('一'), fatParagraph('二'), fatParagraph('三')] }
      if (v.startsWith('viewcheck@')) return { missing: [] }
      if (v.startsWith('condense@')) return { text: '概述。' }
      throw new Error(`unexpected ${v}`)
    }
    const doc = await generateReport(db, 'x1', {
      runtime: {} as never,
      modelRef: 'mock:m',
      generateJson: fake as never,
    })
    expect(calls.some((v) => v.startsWith('expand@'))).toBe(true)
    expect(doc!.sections[0]!.paragraphs.length).toBe(3)
    expect(doc!.sections[0]!.paragraphs.join('').length).toBeGreaterThan(550)
    db.close()
  })

  it('没有变厚 1.2 倍就不采用', async () => {
    const db = seed('x2', ['一致性哈希把节点和键都映射到同一个哈希环上，扩容时只有新节点相邻区间的数据需要迁移，其余节点的归属保持不变，因此对在线服务的冲击很小。'])
    const fake = async (req: LlmRequest<unknown>) => {
      const v = String(req.promptVersion)
      if (v.startsWith('key@')) return { entities: [], viewpoints: [] }
      if (v.startsWith('write@')) return thinWrite
      if (v.startsWith('expand@')) return { paragraphs: ['还是原来那么薄。', '没有新增内容。'] }
      if (v.startsWith('viewcheck@')) return { missing: [] }
      if (v.startsWith('condense@')) return { text: '概述。' }
      throw new Error(`unexpected ${v}`)
    }
    const doc = await generateReport(db, 'x2', {
      runtime: {} as never,
      modelRef: 'mock:m',
      generateJson: fake as never,
    })
    expect(doc!.sections[0]!.paragraphs.join('')).toBe(thinWrite.sections[0]!.paragraphs.join(''))
    db.close()
  })

  it('skipExpand 时不调用扩写', async () => {
    const db = seed('x3', ['一致性哈希把节点和键都映射到同一个哈希环上，扩容时只有相邻区间的数据需要迁移，虚拟节点数量决定了负载均匀程度和元数据开销之间的平衡。'])
    const calls: string[] = []
    const fake = async (req: LlmRequest<unknown>) => {
      calls.push(String(req.promptVersion))
      const v = String(req.promptVersion)
      if (v.startsWith('key@')) return { entities: [], viewpoints: [] }
      if (v.startsWith('write@')) return thinWrite
      if (v.startsWith('viewcheck@')) return { missing: [] }
      if (v.startsWith('condense@')) return { text: '概述。' }
      throw new Error(`unexpected ${v}`)
    }
    await generateReport(db, 'x3', {
      runtime: {} as never,
      modelRef: 'mock:m',
      skipExpand: true,
      generateJson: fake as never,
    })
    expect(calls.some((v) => v.startsWith('expand@'))).toBe(false)
    db.close()
  })
})
