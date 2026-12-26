import type {
  ClaimEvidence,
  ClaimListItem,
  ConceptDetail,
  CoverageItem,
  CoverageSlot,
  DailyReading,
  DigestItem,
  GraphStats,
  RelationItem,
  SourceDigest,
  SourceStatus,
  SourceSummary,
  TodayOverview,
  TopicGraph,
  TopicGraphEdge,
  TopicOverview,
  WeeklyOverview,
  WeeklyTakeaway,
} from '../../shared/models.js'
import type { Db } from '../db/db.js'
import { ftsQuery, tokenize } from '../util/tokenize.js'
import { loadEvidence } from './ask.js'

const SLOT_ORDER: CoverageSlot[] = [
  'definition',
  'mechanism',
  'procedure',
  'evidence',
  'case',
  'controversy',
]

export const SOURCE_SELECT = `SELECT s.id, s.uri, s.kind, s.title, s.title_zh,
       s.author, s.fetched_at, s.quality, s.summary, s.summary_zh, s.takeaways, s.summary_model,
       s.status, s.status_error, s.digest, s.digest_model, s.processed_at, s.opened_at,
       (SELECT COUNT(*) FROM claim c JOIN passage p ON p.id = c.passage_id
        WHERE p.source_id = s.id AND c.superseded_by IS NULL) AS claim_count,
       (SELECT COUNT(DISTINCT m.concept_id) FROM mention m
        JOIN claim c2 ON c2.id = m.claim_id
        JOIN passage p2 ON p2.id = c2.passage_id
        WHERE p2.source_id = s.id AND m.concept_id IS NOT NULL) AS concept_count
     FROM (SELECT * FROM source WHERE removed_at IS NULL) s`

export interface SourceRow {
  id: string
  uri: string
  kind: string
  title: string | null
  title_zh: string | null
  author: string | null
  fetched_at: number
  quality: string
  summary: string | null
  summary_zh: string | null
  takeaways: string | null
  summary_model: string | null
  status: string
  status_error: string | null
  digest: string | null
  digest_model: string | null
  processed_at: number | null
  opened_at: number | null
  claim_count: number
  concept_count: number
}

function parseDigestItems(value: unknown): DigestItem[] {
  if (!Array.isArray(value)) return []
  const items: DigestItem[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    const text = typeof item.text === 'string' ? item.text.trim() : ''
    if (!text) continue
    const rawIds = Array.isArray(item.claimIds)
      ? item.claimIds
      : Array.isArray(item.claim_ids)
        ? item.claim_ids
        : []
    const claimIds = rawIds
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    items.push({ text, claimIds })
  }
  return items
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

/** digest 是生成内容，损坏时按「没有导读」处理，不抛错。 */
export function parseDigest(raw: string | null): SourceDigest | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const data = parsed as Record<string, unknown>
    const tldr = typeof data.tldr === 'string' ? data.tldr.trim() : ''
    if (!tldr) return null
    const minutes = Number(data.readingMinutes ?? data.reading_minutes ?? 1)
    return {
      tldr,
      learnings: parseDigestItems(data.learnings),
      facts: parseDigestItems(data.facts),
      opinions: parseDigestItems(data.opinions),
      limitations: parseStringArray(data.limitations),
      worthReading: data.worthReading === 'read_original' ? 'read_original' : 'summary_only',
      readingMinutes: Number.isFinite(minutes) && minutes > 0 ? Math.max(1, Math.floor(minutes)) : 1,
      suggestedQuestions: parseStringArray(data.suggestedQuestions ?? data.suggested_questions),
    }
  } catch {
    return null
  }
}

export function mapSource(row: SourceRow): SourceSummary {
  let takeaways: string[] = []
  try {
    const parsed = JSON.parse(row.takeaways ?? '[]') as unknown
    if (Array.isArray(parsed)) takeaways = parsed.map((item) => String(item))
  } catch {
    takeaways = []
  }
  return {
    id: row.id,
    uri: row.uri,
    kind: row.kind as SourceSummary['kind'],
    title: row.title,
    titleZh: row.title_zh ?? null,
    author: row.author,
    fetchedAt: row.fetched_at,
    quality: row.quality as SourceSummary['quality'],
    claimCount: row.claim_count,
    conceptCount: row.concept_count,
    summary: row.summary ?? null,
    summaryZh: row.summary_zh ?? null,
    takeaways,
    summaryModel: row.summary_model ?? null,
    status: (row.status as SourceStatus) ?? 'raw',
    statusError: row.status_error ?? null,
    digest: parseDigest(row.digest),
    digestModel: row.digest_model ?? null,
    processedAt: row.processed_at ?? null,
    openedAt: row.opened_at ?? null,
  }
}

