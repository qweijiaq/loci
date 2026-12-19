import { z } from 'zod'

import type {
  ResearchAddedSource,
  ResearchCandidate,
} from '../../shared/models.js'
import type { ResearchEvent } from '../../shared/protocol.js'
import { generateJson } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import { tokenize } from '../util/tokenize.js'
import { mergeCandidates } from './connectors.js'

const QueryPlanSchema = z.object({
  queries: z.array(z.string()).default([]),
})

const SelectionSchema = z.object({
  selected: z
    .array(
      z.object({
        id: z.string().default(''),
        reason: z.string().default(''),
      }),
    )
    .default([]),
})

export type ResearchEventPayload = Omit<ResearchEvent, 'seq'>

export interface ResearchPlanOptions {
  db: Db
  runtime: AiRuntime
  modelRef: string
  question: string
  missing?: string
  useModel?: boolean
}

function fallbackQueries(question: string, missing?: string): string[] {
  const base = question.replace(/[。！？!?]+$/g, '').trim()
  if (!base) return []
  const terms = Array.from(new Set(tokenize(base).filter((term) => term.length >= 2))).slice(0, 3)
  const queries = [base]
  if (missing?.trim()) queries.push(`${base} ${missing.trim()}`)
  if (terms.length >= 2) queries.push(terms.join(' '))
  queries.push(`${base} 案例`, `${base} 争议`)
  return Array.from(new Set(queries.map((query) => query.trim()).filter(Boolean))).slice(0, 4)
}

export async function planResearchQueries(options: ResearchPlanOptions): Promise<string[]> {
  if (!options.useModel) return fallbackQueries(options.question, options.missing)
  try {
    const result = await generateJson({
      db: options.db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'research-queries@v1',
      schema: QueryPlanSchema,
      system: '你是一个研究助理。你只负责把问题拆成可执行的检索式，不回答问题。',
      prompt: `用户想深入研究这个问题：
${options.question}

${options.missing ? `当前答案的缺口：${options.missing}\n` : ''}
请生成 4 条检索式：前 2 条中文，后 2 条英文。

要求：
1. 中文检索式用于少数派、InfoQ、量子位、掘金、博客园、开源中国等中文源；直接用自然中文关键词，不要硬翻专有名词。
2. 英文检索式用于 arXiv、Hacker News、Lobsters；保留英文技术词和专有名词。
3. 优先找：原理、机制、系统设计、工程复盘、研究方法、真实数据、个人成长方法、健康研究证据。
4. 不要找：新闻通稿、发布会、融资快讯、新品推荐、工具盘点、入门清单、段子、广告、营销软文。
5. 每条检索式要短，能直接作为搜索词，不要写 site:、引号或解释。
6. 不要重复。
7. 只返回 JSON：{"queries":["中文1","中文2","英文1","英文2"]}`,
      temperature: 0.2,
      maxOutputTokens: 600,
      timeoutMs: 45_000,
    })
    const queries = Array.from(
      new Set(
        result.queries
          .map((query) => query.trim())
          .filter((query) => query.length >= 2 && query.length <= 100),
      ),
    ).slice(0, 5)
    return queries.length > 0 ? queries : fallbackQueries(options.question, options.missing)
  } catch {
    return fallbackQueries(options.question, options.missing)
  }
}

export interface ResearchSelectOptions {
  db: Db
  runtime: AiRuntime
  modelRef: string
  question: string
  missing?: string
  candidates: ResearchCandidate[]
  maxSelect?: number
  useModel?: boolean
}

