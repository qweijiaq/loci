import type {
  InboxItem,
  InboxOptions,
  InboxPassage,
  ItemDetail,
  RelatedSource,
  SourceStatus,
} from '../../shared/models.js'
import type { Db } from '../db/db.js'
import { cosine, fromBlob } from '../ai/embeddings.js'
import { ftsQuery, tokenize } from '../util/tokenize.js'
import { loadEvidence } from './ask.js'
import { mapSource, SOURCE_SELECT, type SourceRow } from './read.js'

const MAX_MATCHES = 200
const DEFAULT_LIMIT = 100
const SNIPPET_RADIUS = 80

interface SourceMatch {
  sourceId: string
  snippet: string
  passageId?: string
  matches: Array<{ passageId: string; snippet: string }>
  score: number
}

function clampLimit(limit: number | undefined): number {
  return Math.max(1, Math.min(limit ?? DEFAULT_LIMIT, 500))
}

function toInboxItem(row: SourceRow): InboxItem {
  const summary = mapSource(row)
  return {
    ...summary,
    status: (summary.status as SourceStatus | undefined) ?? 'raw',
    unread: row.opened_at == null,
  }
}

/** 查询词切出来的片段词；中文两字词、拉丁词都保留。 */
function queryTerms(query: string): string[] {
  const terms = Array.from(new Set(tokenize(query))).filter((term) => term.length >= 2)
  return terms.length > 0 ? terms : [query.trim().toLowerCase()].filter(Boolean)
}

function firstHit(
  text: string,
  query: string,
  terms: string[],
): { index: number; length: number } {
  const lower = text.toLowerCase()
  for (const term of [query.trim().toLowerCase(), ...terms]) {
    if (!term) continue
    const index = lower.indexOf(term)
    if (index >= 0) return { index, length: term.length }
  }
  return { index: -1, length: 0 }
}

/** 命中位置前后各取 ~80 字，避免把整段原文塞进列表。 */
export function makeSnippet(text: string, query: string, radius = SNIPPET_RADIUS): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  const hit = firstHit(normalized, query, queryTerms(query))
  if (hit.index < 0) {
    const end = Math.min(normalized.length, radius * 2)
    return `${normalized.slice(0, end).trim()}${end < normalized.length ? '…' : ''}`
  }
  const start = Math.max(0, hit.index - radius)
  const end = Math.min(normalized.length, hit.index + hit.length + radius)
  return `${start > 0 ? '…' : ''}${normalized.slice(start, end).trim()}${
    end < normalized.length ? '…' : ''
  }`
}

/**
 * 关键词 → 资源。优先 passage_fts（bm25），不可用或零命中时退回 LIKE。
 * 同一个资源只保留第一条（最相关）命中。
 */