export function listSources(db: Db, limit = 100): SourceSummary[] {
  return db
    .all<SourceRow>(`${SOURCE_SELECT} ORDER BY s.fetched_at DESC LIMIT ?`, limit)
    .map(mapSource)
}

export function getSource(db: Db, id: string): SourceSummary | null {
  const row = db.get<SourceRow>(`${SOURCE_SELECT} WHERE s.id = ?`, id)
  return row ? mapSource(row) : null
}

export function sourceDetail(
  db: Db,
  id: string,
  options: { minSalience?: number } = {},
): { source: SourceSummary | null; claims: ClaimListItem[] } {
  return {
    source: getSource(db, id),
    claims: listClaims(db, {
      sourceId: id,
      minSalience: options.minSalience,
      limit: 100,
    }),
  }
}

function mapCoverageRow(row: {
  id: string
  canonical_name: string
  type: string | null
  tier: string
  filled: string | null
  claim_count: number
  source_count: number
}): CoverageItem {
  const filled = new Set((row.filled ?? '').split(',').filter(Boolean))
  return {
    conceptId: row.id,
    name: row.canonical_name,
    type: row.type,
    tier: row.tier === 'core' ? 'core' : 'peripheral',
    filled: SLOT_ORDER.filter((slot) => filled.has(slot)),
    coverage: filled.size / 6,
    claimCount: row.claim_count,
    sourceCount: row.source_count,
  }
}

const COVERAGE_SELECT = `SELECT c.id, c.canonical_name, c.type, c.tier,
       GROUP_CONCAT(cv.slot, ',') FILTER (WHERE cv.filled = 1) AS filled,
       (SELECT COUNT(DISTINCT m.claim_id) FROM mention m
        JOIN claim cl ON cl.id = m.claim_id
        JOIN passage cp ON cp.id = cl.passage_id
        JOIN source cs ON cs.id = cp.source_id AND cs.removed_at IS NULL
        WHERE m.concept_id = c.id AND cl.superseded_by IS NULL) AS claim_count,
       (SELECT COUNT(DISTINCT p.source_id) FROM mention m
        JOIN claim cl2 ON cl2.id = m.claim_id
        JOIN passage p ON p.id = cl2.passage_id
        JOIN source cs ON cs.id = p.source_id AND cs.removed_at IS NULL
        WHERE m.concept_id = c.id AND cl2.superseded_by IS NULL) AS source_count
    FROM concept c
    LEFT JOIN concept_coverage cv ON cv.concept_id = c.id`

export function coverageForConcept(db: Db, conceptId: string): CoverageItem | null {
  const row = db.get<{
    id: string
    canonical_name: string
    type: string | null
    tier: string
    filled: string | null
    claim_count: number
    source_count: number
  }>(
    `${COVERAGE_SELECT}
     WHERE c.status = 'active' AND c.id = ?
     GROUP BY c.id`,
    conceptId,
  )
  return row ? mapCoverageRow(row) : null
}

export function listCoverage(db: Db, limit = 60): CoverageItem[] {
  const rows = db.all<{
    id: string
    canonical_name: string
    type: string | null
    tier: string
    filled: string | null
    claim_count: number
    source_count: number
  }>(
    `${COVERAGE_SELECT}
     WHERE c.status = 'active'
     GROUP BY c.id
     ORDER BY source_count DESC, claim_count DESC, c.canonical_name
     LIMIT ?`,
    limit,
  )

  return rows.map(mapCoverageRow)
}

export function topicOverview(db: Db, limit = 120): TopicOverview {
  const max = Math.max(1, Math.min(limit, 500))
  // 没有活 claim 的概念只是抽取残留，不进入主题总览，也不参与统计。
  const topics = listCoverage(db, 5000).filter((concept) => concept.sourceCount > 0)
  const crossSource = topics.filter((concept) => concept.sourceCount >= 2).length
  const singleSource = topics.filter((concept) => concept.sourceCount === 1).length
  const controversial = topics.filter((concept) =>
    concept.filled.includes('controversy'),
  ).length

  return {
    topics: topics.slice(0, max),
    total: topics.length,
    crossSource,
    singleSource,
    controversial,
  }
}