export async function selectResearchCandidates(
  options: ResearchSelectOptions,
): Promise<ResearchCandidate[]> {
  const maxSelect = Math.max(1, Math.min(options.maxSelect ?? 4, 6))
  const hasSignals = options.candidates.some(
    (candidate) => candidate.contentScore != null,
  )
  const eligible = options.candidates.filter((candidate) => {
    if (candidate.lowQuality) return false
    if (!hasSignals) return true
    if ((candidate.contentScore ?? 0) < 0.4) return false
    const labels = candidate.contentLabels ?? []
    return (
      labels.includes('depth') ||
      labels.includes('growth') ||
      labels.includes('health')
    )
  })
  const top = (hasSignals ? eligible : options.candidates).slice(0, 12)
  if (top.length <= maxSelect) {
    return top.map((candidate) => ({
      ...candidate,
      reason: candidate.reason || '相关性最高',
    }))
  }
  if (!options.useModel) {
    return top.slice(0, maxSelect).map((candidate) => ({
      ...candidate,
      reason: '相关性最高',
    }))
  }

  try {
    const catalog = top
      .map(
        (candidate, index) =>
          `${index + 1}. id=${candidate.id} | ${candidate.source} | ${candidate.title}\n${candidate.summary.slice(0, 500)}`,
      )
      .join('\n\n')
    const result = await generateJson({
      db: options.db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'research-select@v1',
      schema: SelectionSchema,
      system: '你是一位严格的研究编辑。你只挑真正能补足缺口的资料，不追求数量。',
      prompt: `问题：
${options.question}

${options.missing ? `当前缺口：${options.missing}\n` : ''}
候选资料：
${catalog}

请从候选中挑 ${Math.min(3, maxSelect)}–${maxSelect} 篇最能补足缺口的资料。

要求：
1. 优先能提供定义、机制、数据、真实案例或不同观点的高质量内容。
2. 标题相似或同一来源的只选一篇。
3. 以下一律不选：
   - 标题党、营销软文、广告、活动报名、招聘、优惠信息
   - 纯新闻通稿、没有具体信息/数据/案例的空泛文章
   - SEO 聚合、导航页、标签页、评论列表
   - 内容明显太短、说不清一个完整观点
   - 和问题只有一两个泛词重合的无关内容
4. reason 用一句话说明它补了什么，20 字左右；说不清就不要选。
5. 只返回 JSON：{"selected":[{"id":"候选 id","reason":"..."}]}`,
      temperature: 0,
      maxOutputTokens: 1200,
      timeoutMs: 60_000,
    })

    const byId = new Map(top.map((candidate) => [candidate.id, candidate]))
    const selected: ResearchCandidate[] = []
    const seen = new Set<string>()
    for (const item of result.selected) {
      if (selected.length >= maxSelect) break
      const candidate = byId.get(item.id.trim())
      if (!candidate || seen.has(candidate.id)) continue
      seen.add(candidate.id)
      selected.push({ ...candidate, reason: item.reason.trim() || '相关性最高' })
    }
    if (selected.length > 0) return selected
  } catch {
    /* 模型选择失败时退回分数排序 */
  }
  return top.slice(0, maxSelect).map((candidate) => ({
    ...candidate,
    reason: '相关性最高',
  }))
}

const PREFETCH_STOPWORDS = new Set([
  'model',
  'models',
  'code',
  'coding',
  'agent',
  'agents',
  'system',
  'systems',
  'data',
  'learning',
  'new',
  'how',
  'what',
  'why',
  'work',
  'works',
  'using',
  'use',
  'api',
  'app',
  'application',
  'applications',
  'security',
  'performance',
  'guide',
  'case',
  'study',
  'overview',
  'architecture',
  'generation',
  'benchmark',
  'evaluation',
  'prompt',
  'analysis',
  'based',
  'better',
  'open',
  'source',
  'large',
  'language',
])

export interface ResearchRunOptions {
  signal?: AbortSignal
  question: string
  missing?: string
  knownUrls: Set<string>
  plan: () => Promise<string[]>
  search: (query: string, limit: number) => Promise<ResearchCandidate[]>
  /** 与查询无关的来源（RSS / 热榜），每次研究只抓一次。 */
  prefetch?: () => Promise<ResearchCandidate[]>
  rank: (candidates: ResearchCandidate[]) => Promise<ResearchCandidate[]>
  translate?: (candidates: ResearchCandidate[]) => Promise<ResearchCandidate[]>
  select: (candidates: ResearchCandidate[]) => Promise<ResearchCandidate[]>
  ingest: (candidate: ResearchCandidate) => Promise<ResearchAddedSource>
  onEvent: (event: ResearchEventPayload) => void
  maxQueries?: number
  perQuery?: number
  maxCandidates?: number
  maxIngest?: number
  /** 最多尝试几篇；失败的不占 maxIngest 名额 */
  maxAttempts?: number
  /** 每日阅读：保留全部长文源候选，不按检索词做硬过滤。 */
  keepUnfilteredPrefetch?: boolean
}

export interface ResearchRunResult {
  added: ResearchAddedSource[]
  skipped: number
  failed: number
  elapsedMs: number
}