function matchSources(db: Db, query: string): SourceMatch[] {
  const q = query.trim()
  if (!q) return []

  const matches = new Map<string, SourceMatch>()
  let rank = 0
  const nextScore = () => 1 / (60 + rank++)
  const add = (sourceId: string, snippet: string, passageId?: string) => {
    const existing = matches.get(sourceId)
    if (!existing) {
      matches.set(sourceId, {
        sourceId,
        snippet,
        passageId,
        matches: passageId ? [{ passageId, snippet }] : [],
        score: nextScore(),
      })
      return
    }
    if (
      passageId &&
      existing.matches.length < 3 &&
      !existing.matches.some((match) => match.passageId === passageId)
    ) {
      existing.matches.push({ passageId, snippet })
    }
  }

  // 中文译名/摘要也参与检索；外文资料翻成中文后应该能用中文搜到。
  const translatedTerms = queryTerms(q)
  if (translatedTerms.length > 0) {
    const clause = translatedTerms
      .map(
        () =>
          '(lower(COALESCE(title_zh, \'\')) LIKE lower(?) OR lower(COALESCE(summary_zh, \'\')) LIKE lower(?))',
      )
      .join(' OR ')
    const params: string[] = []
    for (const term of translatedTerms) params.push(`%${term}%`, `%${term}%`)
    params.push(String(MAX_MATCHES))
    const rows = db.all<{
      id: string
      title_zh: string | null
      summary_zh: string | null
    }>(
      `SELECT id, title_zh, summary_zh FROM source
       WHERE removed_at IS NULL AND (${clause})
       ORDER BY fetched_at DESC
       LIMIT ?`,
      ...params,
    )
    for (const row of rows) {
      const title = row.title_zh ?? ''
      const summary = row.summary_zh ?? ''
      const text = title.toLowerCase().includes(q.toLowerCase()) ? title : summary || title
      add(row.id, makeSnippet(text, q))
    }
  }

  if (db.ftsAvailable) {
    const match = ftsQuery(q)
    if (match) {
      try {
        const rows = db.all<{ id: string; source_id: string; text: string }>(
          `SELECT p.id, p.source_id, p.text
           FROM passage_fts f
           JOIN passage p ON p.id = f.passage_id
           JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
           WHERE passage_fts MATCH ?
           ORDER BY bm25(passage_fts)
           LIMIT ?`,
          match,
          MAX_MATCHES,
        )
        for (const row of rows) add(row.source_id, makeSnippet(row.text, q), row.id)
      } catch {
        /* FTS 语法错误时退回 LIKE */
      }
    }
  }

  if (matches.size === 0) {
    const titleRows = db.all<{ id: string; title: string | null }>(
      `SELECT id, title FROM source
       WHERE removed_at IS NULL AND lower(COALESCE(title, '')) LIKE lower(?)
       ORDER BY fetched_at DESC
       LIMIT ?`,
      `%${q}%`,
      MAX_MATCHES,
    )
    for (const row of titleRows) add(row.id, (row.title ?? '').trim() || q)

    const terms = queryTerms(q)
    const clause = terms.map(() => 'text LIKE ?').join(' OR ')
    const rows = db.all<{ id: string; source_id: string; text: string }>(
      `SELECT id, source_id, text FROM passage
       WHERE source_id NOT IN (SELECT id FROM source WHERE removed_at IS NOT NULL) AND (${clause})
       ORDER BY source_id, seq
       LIMIT ?`,
      ...terms.map((term) => `%${term}%`),
      MAX_MATCHES,
    )
    for (const row of rows) add(row.source_id, makeSnippet(row.text, q), row.id)
  }

  return [...matches.values()].sort((a, b) => b.score - a.score)
}

function buildItems(
  db: Db,
  sourceIds: string[],
  snippets: Map<string, string>,
): InboxItem[] {
  if (sourceIds.length === 0) return []
  const placeholders = sourceIds.map(() => '?').join(',')
  const rows = db.all<SourceRow>(
    `${SOURCE_SELECT} WHERE s.id IN (${placeholders})`,
    ...sourceIds,
  )
  const byId = new Map(rows.map((row) => [row.id, row]))
  return sourceIds.flatMap((id) => {
    const row = byId.get(id)
    if (!row || row.uri.startsWith('retry:')) return []
    const item = toInboxItem(row)
    const snippet = snippets.get(id)
    if (snippet) item.snippet = snippet
    return [item]
  })
}

export function listInbox(
  db: Db,
  options: InboxOptions = {},
): InboxItem[] {
  const limit = clampLimit(options.limit)
  const query = options.query?.trim()

  if (query) {
    const matches = matchSources(db, query)
    const snippets = new Map(matches.map((match) => [match.sourceId, match.snippet]))
    let items = buildItems(
      db,
      matches.map((match) => match.sourceId),
      snippets,
    )
    if (options.status) items = items.filter((item) => item.status === options.status)
    return items.sort((a, b) => b.fetchedAt - a.fetchedAt).slice(0, limit)
  }

  const clauses = ["s.uri NOT LIKE 'retry:%'"]
  const params: (string | number)[] = []
  for (const [column, value] of [['status', options.status], ['kind', options.kind]] as const) {
    if (value) {
      clauses.push(`s.${column} = ?`)
      params.push(value)
    }
  }
  if (options.since) {
    clauses.push('s.fetched_at >= ?')
    params.push(options.since)
  }
  if (options.opened) clauses.push(options.opened === 'yes' ? 's.opened_at IS NOT NULL' : 's.opened_at IS NULL')
  if (options.origin) {
    clauses.push("instr(lower(s.uri || ' ' || coalesce(s.author, '')), lower(?)) > 0")
    params.push(options.origin)
  }
  params.push(limit, Math.max(0, Math.trunc(options.offset || 0)))
  return db
    .all<SourceRow>(`${SOURCE_SELECT} WHERE ${clauses.join(' AND ')}
      ORDER BY s.fetched_at DESC, s.id DESC LIMIT ? OFFSET ?`, ...params)
    .map(toInboxItem)
}