/** 主题详情：哪些资料讲过、关键原文、相关主题。只读，不产生新内容。 */
/** 主题关系图：节点是主题，边是共同出现在同一篇资料里的次数。 */
export function topicGraph(db: Db, limit = 36): TopicGraph {
  const max = Math.max(2, Math.min(limit, 80))
  const topics = listCoverage(db, 5000)
    .filter((topic) => topic.sourceCount > 0)
    .slice(0, max)
  if (topics.length < 2) return { nodes: [], edges: [] }
  const ids = topics.map((topic) => topic.conceptId)
  const placeholders = ids.map(() => '?').join(',')
  const rows = db.all<{ concept_id: string; source_id: string }>(
    `SELECT DISTINCT m.concept_id, p.source_id
     FROM mention m
     JOIN claim c ON c.id = m.claim_id AND c.superseded_by IS NULL
     JOIN passage p ON p.id = c.passage_id
     JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
     WHERE m.concept_id IN (${placeholders})`,
    ...ids,
  )
  const sourcesByConcept = new Map<string, Set<string>>()
  for (const row of rows) {
    const set = sourcesByConcept.get(row.concept_id) ?? new Set<string>()
    set.add(row.source_id)
    sourcesByConcept.set(row.concept_id, set)
  }
  const edges: TopicGraphEdge[] = []
  for (let i = 0; i < topics.length; i++) {
    for (let j = i + 1; j < topics.length; j++) {
      const left = topics[i]
      const right = topics[j]
      if (!left || !right) continue
      const a = sourcesByConcept.get(left.conceptId)
      const b = sourcesByConcept.get(right.conceptId)
      if (!a || !b) continue
      let shared = 0
      for (const source of a) if (b.has(source)) shared++
      if (shared > 0) {
        edges.push({ source: left.conceptId, target: right.conceptId, weight: shared })
      }
    }
  }
  return {
    nodes: topics.map((topic) => ({
      conceptId: topic.conceptId,
      name: topic.name,
      type: topic.type,
      tier: topic.tier,
      sourceCount: topic.sourceCount,
      claimCount: topic.claimCount,
      coverage: topic.coverage,
    })),
    edges: edges.sort((a, b) => b.weight - a.weight).slice(0, 240),
  }
}

export function conceptDetail(db: Db, conceptId: string): ConceptDetail | null {
  const concept = coverageForConcept(db, conceptId)
  if (!concept) return null

  const sources = db.all<{
    id: string
    title: string | null
    title_zh: string | null
    uri: string
    claim_count: number
  }>(
    `SELECT s.id, s.title, s.title_zh, s.uri, COUNT(DISTINCT c.id) AS claim_count
     FROM mention m
     JOIN claim c ON c.id = m.claim_id AND c.superseded_by IS NULL
     JOIN passage p ON p.id = c.passage_id
     JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
     WHERE m.concept_id = ?
     GROUP BY s.id
     ORDER BY claim_count DESC, s.fetched_at DESC`,
    conceptId,
  ).map((row) => ({
    id: row.id,
    title: row.title,
    titleZh: row.title_zh,
    uri: row.uri,
    claimCount: row.claim_count,
  }))

  const claimIds = db.all<{ id: string }>(
    `SELECT c.id
     FROM mention m
     JOIN claim c ON c.id = m.claim_id AND c.superseded_by IS NULL
     JOIN passage p ON p.id = c.passage_id
     JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
     WHERE m.concept_id = ?
     GROUP BY c.id
     ORDER BY MAX(c.salience) DESC, MAX(c.confidence) DESC, c.created_at ASC, c.id ASC
     LIMIT 8`,
    conceptId,
  ).map((row) => row.id)

  const related = db.all<{
    id: string
    name: string
    shared_sources: number
    shared_claims: number
  }>(
    `SELECT co.id, co.canonical_name AS name,
            COUNT(DISTINCT p2.source_id) AS shared_sources,
            COUNT(DISTINCT c2.id) AS shared_claims
     FROM mention m1
     JOIN claim c1 ON c1.id = m1.claim_id AND c1.superseded_by IS NULL
     JOIN passage p1 ON p1.id = c1.passage_id
     JOIN mention m2 ON m2.concept_id <> m1.concept_id
     JOIN concept co ON co.id = m2.concept_id AND co.status = 'active'
     JOIN claim c2 ON c2.id = m2.claim_id AND c2.superseded_by IS NULL
     JOIN passage p2 ON p2.id = c2.passage_id AND p2.source_id = p1.source_id
     JOIN source s ON s.id = p1.source_id AND s.removed_at IS NULL
     WHERE m1.concept_id = ?
     GROUP BY co.id
     ORDER BY shared_sources DESC, shared_claims DESC, co.canonical_name
     LIMIT 6`,
    conceptId,
  ).map((row) => ({
    conceptId: row.id,
    name: row.name,
    sharedSources: row.shared_sources,
    sharedClaims: row.shared_claims,
  }))

  return {
    concept,
    sources,
    claims: loadEvidence(db, claimIds),
    related,
  }
}

