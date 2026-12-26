import type {
  CoverageSlot,
  DiscoveryCandidateRecord,
  DiscoveryOverview,
  DiscoveryRunRecord,
  DiscoverySeed,
} from '../../shared/models.js'
import type { Db } from '../db/db.js'
import { ulid } from '../util/id.js'
import { tokenize } from '../util/tokenize.js'
import { contentPreferenceScore } from '../research/quality.js'
import { coverageForConcept, listCoverage } from '../query/read.js'
import { DISCOVERY_CATEGORIES, isDiscoveryCategory } from '../../shared/discovery.js'

const SLOT_QUERIES: Record<CoverageSlot, string> = {
  definition: '是什么？如何定义？',
  mechanism: '的原理和运作机制是什么？',
  procedure: '具体怎么做？有哪些步骤？',
  evidence: '有哪些研究证据和数据支持？',
  case: '有哪些真实案例和实际应用？',
  controversy: '有哪些争议、局限和反对意见？',
}

const SLOT_LABELS: Record<CoverageSlot, string> = {
  definition: '定义',
  mechanism: '机制',
  procedure: '做法',
  evidence: '多篇印证',
  case: '案例',
  controversy: '争议',
}

const SLOT_PRIORITY: CoverageSlot[] = [
  'case',
  'controversy',
  'mechanism',
  'evidence',
  'definition',
  'procedure',
]

type SeedKind = DiscoverySeed['kind']

export interface DiscoveryInterests {
  tech: boolean
  growth: boolean
  health: boolean
  /** 用户勾选的类型；不传时回退到 tech/growth/health */
  categories?: string[]
  /** 用户自己补充的标签 */
  tags?: string[]
}

const CATEGORY_SEEDS: Record<
  string,
  Array<{ question: string; reason: string }>
> = {
  tech: [
    { question: '系统设计 工程实践 深度复盘', reason: '技术深度：系统设计与工程实践' },
    { question: '数据库 分布式系统 原理 实现', reason: '技术深度：数据库与分布式系统原理' },
    { question: '性能优化 故障复盘 工程经验', reason: '技术深度：性能优化与故障复盘' },
  ],
  ai: [
    { question: 'AI Agent 工程实践 系统设计 复盘', reason: 'AI / Agent：工程实践与系统设计' },
    { question: '大模型 训练 推理 架构 机制 深度解析', reason: 'AI / Agent：模型原理与架构' },
    { question: 'AI 产品 真实落地 案例 踩坑', reason: 'AI / Agent：真实落地案例' },
  ],
  systems: [
    { question: '分布式系统 架构 设计 取舍 复盘', reason: '系统设计：架构与取舍' },
    { question: '数据库 存储 一致性 工程实践 原理', reason: '系统设计：数据库与存储' },
    { question: '性能优化 故障排查 真实案例', reason: '系统设计：性能与故障' },
  ],
  product: [
    { question: '产品设计 用户研究 真实案例 复盘', reason: '产品与商业：产品设计' },
    { question: '商业模式 增长 案例 深度分析', reason: '产品与商业：商业与增长' },
  ],
  growth: [
    { question: '学习方法 刻意练习 认知科学 证据', reason: '个人成长：学习方法与认知科学' },
    { question: '习惯养成 专注力 长期坚持 方法', reason: '个人成长：习惯与专注力' },
    { question: '深度工作 复盘 个人成长 方法', reason: '个人成长：深度工作与复盘' },
  ],
  health: [
    { question: '睡眠 科学 研究 证据', reason: '健康：睡眠科学与研究证据' },
    { question: '力量训练 运动 健康 研究', reason: '健康：运动与力量训练' },
    { question: '营养 饮食 长期健康 研究', reason: '健康：营养与长期健康' },
  ],
  science: [
    { question: '科学研究 证据 机制 深度解读', reason: '科学：研究与证据' },
    { question: '物理学 生物学 认知科学 长文', reason: '科学：基础科学长文' },
  ],
  humanities: [
    { question: '历史 社会 文化 深度长文', reason: '人文：历史与社会' },
    { question: '哲学 思想 长篇 分析', reason: '人文：思想与哲学' },
  ],
}

