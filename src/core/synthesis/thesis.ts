import { z } from 'zod'

import { generateJson, type LlmRequest } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import { claimFingerprint } from '../util/hash.js'
import { ulid } from '../util/id.js'
import { searchText } from '../util/tokenize.js'

export type ThesisKind = 'tension' | 'converge' | 'gap'
export type ThesisStatus = 'candidate' | 'written' | 'approved' | 'rejected'

export interface ThesisEvidence {
  claimId: string
  sourceId: string
  sourceTitle: string
  quote: string
  stance: 'support' | 'oppose' | 'context'
}

export interface Thesis {
  id: string
  kind: ThesisKind
  statement: string
  evidence: ThesisEvidence[]
  article: string | null
  status: ThesisStatus
  createdAt: number
  updatedAt: number
  promotedSourceId?: string | null
}

export interface ThesisOptions {
  runtime: AiRuntime
  modelRef: string
  generateJson?: (req: LlmRequest<unknown>) => Promise<unknown>
}

const DiscoverSchema = z.object({
  theses: z
    .array(
      z.object({
        kind: z.enum(['tension', 'converge', 'gap']),
        statement: z.string(),
        claimIds: z.array(z.string()).default([]),
      }),
    )
    .default([]),
})

const ArticleSchema = z.object({ article: z.string() })

interface ClaimRow {
  id: string
  text: string
  quote: string
  source_id: string
  title: string | null
  title_zh: string | null
}

function claimIndex(db: Db): Map<string, ClaimRow> {
  const rows = db.all<ClaimRow>(
    `SELECT c.id, c.text, c.quote, p.source_id, s.title, s.title_zh
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     JOIN source s ON s.id = p.source_id
     WHERE c.superseded_by IS NULL AND s.removed_at IS NULL AND s.is_synthesis = 0`,
  )
  return new Map(rows.map((row) => [row.id, row]))
}

function mapRow(row: {
  id: string
  kind: string
  statement: string
  evidence: string
  article: string | null
  status: string
  created_at: number
  updated_at: number
  promoted_source_id?: string | null
}): Thesis {
  let evidence: ThesisEvidence[] = []
  try {
    const parsed = JSON.parse(row.evidence) as unknown
    if (Array.isArray(parsed)) evidence = parsed as ThesisEvidence[]
  } catch {
    /* 坏数据当空 */
  }
  return {
    id: row.id,
    kind: row.kind as ThesisKind,
    statement: row.statement,
    evidence,
    article: row.article,
    status: row.status as ThesisStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    promotedSourceId: row.promoted_source_id ?? null,
  }
}

/** 候选与已成形命题（默认排除 rejected） */
export function listTheses(db: Db, status?: 'candidate'): Thesis[] {
  const rows = status
    ? db.all<Parameters<typeof mapRow>[0]>(
        `SELECT t.*, (SELECT s.id FROM source s
          WHERE s.uri = 'synthesis://thesis/' || t.id AND s.removed_at IS NULL
          LIMIT 1) AS promoted_source_id
         FROM thesis t WHERE t.status = ? ORDER BY t.updated_at DESC LIMIT 20`,
        status,
      )
    : db.all<Parameters<typeof mapRow>[0]>(
        `SELECT t.*, (SELECT s.id FROM source s
          WHERE s.uri = 'synthesis://thesis/' || t.id AND s.removed_at IS NULL
          LIMIT 1) AS promoted_source_id
         FROM thesis t WHERE t.status <> 'rejected' ORDER BY t.updated_at DESC LIMIT 20`,
      )
  return rows.map(mapRow)
}

/**
 * 从已有矛盾、精读报告与用户判断中提出值得发散写作的命题。
 * 证据引用必须真实存在——引用了不存在 claim id 的命题直接丢弃（防幻觉）。
 */