export function listRelations(db: Db, options: { limit?: number; conceptId?: string } = {}): RelationItem[] {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 300))
  const filter = options.conceptId
    ? 'AND (e.src_concept_id = ? OR e.dst_concept_id = ?)'
    : ''
  const params: unknown[] = []
  if (options.conceptId) params.push(options.conceptId, options.conceptId)
  params.push(limit)

  return db.all<{
    edge_id: string
    rel: string
    confidence: number
    claim_id: string
    src_id: string
    src_name: string
    dst_id: string
    dst_name: string
    quote: string
    title: string | null
    uri: string
  }>(
    `SELECT e.id AS edge_id, e.rel, e.confidence, e.claim_id,
            sc.id AS src_id, sc.canonical_name AS src_name,
            dc.id AS dst_id, dc.canonical_name AS dst_name,
            c.quote, s.title, s.uri
     FROM edge e
     JOIN concept sc ON sc.id = e.src_concept_id
     JOIN concept dc ON dc.id = e.dst_concept_id
     JOIN claim c ON c.id = e.claim_id
     JOIN passage p ON p.id = c.passage_id
     JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
     WHERE e.status = 'active' ${filter}
     ORDER BY e.created_at DESC
     LIMIT ?`,
    ...params,
  ).map((row) => ({
    edgeId: row.edge_id,
    rel: row.rel as RelationItem['rel'],
    confidence: row.confidence,
    claimId: row.claim_id,
    srcId: row.src_id,
    srcName: row.src_name,
    dstId: row.dst_id,
    dstName: row.dst_name,
    quote: row.quote,
    sourceTitle: row.title,
    sourceUri: row.uri,
  }))
}

export function graphStats(db: Db): GraphStats {
  const one = (sql: string) => db.get<{ n: number }>(sql)?.n ?? 0
  return {
    sources: one('SELECT COUNT(*) AS n FROM source WHERE removed_at IS NULL'),
    passages: one('SELECT COUNT(*) AS n FROM passage p JOIN source s ON s.id = p.source_id WHERE s.removed_at IS NULL'),
    claims: one(`SELECT COUNT(*) AS n FROM claim c JOIN passage p ON p.id = c.passage_id
      JOIN source s ON s.id = p.source_id WHERE c.superseded_by IS NULL AND s.removed_at IS NULL`),
    concepts: one("SELECT COUNT(*) AS n FROM concept WHERE status = 'active'"),
    edges: one("SELECT COUNT(*) AS n FROM edge WHERE status = 'active'"),
    contradictions: one("SELECT COUNT(*) AS n FROM contradiction WHERE status = 'open'"),
  }
}

export function claimById(db: Db, id: string): ClaimEvidence | null {
  return loadEvidence(db, [id])[0] ?? null
}

/**
 * 浏览知识点。可按概念过滤。
 * conceptNames 用 \u001f 拼接，避免概念名里本身带逗号。
 */