export async function runResearch(options: ResearchRunOptions): Promise<ResearchRunResult> {
  const started = Date.now()
  const maxQueries = Math.max(1, Math.min(options.maxQueries ?? 4, 6))
  const perQuery = Math.max(1, Math.min(options.perQuery ?? 5, 8))
  const maxCandidates = Math.max(1, Math.min(options.maxCandidates ?? 16, 30))
  const maxIngest = Math.max(1, Math.min(options.maxIngest ?? 4, 6))
  const maxAttempts = Math.max(
    maxIngest,
    Math.min(options.maxAttempts ?? maxIngest, 8),
  )

  options.signal?.throwIfAborted()
  options.onEvent({ type: 'status', message: '正在把问题拆成检索式…' })
  const queries = (await options.plan())
    .map((query) => query.trim())
    .filter(Boolean)
    .slice(0, maxQueries)
  options.signal?.throwIfAborted()
  options.onEvent({ type: 'queries', queries })

  if (queries.length === 0) {
    const result = { added: [], skipped: 0, failed: 0, elapsedMs: Date.now() - started }
    options.onEvent({ type: 'done', ...result })
    return result
  }

  options.onEvent({ type: 'status', message: '正在公开来源里搜索…' })
  const [groups, prefetched] = await Promise.all([
    Promise.all(
      queries.map((query) => options.search(query, perQuery).catch(() => [])),
    ),
    options.prefetch ? options.prefetch().catch(() => []) : Promise.resolve([]),
  ])
  options.signal?.throwIfAborted()
  // RSS/热榜是和查询无关的来源，先做一次词面重合过滤，避免无关条目挤进候选池。
  const queryTerms = new Set(
    tokenize(queries.join(' ')).filter(
      (term) => term.length >= 2 && !PREFETCH_STOPWORDS.has(term.toLowerCase()),
    ),
  )
  const relevantPrefetch =
    options.keepUnfilteredPrefetch || queryTerms.size === 0
      ? prefetched
      : prefetched.filter((candidate) => {
          const terms = tokenize(`${candidate.title} ${candidate.summary}`)
          return terms.some((term) => queryTerms.has(term))
        })

  const merged = mergeCandidates([relevantPrefetch, ...groups], {
    knownUrls: options.knownUrls,
    limit: maxCandidates,
  })
  if (merged.length === 0) {
    const result = { added: [], skipped: 0, failed: 0, elapsedMs: Date.now() - started }
    options.onEvent({
      type: 'status',
      message: '没有找到新的候选资料，库里可能已经覆盖了这些方向。',
    })
    options.onEvent({ type: 'done', ...result })
    return result
  }

  options.onEvent({
    type: 'status',
    message: `找到 ${merged.length} 条候选，正在筛选…`,
  })
  let ranked = await options.rank(merged)
  options.signal?.throwIfAborted()
  // 新闻、工具盘点、广告、段子、标题党直接不进候选池。
  const qualityRanked = ranked.filter((candidate) => !candidate.lowQuality)
  if (qualityRanked.length === 0 && ranked.length > 0) {
    options.onEvent({
      type: 'status',
      message: '找到的内容多是新闻 / 工具推荐 / 广告，已全部跳过。',
    })
  }
  ranked = qualityRanked
  // 和最佳候选差距太大的先丢掉，避免 RSS/热榜里的无关条目占满候选池。
  const bestScore = ranked[0]?.score ?? 0
  const cutoff = Math.max(0.3, bestScore - 0.2)
  const trimmed = ranked.filter((candidate) => (candidate.score ?? 0) >= cutoff)
  ranked = trimmed.length > 0 ? trimmed : ranked.slice(0, 3)

  let selected: ResearchCandidate[]
  if (options.translate) {
    options.onEvent({ type: 'status', message: '正在筛选候选并补中文释义…' })
    const [translatedRanked, picked] = await Promise.all([
      options.translate(ranked),
      options.select(ranked),
    ])
    ranked = translatedRanked
    const byId = new Map(ranked.map((item) => [item.id, item]))
    selected = picked.slice(0, maxAttempts).map((item) => {
      const enriched = byId.get(item.id)
      return enriched ? { ...enriched, reason: item.reason || enriched.reason } : item
    })
  } else {
    selected = (await options.select(ranked)).slice(0, maxAttempts)
  }
  options.signal?.throwIfAborted()
  options.onEvent({ type: 'candidates', candidates: ranked.slice(0, 10) })
  // 模型可能只挑 3 篇；如果这几篇都被长度/质量门槛拒掉，
  // 用排名靠前的候选补足尝试名额，避免整轮直接空手而归。
  if (
    options.maxAttempts != null &&
    maxAttempts > maxIngest &&
    selected.length < maxAttempts
  ) {
    const selectedIds = new Set(selected.map((candidate) => candidate.id))
    for (const candidate of ranked) {
      if (selected.length >= maxAttempts) break
      if (selectedIds.has(candidate.id)) continue
      selected.push({ ...candidate, reason: candidate.reason || '候选补充' })
      selectedIds.add(candidate.id)
    }
  }
  options.signal?.throwIfAborted()
  options.onEvent({ type: 'selected', candidates: selected })
  options.onEvent({
    type: 'status',
    message:
      selected.length > 0
        ? `选中 ${selected.length} 篇，正在消化…`
        : '没有足够相关的资料，先不导入。',
  })

  const added: ResearchAddedSource[] = []
  let failed = 0
  let cursor = 0
  const workers = Array.from({ length: Math.min(2, selected.length) }, async () => {
    while (true) {
      if (options.signal?.aborted || added.length >= maxIngest) return
      const index = cursor++
      if (index >= selected.length) return
      const candidate = selected[index]!
      options.onEvent({
        type: 'ingest',
        candidate,
        index: index + 1,
        total: selected.length,
      })
      try {
        const result = await options.ingest(candidate)
        if (added.length < maxIngest) added.push(result)
      } catch (error) {
        failed++
        const message = error instanceof Error ? error.message : String(error)
        console.warn('[research] ingest failed', candidate.url, message)
        options.onEvent({ type: 'status', message: `跳过一篇：${message}` })
      }
    }
  })
  await Promise.all(workers)

  options.signal?.throwIfAborted()
  const result: ResearchRunResult = {
    added,
    skipped: Math.max(0, merged.length - selected.length),
    failed,
    elapsedMs: Date.now() - started,
  }
  options.onEvent({ type: 'done', ...result })
  return result
}