export async function discoverTheses(db: Db, options: ThesisOptions): Promise<number> {
  const claims = claimIndex(db)
  if (claims.size < 2) return 0

  const contradictions = db.all<{ claim_a: string; claim_b: string; reason: string }>(
    `SELECT claim_a, claim_b, reason FROM contradiction WHERE status = 'open' ORDER BY created_at DESC LIMIT 12`,
  )
  const reports = db.all<{ id: string; title: string | null; dek: string | null }>(
    `SELECT s.id, s.title, json_extract(s.report, '$.dek') AS dek
     FROM source s WHERE s.report IS NOT NULL AND s.removed_at IS NULL AND s.is_synthesis = 0
     ORDER BY s.fetched_at DESC LIMIT 30`,
  )
  const judgments = db.all<{ text: string; title: string | null }>(
    `SELECT j.text, s.title FROM judgment j
     JOIN source s ON s.id = j.source_id
     WHERE j.superseded_by IS NULL AND j.cleared_at IS NULL AND s.removed_at IS NULL
     ORDER BY j.written_at DESC LIMIT 20`,
  )
  if (contradictions.length === 0 && reports.length < 2) return 0

  const material = [
    contradictions.length > 0
      ? `已发现的相反说法：\n${contradictions
          .map((c) => `- [${c.claim_a}] vs [${c.claim_b}]：${c.reason ?? ''}`)
          .join('\n')}`
      : '',
    reports.length > 0
      ? `各篇精读报告的脉络：\n${reports.map((r) => `- [${r.id}] ${r.title ?? ''}：${r.dek ?? ''}`).join('\n')}`
      : '',
    judgments.length > 0
      ? `用户写下的判断：\n${judgments.map((j) => `- 《${j.title ?? ''}》：${j.text}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')

  const call =
    options.generateJson ?? (generateJson as unknown as (req: LlmRequest<unknown>) => Promise<unknown>)
  let result: z.infer<typeof DiscoverSchema>
  try {
    result = (await call({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'discover@v1',
      schema: DiscoverSchema,
      system: '你从材料的分歧、共识与空白里发现值得写一篇发散文章的命题。你只提出命题，不编造证据。',
      prompt: `${material}

从上面提出最多 3 个值得系统写一篇发散文章的命题：
- tension：两方立场对立，值得裁决梳理
- converge：多篇材料不约而同指向同一件事，但用户还没有判断
- gap：从材料分布看明显缺一块拼图
每个命题必须引用上面出现过的 claim id（方括号里的）作为证据，至少 1 个；引不出就不提。
statement 是一句具体的、可争论的判断，不是“关于X的思考”这种标签。`,
      temperature: 0.3,
      maxOutputTokens: 1500,
      timeoutMs: 120_000,
    })) as z.infer<typeof DiscoverSchema>
  } catch {
    return 0
  }

  let created = 0
  const now = Date.now()
  for (const item of result.theses.slice(0, 3)) {
    const statement = item.statement.trim()
    if (statement.length < 8) continue
    const fp = claimFingerprint(statement)
    const dup = db.get<{ id: string }>('SELECT id FROM thesis WHERE statement_fp = ? LIMIT 1', fp)
    if (dup) continue
    const valid = item.claimIds.map((id) => claims.get(id)).filter(Boolean) as ClaimRow[]
    if (valid.length === 0) continue // 引用不存在的证据 → 丢弃
    const evidence: ThesisEvidence[] = valid.map((row) => ({
      claimId: row.id,
      sourceId: row.source_id,
      sourceTitle: row.title_zh?.trim() || row.title?.trim() || '未命名来源',
      quote: row.quote,
      stance: 'context' as const,
    }))
    // tension：两条证据时标出对立方向
    if (item.kind === 'tension' && evidence.length >= 2) {
      evidence[0] = { ...evidence[0]!, stance: 'support' }
      evidence[1] = { ...evidence[1]!, stance: 'oppose' }
    }
    const id = ulid()
    db.run(
      `INSERT INTO thesis (id, kind, statement, statement_fp, evidence, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'candidate', ?, ?)`,
      id,
      item.kind,
      statement,
      fp,
      JSON.stringify(evidence),
      now,
      now,
    )
    created += 1
  }
  return created
}

/** 写一篇带证据链与自我限制的发散文章。 */
export async function writeThesisArticle(
  db: Db,
  thesisId: string,
  options: ThesisOptions,
): Promise<string | null> {
  const row = db.get<{ kind: string; statement: string; evidence: string }>(
    'SELECT kind, statement, evidence FROM thesis WHERE id = ?',
    thesisId,
  )
  if (!row) return null
  let evidence: ThesisEvidence[] = []
  try {
    evidence = JSON.parse(row.evidence) as ThesisEvidence[]
  } catch {
    /* noop */
  }
  if (evidence.length === 0) return null

  const judgments = db.all<{ text: string; title: string | null }>(
    `SELECT j.text, s.title FROM judgment j
     JOIN source s ON s.id = j.source_id
     WHERE j.superseded_by IS NULL AND j.cleared_at IS NULL
       AND s.id IN (${evidence.map(() => '?').join(',')})`,
    ...evidence.map((e) => e.sourceId),
  )

  const call =
    options.generateJson ?? (generateJson as unknown as (req: LlmRequest<unknown>) => Promise<unknown>)
  try {
    const result = (await call({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'article@v1',
      schema: ArticleSchema,
      system:
        '你写一篇系统的发散文章：跨材料形成自己的观点，证据链完整，观点与推断明确区分。' +
        '推断必须标注，可能错在哪必须写。不为圆滑而空泛。',
      prompt: `命题（${row.kind}）：${row.statement}

证据：
${evidence.map((e) => `- [来源：${e.sourceTitle}]（原文：“${e.quote.slice(0, 80)}”）${e.stance === 'oppose' ? '（对立方）' : ''}`).join('\n')}

${judgments.length > 0 ? `用户已有判断（可呼应或反驳）：\n${judgments.map((j) => `- 《${j.title ?? ''}》：${j.text}`).join('\n')}` : ''}

写 1200–2000 字 Markdown：
1. 开头一段直接亮出这个命题和你的立场。
2. 正文沿证据展开，每个关键论断标注 [来源：标题]；对立方证据必须呈现，不许裁决式忽略。
3. 属于你的推断段落以“**系统的推断（非原文观点）**”开头。
4. 结尾两小节：“这个推断可能错在……”（自我限制）与“什么证据会改变这个判断”。
只输出 {"article": "markdown 全文"}。`,
      temperature: 0.4,
      maxOutputTokens: 4000,
      timeoutMs: 180_000,
    })) as z.infer<typeof ArticleSchema>
  const article = result.article.trim()
  if (article.length < 200) return null
  db.run(
    `UPDATE thesis SET article = ?, status = 'written', updated_at = ? WHERE id = ?`,
    article,
    Date.now(),
    thesisId,
  )
  return article
  } catch {
    return null
  }
}

export function decideThesis(db: Db, thesisId: string, decision: 'approved' | 'rejected'): boolean {
  if (decision !== 'approved' && decision !== 'rejected') return false
  const changed = db.run(
    `UPDATE thesis SET status = ?, updated_at = ? WHERE id = ? AND status <> 'rejected'`,
    decision,
    Date.now(),
    thesisId,
  )
  return changed.changes > 0
}

/**
 * 把已认可的发散文章存回资料库（is_synthesis=1）：可搜索、可再读，
 * 但不会充当其他问题的证据；source_ancestor 记录衍生关系防自我佐证。
 */
export function promoteThesisToSource(db: Db, thesisId: string): string | null {
  const thesis = db.get<{
    id: string
    statement: string
    article: string | null
    status: string
    evidence: string
  }>('SELECT id, statement, article, status, evidence FROM thesis WHERE id = ?', thesisId)
  if (!thesis || thesis.status !== 'approved' || !thesis.article) return null
  const article = thesis.article

  // 幂等：同一命题已存回资料库了就返回既有记录，避免连点产生重复
  const existing = db.get<{ id: string }>(
    'SELECT id FROM source WHERE uri = ? AND removed_at IS NULL',
    `synthesis://thesis/${thesis.id}`,
  )
  if (existing) return existing.id

  let evidence: ThesisEvidence[] = []
  try {
    evidence = JSON.parse(thesis.evidence) as ThesisEvidence[]
  } catch {
    /* noop */
  }

  const now = Date.now()
  const sourceId = ulid()
  const title = article.split('\n').find((l) => l.startsWith('# '))?.slice(2).trim() || thesis.statement
  const hash = claimFingerprint(article)

  db.tx(() => {
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, is_synthesis, derivation_depth, meta, created_at)
       VALUES (?, ?, 'synthesis', ?, ?, ?, ?, 'ready', 1, 1, ?, ?)`,
      sourceId,
      `synthesis://thesis/${thesis.id}`,
      title.slice(0, 120),
      now,
      hash,
      `synthesis://thesis/${thesis.id}`,
      JSON.stringify({
        origin: 'thesis',
        thesisId: thesis.id,
        derivedFrom: [...new Set(evidence.map((e) => e.sourceId))],
      }),
      now,
    )
    db.run(
      `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at, finished_at)
       VALUES (?, ?, 'synthesis', 'system', 'thesis', 'article@v1', '0.1.0', 'ok', ?, ?)`,
      `run-${sourceId}`,
      sourceId,
      now,
      now,
    )
    db.run(
      `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
       VALUES (?, ?, 0, ?, ?, 0, ?, ?)`,
      `p-${sourceId}`,
      sourceId,
      article,
      searchText(article),
      article.length,
      now,
    )
    // 从文章生成 claim（可被搜索命中），但检索证据时整源排除
    const firstParagraph =
      article
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#') && !l.startsWith('>')) ?? ''
    const points = [thesis.statement, firstParagraph].filter(
      (t, i, arr) => t.length >= 8 && arr.indexOf(t) === i,
    )
    for (const [index, text] of points.slice(0, 2).entries()) {
      const quote = article.slice(0, Math.min(200, article.length))
      db.run(
        `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
           kind, confidence, salience, derivation_depth, fingerprint, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'opinion', 0.6, 0.5, 1, ?, ?)`,
        `c-syn-${sourceId}-${index}`,
        `p-${sourceId}`,
        `run-${sourceId}`,
        quote,
        quote.length,
        text,
        searchText(text),
        claimFingerprint(text),
        now,
      )
    }
    for (const ancestor of [...new Set(evidence.map((e) => e.sourceId))]) {
      db.run(
        'INSERT OR IGNORE INTO source_ancestor (source_id, ancestor_source_id, depth) VALUES (?, ?, 1)',
        sourceId,
        ancestor,
      )
    }
  })
  return sourceId
}