export function listClaims(
  db: Db,
  options: {
    conceptId?: string
    sourceId?: string
    minSalience?: number
    limit?: number
    offset?: number
  } = {},
): ClaimListItem[] {
  const limit = Math.max(1, Math.min(options.limit ?? 50, 200))
  const offset = Math.max(0, options.offset ?? 0)
  const filter = options.conceptId
    ? 'AND EXISTS (SELECT 1 FROM mention m2 WHERE m2.claim_id = c.id AND m2.concept_id = ?)'
    : options.sourceId
      ? 'AND p.source_id = ?'
      : ''
  const salienceFilter = options.minSalience != null ? 'AND c.salience >= ?' : ''
  const params: unknown[] = []
  if (options.conceptId) params.push(options.conceptId)
  else if (options.sourceId) params.push(options.sourceId)
  if (options.minSalience != null) params.push(options.minSalience)
  params.push(limit, offset)

  const rows = db.all<{
    id: string
    text: string
    quote: string
    kind: string
    confidence: number
    created_at: number
    source_id: string
    title: string | null
    uri: string
    corroboration_count: number
    concepts: string | null
  }>(
    `SELECT c.id, c.text, c.quote, c.kind, c.confidence, c.created_at,
            s.id AS source_id, s.title, s.uri,
            (SELECT COUNT(*) FROM corroboration cb WHERE cb.claim_id = c.id) AS corroboration_count,
            (SELECT GROUP_CONCAT(m.concept_id || char(31) || co.canonical_name, char(30))
             FROM mention m JOIN concept co ON co.id = m.concept_id
             WHERE m.claim_id = c.id AND m.concept_id IS NOT NULL) AS concepts
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
     WHERE c.superseded_by IS NULL ${filter} ${salienceFilter}
     ORDER BY c.created_at DESC
     LIMIT ? OFFSET ?`,
    ...params,
  )

  return rows.map((row) => {
    const pairs = (row.concepts ?? '').split('\u001e').filter(Boolean)
    const conceptIds: string[] = []
    const conceptNames: string[] = []
    for (const pair of pairs) {
      const [id, ...rest] = pair.split('\u001f')
      if (!id) continue
      conceptIds.push(id)
      conceptNames.push(rest.join('\u001f'))
    }
    return {
      claimId: row.id,
      text: row.text,
      quote: row.quote,
      kind: row.kind as ClaimListItem['kind'],
      confidence: row.confidence,
      sourceId: row.source_id,
      sourceTitle: row.title,
      sourceUri: row.uri,
      conceptIds,
      conceptNames,
      corroborationCount: row.corroboration_count,
      createdAt: row.created_at,
    }
  })
}

/** 写作素材搜索：返回可直接插入正文的原文 claim。 */
export function searchMaterials(db: Db, query: string, limit = 8): ClaimEvidence[] {
  const q = query.trim()
  if (!q) return []
  const max = Math.max(1, Math.min(limit, 20))
  const ids: string[] = []
  if (db.ftsAvailable) {
    const match = ftsQuery(q)
    if (match) {
      try {
        const rows = db.all<{ claim_id: string }>(
          `SELECT c.id AS claim_id
           FROM claim_fts f
           JOIN claim c ON c.id = f.claim_id
           JOIN passage p ON p.id = c.passage_id
           JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
           WHERE claim_fts MATCH ? AND c.superseded_by IS NULL
           ORDER BY bm25(claim_fts)
           LIMIT ?`,
          match,
          max,
        )
        ids.push(...rows.map((row) => row.claim_id))
      } catch {
        /* 回退 LIKE */
      }
    }
  }
  if (ids.length === 0) {
    const terms = Array.from(new Set(tokenize(q))).filter((term) => term.length >= 2)
    if (terms.length > 0) {
      const clause = terms
        .map(() => '(c.text LIKE ? OR c.quote LIKE ?)')
        .join(' OR ')
      const params: string[] = []
      for (const term of terms) params.push(`%${term}%`, `%${term}%`)
      const rows = db.all<{ id: string }>(
        `SELECT c.id FROM claim c
         JOIN passage p ON p.id = c.passage_id
         JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
         WHERE c.superseded_by IS NULL AND (${clause})
         ORDER BY c.salience DESC, c.created_at ASC
         LIMIT ?`,
        ...params,
        max,
      )
      ids.push(...rows.map((row) => row.id))
    }
  }
  return loadEvidence(db, Array.from(new Set(ids)).slice(0, max))
}

interface RankedReadingRow {
  id: string
  title: string | null
  title_zh: string | null
  summary: string | null
  summary_zh: string | null
  digest: string | null
  uri: string
  fetched_at: number
  opened_at: number | null
  origin: string | null
  discovered_at: number | null
  last_read_at: number | null
  interest_match: number
}

const READING_CONTENT_GATE = `(SELECT COUNT(*)
  FROM claim c JOIN passage p ON p.id = c.passage_id
  WHERE p.source_id = s.id AND c.superseded_by IS NULL) >= 2`

/** 今天只推文章，不推论文页面；论文仍保留在资料库和研究中。 */
const NOT_PAPER_SOURCE = `s.uri NOT LIKE '%arxiv.org/%'
  AND s.uri NOT LIKE '%europepmc.org/%'
  AND s.uri NOT LIKE '%openreview.net/%'
  AND s.uri NOT LIKE '%doi.org/%'
  AND s.uri NOT LIKE '%pubmed.%'`

function cleanOrigin(value: string | null): string {
  if (!value) return '手动保存'
  const head = value.split(/\s+[-|–—]\s+/)[0]?.trim()
  return head || value
}