export interface SemanticSourceMatch {
  sourceId: string
  passageId: string
  snippet: string
  score: number
}

/**
 * 向量召回：拿问句向量和 claim 向量做余弦，按来源保留最相关的一条。
 * 扫描量对个人知识库足够小；没有向量时直接返回空。
 */
export function semanticSourceMatches(
  db: Db,
  queryVector: Float32Array,
  limit = 8,
): SemanticSourceMatch[] {
  if (queryVector.length === 0) return []
  const rows = db.all<{
    source_id: string
    passage_id: string
    text: string
    quote: string
    embedding: Uint8Array
  }>(
    `SELECT p.source_id, p.id AS passage_id, p.text, c.quote, c.embedding
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     WHERE c.superseded_by IS NULL AND c.embedding IS NOT NULL
       AND p.source_id NOT IN (SELECT id FROM source WHERE removed_at IS NOT NULL OR is_synthesis = 1)
     LIMIT 20000`,
  )

  const best = new Map<string, SemanticSourceMatch>()
  for (const row of rows) {
    const vector = fromBlob(row.embedding)
    if (vector.length !== queryVector.length) continue
    const score = cosine(queryVector, vector)
    if (score < 0.38) continue
    const current = best.get(row.source_id)
    if (current && current.score >= score) continue
    best.set(row.source_id, {
      sourceId: row.source_id,
      passageId: row.passage_id,
      snippet: makeSnippet(row.text, row.quote, 90),
      score,
    })
  }

  const ranked = [...best.values()].sort((a, b) => b.score - a.score)
  const top = ranked[0]?.score ?? 0
  return ranked
    .filter((match) => match.score >= Math.max(0.38, top - 0.12))
    .slice(0, Math.max(1, limit))
}

/**
 * 把语义命中的来源追加到关键词结果后面。
 * 已经出现在关键词结果里的来源不重复，避免同一个资源占两行。
 */
export function mergeSemanticSources(
  db: Db,
  items: InboxItem[],
  semantic: SemanticSourceMatch[],
  limit = DEFAULT_LIMIT,
): InboxItem[] {
  const existing = new Set(items.map((item) => item.id))
  const extra = semantic
    .filter((match) => !existing.has(match.sourceId))
    .slice(0, Math.max(0, clampLimit(limit) - items.length))
  if (extra.length === 0) return items

  const snippets = new Map(extra.map((match) => [match.sourceId, match.snippet]))
  const bySource = new Map(extra.map((match) => [match.sourceId, match]))
  const built = buildItems(
    db,
    extra.map((match) => match.sourceId),
    snippets,
  )
  for (const item of built) {
    const match = bySource.get(item.id)
    if (!match) continue
    item.matchKind = 'semantic'
    item.matchPassageId = match.passageId
    item.matches = [{ passageId: match.passageId, snippet: match.snippet }]
  }
  return [...items, ...built]
}

export function searchInbox(db: Db, query: string, limit = DEFAULT_LIMIT): InboxItem[] {
  const q = query.trim()
  if (!q) return []
  const max = clampLimit(limit)
  const matches = matchSources(db, q).slice(0, max)
  const snippets = new Map(matches.map((match) => [match.sourceId, match.snippet]))
  const bySource = new Map(matches.map((match) => [match.sourceId, match]))
  const items = buildItems(
    db,
    matches.map((match) => match.sourceId),
    snippets,
  )
  for (const item of items) {
    const match = bySource.get(item.id)
    if (!match) continue
    if (match.passageId) item.matchPassageId = match.passageId
    if (match.matches.length > 0) item.matches = match.matches
  }
  return items
}