function recentSeedKeys(db: Db, now: number): Set<string> {
  return new Set(
    db
      .all<{ seed_key: string }>(
        'SELECT seed_key FROM discovery_run WHERE created_at >= ? AND seed_key <> ?',
        now - 7 * 24 * 60 * 60 * 1000,
        '',
      )
      .map((row) => row.seed_key),
  )
}

/**
 * 自动发现选题：优先补主题缺口，也轮换最近笔记和问题。
 * 这里只生成“找什么”，不调用模型，UI 和调度器可以安全预览。
 */
const SKIP_GAP_TYPES = new Set(['date', 'time', 'quantity', 'command', 'role'])

export function discoverySeeds(
  db: Db,
  now = Date.now(),
  interests: DiscoveryInterests = { tech: true, growth: true, health: true },
): DiscoverySeed[] {
  const gapSeeds: DiscoverySeed[] = []
  for (const concept of listCoverage(db, 5000)) {
    if (concept.sourceCount === 0 || concept.coverage >= 1) continue
    // 「AI」这类过短的名字太宽泛，自动找资料容易跑偏。
    if (concept.name.trim().length < 3) continue
    if (concept.type && SKIP_GAP_TYPES.has(concept.type)) continue
    for (const slot of SLOT_PRIORITY) {
      if (concept.filled.includes(slot)) continue
      gapSeeds.push({
        key: `gap:${concept.conceptId}:${slot}`,
        kind: 'gap',
        question: `${concept.name}${SLOT_QUERIES[slot]}`,
        reason: `「${concept.name}」还缺${SLOT_LABELS[slot]}`,
      })
      break
    }
    if (gapSeeds.length >= 40) break
  }

  const noteSeeds = db
    .all<{ id: string; title: string; updated_at: number }>(
      'SELECT id, title, updated_at FROM note ORDER BY updated_at DESC LIMIT 8',
    )
    .map((row) => ({
      key: `note:${row.id}`,
      kind: 'note' as const,
      question: row.title,
      reason: `你最近写过这条笔记：${row.title}`,
    }))

  const questionSeeds = db
    .all<{ id: string; content: string; created_at: number }>(
      `SELECT id, content, created_at FROM qa_message
       WHERE role = 'user' AND length(content) >= 4 AND length(content) <= 120
       ORDER BY created_at DESC LIMIT 8`,
    )
    .map((row) => ({
      key: `question:${row.id}`,
      kind: 'question' as const,
      question: row.content,
      reason: '你最近问过这个问题',
    }))

  const used = recentSeedKeys(db, now)
  const pick = (seeds: DiscoverySeed[]) => seeds.filter((seed) => !used.has(seed.key))
  const day = Math.floor(now / (24 * 60 * 60 * 1000))

  const categoriesProvided = Array.isArray(interests.categories)
  const configuredCategories = (interests.categories ?? [])
    .filter((value) => isDiscoveryCategory(value))
  const tagSeeds = Array.from(
    new Set(
      (interests.tags ?? [])
        .map((tag) => tag.trim().replace(/^#/, ''))
        .filter((tag) => tag.length >= 2 && tag.length <= 24),
    ),
  ).map((tag) => ({
    key: `tag:${tag}`,
    kind: 'interest' as const,
    question: `${tag} 深度长文 原理 实践 复盘`,
    reason: `你想看「${tag}」`,
  }))
  const enabledCategories = categoriesProvided
    ? configuredCategories
    : DISCOVERY_CATEGORIES.map((item) => item.id).filter((kind) =>
        kind === 'tech' || kind === 'growth' || kind === 'health'
          ? interests[kind as 'tech' | 'growth' | 'health']
          : false,
      )
  const categoriesForSeeds =
    enabledCategories.length > 0
      ? enabledCategories
      : tagSeeds.length > 0
        ? []
        : ['tech']
  const interestSeeds = categoriesForSeeds.flatMap((kind) =>
    (CATEGORY_SEEDS[kind] ?? []).map((seed, index) => ({
      key: `interest:${kind}:${index}`,
      kind: 'interest' as const,
      question: seed.question,
      reason: seed.reason,
    })),
  )
  const dayCategory =
    categoriesForSeeds[day % Math.max(1, categoriesForSeeds.length)]
  const interestForDay = interestSeeds.filter((seed) =>
    dayCategory ? seed.key.startsWith(`interest:${dayCategory}:`) : false,
  )

  const available = {
    gap: pick(gapSeeds),
    note: pick(noteSeeds),
    question: pick(questionSeeds),
    interest: pick([...interestForDay, ...tagSeeds]),
  }
  const order: SeedKind[] =
    day % 2 === 0
      ? ['interest', 'gap', 'note', 'question']
      : ['gap', 'interest', 'note', 'question']

  const result: DiscoverySeed[] = []
  for (const kind of order) result.push(...available[kind])
  return result
}

export function gapSeedForConcept(
  db: Db,
  conceptId: string,
  slot: CoverageSlot,
): DiscoverySeed | null {
  const concept = coverageForConcept(db, conceptId)
  if (!concept || concept.sourceCount === 0 || concept.filled.includes(slot)) return null
  return {
    key: `gap:${conceptId}:${slot}`,
    kind: 'gap',
    question: `${concept.name}${SLOT_QUERIES[slot]}`,
    reason: `「${concept.name}」还缺${SLOT_LABELS[slot]}`,
  }
}

export interface IgnoreSignals {
  domains: Map<string, number>
  terms: Set<string>
}

/** 把用户忽略过的候选变成弱负信号，用来给相似内容降权。 */
export function ignoreSignals(db: Db, limit = 100): IgnoreSignals {
  const domains = new Map<string, number>()
  const terms = new Set<string>()
  const rows = db.all<{ url: string; title: string; summary: string }>(
    `SELECT url, title, summary FROM discovery_candidate
     WHERE ignored = 1 ORDER BY created_at DESC LIMIT ?`,
    Math.max(1, Math.min(limit, 300)),
  )
  const negativeSources = db.all<{ url: string; title: string; summary: string }>(
    `SELECT s.uri AS url, s.title, COALESCE(s.summary, '') AS summary
     FROM feedback f
     JOIN source s ON s.id = f.target_id
     WHERE f.target_type = 'source' AND f.value = -1
     ORDER BY f.created_at DESC LIMIT ?`,
    Math.max(1, Math.min(limit, 300)),
  )
  const addSignal = (row: { url: string; title: string | null; summary: string | null }) => {
    try {
      const host = new URL(row.url).hostname.replace(/^www\./i, '').toLowerCase()
      domains.set(host, (domains.get(host) ?? 0) + 1)
    } catch {
      /* ignore */
    }
    for (const term of tokenize(`${row.title ?? ''} ${row.summary ?? ''}`)) {
      if (term.length >= 2 && !/^\d+$/.test(term)) terms.add(term)
    }
  }
  for (const row of [...rows, ...negativeSources]) addSignal(row)
  return { domains, terms }
}

export interface RecordRunInput {
  trigger: 'scheduled' | 'manual'
  seed: DiscoverySeed | null
  queries: string[]
  candidateCount: number
  ingestedCount: number
  failedCount: number
  elapsedMs: number
  now: number
}

export function recordDiscoveryRun(db: Db, input: RecordRunInput): string {
  const id = ulid()
  db.run(
    `INSERT INTO discovery_run
       (id, trigger, seed_key, seed_question, seed_reason, queries,
        candidate_count, ingested_count, failed_count, elapsed_ms, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.trigger,
    input.seed?.key ?? '',
    input.seed?.question ?? '',
    input.seed?.reason ?? '',
    JSON.stringify(input.queries),
    input.candidateCount,
    input.ingestedCount,
    input.failedCount,
    input.elapsedMs,
    input.now,
  )
  return id
}

export interface CandidateInsert {
  title: string
  titleZh?: string
  url: string
  source: string
  summary: string
  summaryZh?: string
  score: number
  reason: string
  status: DiscoveryCandidateRecord['status']
  sourceId?: string
}

export function recordDiscoveryCandidates(
  db: Db,
  runId: string,
  candidates: CandidateInsert[],
  now = Date.now(),
): void {
  for (const candidate of candidates) {
    db.run(
      `INSERT INTO discovery_candidate
         (id, run_id, title, title_zh, url, source, summary, summary_zh,
          score, reason, status, source_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ulid(),
      runId,
      candidate.title,
      candidate.titleZh ?? null,
      candidate.url,
      candidate.source,
      candidate.summary.slice(0, 1200),
      candidate.summaryZh ?? null,
      candidate.score,
      candidate.reason,
      candidate.status,
      candidate.sourceId ?? null,
      now,
    )
  }
}

function parseQueries(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

export function discoveryOverview(
  db: Db,
  running: boolean,
  limit = 6,
): DiscoveryOverview {
  const runs: DiscoveryRunRecord[] = db
    .all<{
      id: string
      trigger: string
      seed_key: string
      seed_question: string
      seed_reason: string
      queries: string
      candidate_count: number
      ingested_count: number
      failed_count: number
      elapsed_ms: number
      created_at: number
    }>(
      `SELECT id, trigger, seed_key, seed_question, seed_reason, queries,
              candidate_count, ingested_count, failed_count, elapsed_ms, created_at
       FROM discovery_run ORDER BY created_at DESC LIMIT ?`,
      Math.max(1, Math.min(limit, 20)),
    )
    .map((row) => ({
      id: row.id,
      trigger: row.trigger === 'scheduled' ? 'scheduled' : 'manual',
      seedKey: row.seed_key,
      seedQuestion: row.seed_question,
      seedReason: row.seed_reason,
      queries: parseQueries(row.queries),
      candidateCount: row.candidate_count,
      ingestedCount: row.ingested_count,
      failedCount: row.failed_count,
      elapsedMs: row.elapsed_ms,
      createdAt: row.created_at,
    }))

  const candidates: DiscoveryCandidateRecord[] = db
    .all<{
      id: string
      run_id: string
      title: string
      title_zh: string | null
      url: string
      source: string
      summary: string
      summary_zh: string | null
      score: number
      reason: string
      status: string
      ignored: number
      source_id: string | null
      created_at: number
    }>(
      `SELECT id, run_id, title, title_zh, url, source, summary, summary_zh,
              score, reason, status, ignored, source_id, created_at
       FROM discovery_candidate
       WHERE run_id IN (
         SELECT id FROM discovery_run ORDER BY created_at DESC LIMIT 1
       )
       ORDER BY created_at DESC LIMIT 40`,
    )
    .map((row) => ({
      id: row.id,
      runId: row.run_id,
      title: row.title,
      titleZh: row.title_zh,
      url: row.url,
      source: row.source,
      summary: row.summary,
      summaryZh: row.summary_zh,
      score: row.score,
      reason: row.reason,
      status: (row.status === 'ingested' || row.status === 'failed'
        ? row.status
        : 'candidate') as DiscoveryCandidateRecord['status'],
      ignored: row.ignored === 1,
      sourceId: row.source_id,
      createdAt: row.created_at,
    }))
    .filter(
      (candidate) =>
        !contentPreferenceScore({
          title: candidate.title,
          summary: candidate.summary,
          url: candidate.url,
        }).lowQuality,
    )

  return { runs, candidates, running }
}

export function discoveryCandidateById(
  db: Db,
  id: string,
): DiscoveryCandidateRecord | null {
  const row = db.get<{
    id: string
    run_id: string
    title: string
    title_zh: string | null
    url: string
    source: string
    summary: string
    summary_zh: string | null
    score: number
    reason: string
    status: string
    ignored: number
    source_id: string | null
    created_at: number
  }>(
    `SELECT id, run_id, title, title_zh, url, source, summary, summary_zh,
            score, reason, status, ignored, source_id, created_at
     FROM discovery_candidate WHERE id = ?`,
    id,
  )
  if (!row) return null
  return {
    id: row.id,
    runId: row.run_id,
    title: row.title,
    titleZh: row.title_zh,
    url: row.url,
    source: row.source,
    summary: row.summary,
    summaryZh: row.summary_zh,
    score: row.score,
    reason: row.reason,
    status:
      row.status === 'ingested' || row.status === 'failed'
        ? row.status
        : 'candidate',
    ignored: row.ignored === 1,
    sourceId: row.source_id,
    createdAt: row.created_at,
  }
}

export function setDiscoveryCandidateIgnored(db: Db, id: string, ignored: boolean): boolean {
  return db.run(
    'UPDATE discovery_candidate SET ignored = ? WHERE id = ?',
    ignored ? 1 : 0,
    id,
  ).changes > 0
}

export function markDiscoveryCandidate(
  db: Db,
  id: string,
  status: 'ingested' | 'failed',
  sourceId?: string,
): void {
  db.run(
    'UPDATE discovery_candidate SET status = ?, source_id = (SELECT id FROM source WHERE id = ?) WHERE id = ?',
    status,
    sourceId ?? null,
    id,
  )
}