/** 用户最近在读的主题，用来把「相关性最高」换成一句人话。 */
function topInterestName(db: Db): string | null {
  const row = db.get<{ name: string }>(
    `SELECT c.canonical_name AS name
     FROM concept c
     JOIN mention m ON m.concept_id = c.id
     JOIN claim cl ON cl.id = m.claim_id
     JOIN passage p ON p.id = cl.passage_id
     WHERE c.status = 'active'
       AND c.canonical_name NOT IN (
         'AI', '模型', '系统', '技术', '数据', '方法', '问题', '工具',
         '内容', '用户', '产品', '能力', '工作', '时间', '公司', '平台'
       )
     GROUP BY c.id
     HAVING COUNT(DISTINCT cl.id) >= 2
     ORDER BY
       COUNT(DISTINCT p.source_id) DESC,
       CASE WHEN c.tier = 'core' THEN 1 ELSE 0 END DESC,
       COUNT(DISTINCT cl.id) DESC,
       c.salience DESC
     LIMIT 1`,
  )
  return row?.name ?? null
}

function readingReason(row: RankedReadingRow, interest: string | null): string {
  if (row.origin) {
    return interest && row.interest_match
      ? `和你最近在读的「${interest}」相关`
      : 'AI 为你挑的深度长文'
  }
  if (row.opened_at === null) return '你存过但还没读'
  return '你最近保存的'
}

function buildReading(
  row: RankedReadingRow,
  weekAgo: number,
  interest: string | null,
): DailyReading {
  const digest = parseDigest(row.digest)
  const title = row.title_zh || row.title || row.uri
  return {
    sourceId: row.id,
    title: row.title || title,
    titleZh: row.title_zh,
    summary: row.summary ?? '',
    summaryZh: row.summary_zh,
    tldr: digest?.tldr ?? row.summary_zh ?? row.summary ?? '',
    origin: cleanOrigin(row.origin),
    url: row.uri,
    reason: readingReason(row, interest),
    fetchedAt: row.fetched_at,
    readingMinutes: digest?.readingMinutes ?? 3,
    isNew: (row.discovered_at ?? 0) >= weekAgo,
    unread: row.opened_at === null && row.last_read_at === null,
    lastReadAt: row.last_read_at,
  }
}

function queryReadings(
  db: Db,
  limit: number,
  offset: number,
  interest: string | null,
): RankedReadingRow[] {
  const max = Math.max(1, Math.min(limit, 8))
  const safeOffset = Math.max(0, offset)
  return db.all<RankedReadingRow>(
    `SELECT s.id, s.title, s.title_zh, s.summary, s.summary_zh, s.digest, s.uri,
            s.fetched_at, s.opened_at,
            dc.source AS origin, dc.created_at AS discovered_at,
            rs.updated_at AS last_read_at,
            EXISTS (
              SELECT 1
              FROM mention m2
              JOIN concept c2 ON c2.id = m2.concept_id
              JOIN claim cl2 ON cl2.id = m2.claim_id
              JOIN passage p2 ON p2.id = cl2.passage_id
              WHERE p2.source_id = s.id AND c2.canonical_name = ?
            ) AS interest_match
     FROM source s
     LEFT JOIN discovery_candidate dc ON dc.id = (
       SELECT dc2.id FROM discovery_candidate dc2
       WHERE dc2.source_id = s.id AND dc2.status = 'ingested'
       ORDER BY dc2.created_at DESC LIMIT 1
     )
     LEFT JOIN reading_state rs ON rs.source_id = s.id
     WHERE s.status = 'ready'
       AND s.removed_at IS NULL
       AND s.uri NOT LIKE 'retry:%'
       AND ${READING_CONTENT_GATE}
       AND ${NOT_PAPER_SOURCE}
       AND NOT EXISTS (
         SELECT 1 FROM feedback f
         WHERE f.target_type = 'source' AND f.target_id = s.id AND f.value = -1
       )
     ORDER BY
       CASE WHEN dc.created_at IS NOT NULL THEN 1 ELSE 0 END DESC,
       CASE WHEN s.opened_at IS NULL AND rs.source_id IS NULL THEN 1 ELSE 0 END DESC,
       COALESCE(dc.score, 0) DESC,
       s.fetched_at DESC
     LIMIT ? OFFSET ?`,
    interest,
    Math.max(max * 4, 12),
    safeOffset * max,
  )
}