function parseSectionPath(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

function sharedConceptNames(db: Db, sourceId: string, otherId: string): string[] {
  return db
    .all<{ name: string }>(
      `SELECT DISTINCT co.canonical_name AS name
       FROM mention m1
       JOIN claim c1 ON c1.id = m1.claim_id AND c1.superseded_by IS NULL
       JOIN passage p1 ON p1.id = c1.passage_id
       JOIN mention m2 ON m2.concept_id = m1.concept_id
       JOIN claim c2 ON c2.id = m2.claim_id AND c2.superseded_by IS NULL
       JOIN passage p2 ON p2.id = c2.passage_id
       JOIN concept co ON co.id = m1.concept_id
       WHERE p1.source_id = ? AND p2.source_id = ? AND m1.concept_id IS NOT NULL
       ORDER BY co.canonical_name
       LIMIT 2`,
      sourceId,
      otherId,
    )
    .map((row) => row.name)
}

/** 标题/片段作为弱关联：没有共享概念时用，reason 固定为「标题相关」。 */
function weakRelated(db: Db, sourceId: string, limit: number): RelatedSource[] {
  const source = db.get<{ title: string | null }>(
    'SELECT title FROM source WHERE id = ? AND removed_at IS NULL',
    sourceId,
  )
  const title = source?.title?.trim()
  if (!title) return []

  const scores = new Map<string, number>()
  let rank = 0
  const nextScore = () => 1 / (60 + rank++)
  const add = (id: string) => {
    if (id === sourceId) return
    scores.set(id, (scores.get(id) ?? 0) + nextScore())
  }

  if (db.ftsAvailable) {
    const match = ftsQuery(title)
    if (match) {
      try {
        const rows = db.all<{ source_id: string }>(
          `SELECT p.source_id
           FROM passage_fts f
           JOIN passage p ON p.id = f.passage_id
           JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
           WHERE passage_fts MATCH ?
           ORDER BY bm25(passage_fts)
           LIMIT ?`,
          match,
          100,
        )
        for (const row of rows) add(row.source_id)
      } catch {
        /* ignore */
      }
    }
  }

  const terms = Array.from(new Set(tokenize(title))).filter((term) => term.length >= 2)
  if (scores.size === 0 && terms.length > 0) {
    const clause = terms.map(() => "lower(COALESCE(title, '')) LIKE ?").join(' OR ')
    const rows = db.all<{ id: string }>(
      `SELECT id FROM source
       WHERE removed_at IS NULL AND id <> ? AND (${clause})
       ORDER BY fetched_at DESC
       LIMIT ?`,
      sourceId,
      ...terms.map((term) => `%${term.toLowerCase()}%`),
      limit * 3,
    )
    for (const row of rows) add(row.id)
  }

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .flatMap(([id, score]) => {
      const row = db.get<{ title: string | null }>('SELECT title FROM source WHERE id = ? AND removed_at IS NULL', id)
      if (!row) return []
      return [{ id, title: row.title ?? '', reason: '标题相关', score }]
    })
}

export function relatedSources(db: Db, sourceId: string, limit = 5): RelatedSource[] {
  if (!db.get('SELECT 1 FROM source WHERE id = ? AND removed_at IS NULL', sourceId)) return []
  const max = Math.max(1, Math.min(limit, 20))
  const rows = db.all<{ id: string; title: string | null; overlap: number }>(
    `SELECT s.id, s.title, COUNT(DISTINCT m2.concept_id) AS overlap
     FROM mention m1
     JOIN claim c1 ON c1.id = m1.claim_id AND c1.superseded_by IS NULL
     JOIN passage p1 ON p1.id = c1.passage_id
     JOIN mention m2 ON m2.concept_id = m1.concept_id
     JOIN claim c2 ON c2.id = m2.claim_id AND c2.superseded_by IS NULL
     JOIN passage p2 ON p2.id = c2.passage_id
     JOIN source s ON s.id = p2.source_id AND s.removed_at IS NULL
     WHERE p1.source_id = ? AND p2.source_id <> ?
     GROUP BY s.id
     ORDER BY overlap DESC, s.fetched_at DESC
     LIMIT ?`,
    sourceId,
    sourceId,
    max,
  )

  if (rows.length === 0) return weakRelated(db, sourceId, max)

  return rows.map((row) => {
    const names = sharedConceptNames(db, sourceId, row.id)
    return {
      id: row.id,
      title: row.title ?? '',
      reason: names.length > 0 ? `共同主题：${names.join('、')}` : '共同主题',
      score: row.overlap,
    }
  })
}

export function itemDetail(db: Db, id: string, preview = false): ItemDetail {
  const row = db.get<SourceRow>(`${SOURCE_SELECT} WHERE s.id = ?`, id)
  if (!row) return { item: null, claims: [], passages: [], related: [] }

  // 打开即视为已读；只影响未读点，不代表读完了原文。
  const openedAt = preview ? row.opened_at : Date.now()
  if (!preview) db.run('UPDATE source SET opened_at = ? WHERE id = ?', openedAt, id)

  const claimIds = db
    .all<{ id: string }>(
      `SELECT c.id FROM claim c
       JOIN passage p ON p.id = c.passage_id
       WHERE p.source_id = ? AND c.superseded_by IS NULL
       ORDER BY c.salience DESC, c.created_at ASC
       LIMIT 200`,
      id,
    )
    .map((claim) => claim.id)

  const passages: InboxPassage[] = db
    .all<{
      id: string
      text: string
      translation: string | null
      section_path: string | null
      page: number | null
      start_ms: number | null
    }>(
      `SELECT p.id, p.text, pt.text AS translation,
              p.section_path, p.page, p.start_ms
       FROM passage p
       LEFT JOIN passage_translation pt ON pt.passage_id = p.id
       WHERE p.source_id = ? ORDER BY p.seq`,
      id,
    )
    .map((passage) => ({
      id: passage.id,
      text: passage.text,
      translation: passage.translation,
      sectionPath: parseSectionPath(passage.section_path),
      page: passage.page ?? null,
      startMs: passage.start_ms ?? null,
    }))

  const readingRow = db.get<{
    passage_id: string | null
    mode: string
    updated_at: number
  }>('SELECT passage_id, mode, updated_at FROM reading_state WHERE source_id = ?', id)
  const reading =
    readingRow && readingRow.mode !== 'original'
      ? {
          passageId: readingRow.passage_id,
          mode: readingRow.mode as 'zh' | 'bilingual',
          updatedAt: readingRow.updated_at,
        }
      : readingRow
        ? {
            passageId: readingRow.passage_id,
            mode: 'original' as const,
            updatedAt: readingRow.updated_at,
          }
        : null

  const reportRow = db.get<{
    report: string | null
    report_error: string | null
    report_generated_at: number | null
    transcript_clean: string | null
    body_override: string | null
    body_edited_at: number | null
    digest_edited_at: number | null
    report_edited_at: number | null
  }>(
    `SELECT report, report_error, report_generated_at, transcript_clean,
            body_override, body_edited_at, digest_edited_at, report_edited_at
     FROM source WHERE id = ?`,
    id,
  )
  let report: ItemDetail['report'] = null
  try {
    report = reportRow?.report ? (JSON.parse(reportRow.report) as ItemDetail['report']) : null
  } catch {
    report = null
  }

  return {
    item: toInboxItem({ ...row, opened_at: openedAt }),
    claims: loadEvidence(db, claimIds),
    passages,
    related: relatedSources(db, id),
    reading,
    report,
    reportError: reportRow?.report_error ?? null,
    reportGeneratedAt: reportRow?.report_generated_at ?? null,
    transcriptClean: reportRow?.transcript_clean ?? null,
    bodyOverride: reportRow?.body_override ?? null,
    bodyEditedAt: reportRow?.body_edited_at ?? null,
    digestEditedAt: reportRow?.digest_edited_at ?? null,
    reportEditedAt: reportRow?.report_edited_at ?? null,
  }
}

export function saveReadingState(
  db: Db,
  sourceId: string,
  passageId: string | null,
  mode: 'original' | 'zh' | 'bilingual',
): boolean {
  if (!['original', 'zh', 'bilingual'].includes(mode)) return false
  return db.run(
    `INSERT INTO reading_state (source_id, passage_id, mode, updated_at)
     SELECT id, ?, ?, ? FROM source s
     WHERE s.id = ? AND s.removed_at IS NULL AND (? IS NULL OR EXISTS (
       SELECT 1 FROM passage WHERE id = ? AND source_id = s.id
     ))
     ON CONFLICT(source_id) DO UPDATE SET
       passage_id = excluded.passage_id,
       mode = excluded.mode,
       updated_at = excluded.updated_at`,
    passageId,
    mode,
    Date.now(),
    sourceId,
    passageId,
    passageId,
  ).changes > 0
}

/** Apply filters before paging. Select the highest-ranked matching passage per source. */
export function searchPage(db: Db, options: InboxOptions) {
  const q = options.query?.trim() ?? ''
  const terms = queryTerms(q).slice(0, 24)
  const filters = ["s.removed_at IS NULL","s.uri NOT LIKE 'retry:%'"]
  const args: (string|number)[] = []
  for (const [column,v] of [['status',options.status],['kind',options.kind]] as const) {
    if (v) { filters.push(`s.${column}=?`); args.push(v) }
  }
  if (options.opened) filters.push(options.opened==='yes'?'s.opened_at IS NOT NULL':'s.opened_at IS NULL')
  if (options.since) { filters.push('s.fetched_at>=?'); args.push(options.since) }
  if (options.origin) {
    filters.push("instr(lower(s.uri || ' ' || coalesce(s.author,'')),lower(?))>0")
    args.push(options.origin)
  }
  if(!q){
    const total=db.get<{n:number}>('SELECT count(*) n FROM source s WHERE '+filters.join(' AND '),...args)!.n
    return {items:listInbox(db,options),total}
  }
  const match = db.ftsAvailable ? ftsQuery(q) : ''
  const run = (fts:string,offset=Math.max(0,Math.trunc(options.offset||0))) => {
    const values = [...args]
    const meta = "lower(coalesce(title,'')||' '||coalesce(title_zh,'')||' '||coalesce(summary_zh,''))"
    const hits = [
      `SELECT id, NULL pid, 0 rank FROM eligible WHERE instr(${meta},lower(?))>0`,
      `SELECT id, NULL pid, 2 rank FROM eligible WHERE ${terms.map(()=>`instr(${meta},lower(?))>0`).join(' OR ') || '0'}`,
    ]
    values.push(q,...terms)
    if(fts) {
      hits.push(`SELECT p.source_id,p.id, 1 + rank FROM passage_fts f JOIN passage p ON f.passage_id=p.id
        JOIN eligible e ON p.source_id=e.id WHERE passage_fts MATCH ?`)
      values.push(fts)
    } else if (terms.length) {
      hits.push(`SELECT p.source_id,p.id,1 FROM passage p JOIN eligible e ON e.id=p.source_id WHERE ${terms.map(()=>'instr(lower(p.text),lower(?))>0').join(' OR ')}`)
      values.push(...terms)
    }
    return db.all<{id:string;pids:string;total:number}>(`WITH eligible AS MATERIALIZED (
        SELECT s.id,s.fetched_at,s.title,s.title_zh,s.summary_zh FROM source s WHERE ${filters.join(' AND ')}
      ), hits AS (${hits.join(' UNION ALL ')}), ordered AS (
        SELECT id,pid,rank,row_number() OVER(PARTITION BY id,pid IS NULL ORDER BY rank,pid) pos FROM hits
      ), ranked AS (
        SELECT id,json_group_array(pid ORDER BY pos) FILTER(WHERE pid IS NOT NULL) pids,min(rank) score FROM ordered WHERE pos<=3 GROUP BY id
      ) SELECT r.id,r.pids,count(*) OVER() total FROM ranked r JOIN eligible e ON e.id=r.id
        ORDER BY score,e.fetched_at DESC,r.id DESC LIMIT ? OFFSET ?`,
      ...values,clampLimit(options.limit),offset)
  }
  let rows
  try {
    rows=run(match || '')
    if(!rows.length&&match&&(!options.offset||!run(match,0).length))rows=run('')
  }catch(err){
    if(!match)throw err
    rows=run('')
  }
  const items=buildItems(db,rows.map(r=>r.id),new Map())
  const pids=rows.map(row=>JSON.parse(row.pids) as string[])
  const passages=db.all<{id:string;text:string}>('SELECT id,text FROM passage WHERE id IN (SELECT value FROM json_each(?))',JSON.stringify(pids.flat()))
  const snippets=new Map(passages.map(p=>[p.id,makeSnippet(p.text,q)]))
  for(const [index,item] of items.entries()){
    item.matchKind='keyword'
    item.matches=pids[index]!.map(passageId=>({passageId,snippet:snippets.get(passageId)??''}))
    item.matchPassageId=item.matches[0]?.passageId
    item.snippet=item.matches[0]?.snippet
  }
  return {items,total: rows[0]?.total??0}
}