function queryContinueReading(db: Db, exclude: Set<string>): RankedReadingRow[] {
  const rows = db.all<RankedReadingRow>(
    `SELECT s.id, s.title, s.title_zh, s.summary, s.summary_zh, s.digest, s.uri,
            s.fetched_at, s.opened_at, NULL AS origin, NULL AS discovered_at,
            rs.updated_at AS last_read_at, 0 AS interest_match
     FROM source s
     LEFT JOIN reading_state rs ON rs.source_id = s.id
     WHERE s.status = 'ready'
       AND s.removed_at IS NULL
       AND s.uri NOT LIKE 'retry:%'
       AND ${READING_CONTENT_GATE}
       AND ${NOT_PAPER_SOURCE}
       AND (rs.source_id IS NOT NULL OR s.opened_at IS NULL)
     ORDER BY
       CASE WHEN rs.source_id IS NOT NULL THEN 1 ELSE 0 END DESC,
       COALESCE(rs.updated_at, s.fetched_at) DESC
     LIMIT 12`,
  )
  return rows.filter((row) => !exclude.has(row.id))
}

function weeklyOverview(db: Db, now = Date.now()): WeeklyOverview {
  const from = now - 7 * 24 * 60 * 60 * 1000
  const saved = db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM source
     WHERE removed_at IS NULL AND uri NOT LIKE 'retry:%' AND fetched_at >= ?`,
    from,
  )?.count ?? 0
  const read = db.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM source s
     WHERE s.removed_at IS NULL
       AND (s.opened_at >= ?
        OR EXISTS (
          SELECT 1 FROM reading_state rs
          WHERE rs.source_id = s.id AND rs.updated_at >= ?
        ))`,
    from,
    from,
  )?.count ?? 0
  const notes = db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM note WHERE created_at >= ?',
    from,
  )?.count ?? 0
  const threads = db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM qa_thread WHERE created_at >= ?',
    from,
  )?.count ?? 0
  const feedback = db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM feedback WHERE created_at >= ?',
    from,
  )?.count ?? 0

  const weekSources = db.all<{
    id: string
    title: string | null
    title_zh: string | null
    digest: string | null
  }>(
    `SELECT id, title, title_zh, digest FROM source s
     WHERE s.removed_at IS NULL AND fetched_at >= ? AND status = 'ready'
       AND ${NOT_PAPER_SOURCE}
     ORDER BY
       CASE WHEN opened_at IS NOT NULL THEN 1 ELSE 0 END DESC,
       fetched_at DESC
     LIMIT 20`,
    from,
  )

  const METADATA = /(arxiv|doi|isbn|提交人|提交时间|文件大小|发表渠道|正式发表|论文发表|标识|分类标注|修订|\bUTC\b|\bv\d\b|workshop|会议|期刊|录用)/i
  const takeaways: WeeklyTakeaway[] = []
  for (const source of weekSources) {
    const digest = parseDigest(source.digest)
    if (!digest) continue
    const text = [...digest.learnings, ...digest.facts]
      .map((item) => item.text.trim())
      .find((item) => item.length >= 18 && !METADATA.test(item))
    if (!text) continue
    takeaways.push({
      sourceId: source.id,
      title: source.title_zh || source.title || '未命名资料',
      text,
    })
    if (takeaways.length >= 3) break
  }

  const ids = weekSources.map((source) => source.id)
  const concept =
    ids.length > 0
      ? db.get<{ name: string; sourceCount: number }>(
          `SELECT c.canonical_name AS name,
                  COUNT(DISTINCT p.source_id) AS sourceCount
           FROM concept c
           JOIN mention m ON m.concept_id = c.id
           JOIN claim cl ON cl.id = m.claim_id
           JOIN passage p ON p.id = cl.passage_id
           WHERE c.status = 'active'
             AND c.canonical_name NOT IN (
               'AI', '模型', '系统', '技术', '数据', '方法', '问题', '工具',
               '内容', '用户', '产品', '能力', '工作', '时间', '公司', '平台'
             )
             AND p.source_id IN (${ids.map(() => '?').join(',')})
           GROUP BY c.id
           HAVING COUNT(DISTINCT p.source_id) >= 2
           ORDER BY sourceCount DESC, COUNT(cl.id) DESC
           LIMIT 1`,
          ...ids,
        ) ?? null
      : null

  const openQuestion =
    db.get<{ text: string }>(
      `SELECT text FROM open_question
       WHERE status = 'open'
       ORDER BY hit_count DESC, updated_at DESC
       LIMIT 1`,
    )?.text ?? null

  return {
    from,
    to: now,
    saved,
    read,
    reactions: notes + threads + feedback,
    takeaways,
    concept,
    openQuestion,
    sourceIds: ids,
  }
}

export function todayOverview(db: Db, offset = 0): TodayOverview {
  const now = Date.now()
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000
  const interest = topInterestName(db)

  const buildOne = (row: RankedReadingRow) => buildReading(row, weekAgo, interest)
  const mix = (rows: RankedReadingRow[]): RankedReadingRow[] => {
    const discovered = rows.filter((row) => row.origin)
    const saved = rows.filter((row) => !row.origin)
    const picked: RankedReadingRow[] = []
    if (discovered[0]) picked.push(discovered[0])
    for (const row of saved) {
      if (picked.length >= 3) break
      picked.push(row)
    }
    for (const row of discovered.slice(1)) {
      if (picked.length >= 3) break
      picked.push(row)
    }
    for (const row of rows) {
      if (picked.length >= 3) break
      if (!picked.includes(row)) picked.push(row)
    }
    return picked
  }

  let rows = mix(queryReadings(db, 9, offset, interest))
  if (rows.length === 0 && offset > 0) rows = mix(queryReadings(db, 9, 0, interest))
  const readings = rows.slice(0, 3).map(buildOne)

  const seen = new Set(readings.map((reading) => reading.sourceId))
  let continueReading = queryContinueReading(db, seen)
    .slice(0, 3)
    .map(buildOne)

  const totalSources =
    db.get<{ n: number }>('SELECT COUNT(*) n FROM source WHERE removed_at IS NULL')?.n ?? 0

  // Day 0 兜底：用户刚存入第一篇内容但尚未生成导读（例如未配模型）时，
  // 也要在「今天」展示刚存下的资料，避免看起来像存完就消失了。
  if (readings.length === 0 && continueReading.length === 0 && totalSources > 0) {
    const recentRows = db.all<RankedReadingRow>(
      `SELECT s.id, s.title, s.title_zh, s.summary, s.summary_zh, s.digest, s.uri,
              s.fetched_at, s.opened_at, NULL AS origin, NULL AS discovered_at,
              rs.updated_at AS last_read_at, 0 AS interest_match
       FROM source s
       LEFT JOIN reading_state rs ON rs.source_id = s.id
       WHERE s.removed_at IS NULL
         AND s.uri NOT LIKE 'retry:%'
       ORDER BY s.fetched_at DESC
       LIMIT 3`,
    )
    continueReading = recentRows.map(buildOne)
  }

  let encounter: TodayOverview['encounter'] = null
  const old = db.all<{
    id: string
    title: string | null
    title_zh: string | null
    digest: string
    fetched_at: number
  }>(
    `SELECT id, title, title_zh, digest, fetched_at FROM source
     WHERE removed_at IS NULL AND status = 'ready' AND digest IS NOT NULL
       AND fetched_at < ?
     ORDER BY fetched_at DESC
     LIMIT 200`,
    now - 30 * 24 * 60 * 60 * 1000,
  )
  if (old.length > 0) {
    // 按“天”做种子：同一天内稳定，隔天换一条，避免每次渲染抖动
    const daySeed = Math.floor(now / 86_400_000)
    const pick = old[daySeed % old.length]!
    let tldr = ''
    try {
      tldr = (JSON.parse(pick.digest) as { tldr?: string }).tldr ?? ''
    } catch {
      /* 导读坏了就不展示 */
    }
    if (tldr) {
      encounter = {
        sourceId: pick.id,
        title: pick.title_zh?.trim() || pick.title?.trim() || '很久以前存的一篇',
        tldr,
        ageDays: Math.max(1, Math.floor((now - pick.fetched_at) / 86_400_000)),
      }
    }
  }

  return {
    readings,
    continueReading,
    weekly: weeklyOverview(db, now),
    totalSources,
    encounter,
  }
}

export function dailyReadings(db: Db, limit = 3, offset = 0): DailyReading[] {
  const max = Math.max(1, Math.min(limit, 8))
  const now = Date.now()
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000
  const interest = topInterestName(db)
  let result = queryReadings(db, max, offset, interest)
    .slice(0, max)
    .map((row) => buildReading(row, weekAgo, interest))
  if (result.length === 0 && offset > 0) {
    result = queryReadings(db, max, 0, interest)
      .slice(0, max)
      .map((row) => buildReading(row, weekAgo, interest))
  }
  return result
}

export function sourceRawPath(db: Db, id: string): string | null {
  return db.get<{ raw_path: string }>('SELECT raw_path FROM source WHERE id = ? AND removed_at IS NULL', id)?.raw_path ?? null
}
