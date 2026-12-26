import { recordUsage } from '../desk.js'
import { generateText, streamText } from 'ai'
import { z } from 'zod'

import type {
  AskResult,
  AskScope,
  ClaimEvidence,
  NoteSummary,
} from '../../shared/models.js'
import { cosine, embedQuery, fromBlob } from '../ai/embeddings.js'
import { checkTextFinish, generateJson } from '../ai/llm.js'
import {
  findConnection,
  isConnectionUsable,
  fallbackReason,
  isQuotaError,
  resolveModel,
  textFallbackRefs,
  type AiRuntime,
} from '../ai/models.js'
import type { Db } from '../db/db.js'
import { ftsQuery, tokenize } from '../util/tokenize.js'
import { relatedSources } from './inbox.js'
import { searchNotes } from './threads.js'

export type { AskScope } from '../../shared/models.js'

interface Ranked {
  claimId: string
  score: number
  relation: 'primary' | 'related'
  /** 问句向量的余弦相关度（有向量检索时才存在），用于排序与充分性判断 */
  semantic?: number
}

/** 语义相关度及格线：低于它的内容不足以支撑答案 */
const RELEVANCE_FLOOR = 0.55

/** 证据里是否至少有一条真正语义相关；没有向量信号时退回“两条来源互证”。 */
export function evidenceRelevance(
  ranked: readonly { semantic?: number }[],
): boolean {
  if (ranked.some((row) => row.semantic !== undefined)) {
    return ranked.some((row) => (row.semantic ?? 0) >= RELEVANCE_FLOOR)
  }
  return ranked.length >= 2
}

interface ResolvedScope {
  primary: string[]
  related: string[]
}

export interface AskContext {
  db: Db
  runtime: AiRuntime
  fastModel: string
  strongModel: string
  demoMode: boolean
}

const ANSWER_SYSTEM =
  '你是一位作者，负责把已有资料整理成一篇可以独立阅读的短文，而不是在聊天里回答问题。'

const COMPARE_QUESTION = '请对比这些资料：共同点、关键分歧、各自结论、哪篇更值得读。'

/** 笔记只是辅助理解，不能单独支撑事实。 */
const NOTES_LIMIT = 2
const NOTE_MISSING = '这个结论来自你之前的笔记，建议回到原文确认'
const CLAIM_CITATION = /\[claim:[A-Za-z0-9_-]+\]/

function loadNotes(db: Db, question: string): NoteSummary[] {
  if (!question.trim()) return []
  return searchNotes(db, question, NOTES_LIMIT)
}

function notesContext(notes: NoteSummary[]): string {
  return notes
    .map((note, index) => `[笔记 ${index + 1}] 标题：${note.title}\n${note.body.trim()}`)
    .join('\n\n')
}

/** 只有笔记、没有原文证据时的回答：明确标注不是事实依据。 */
function noteOnlyAnswer(notes: NoteSummary[], started: number): AskResult {
  const body = notes
    .map((note) => `- ${note.title}：${note.body.replace(/\s+/g, ' ').trim().slice(0, 160)}`)
    .join('\n')
  return {
    answer: `原文证据里没有找到直接对应的内容。以下来自你之前的笔记，仅供参考：\n\n${body}`,
    mode: 'extractive',
    sufficient: false,
    missing: NOTE_MISSING,
    claims: [],
    elapsedMs: Date.now() - started,
  }
}

function buildAnswerPrompt(
  question: string,
  context: string,
  notes: NoteSummary[] = [],
): string {
  const notesSection =
    notes.length > 0
      ? `

## 来自你之前的笔记（辅助，不是证据）

${notesContext(notes)}
`
      : ''

  return `主题：${question}

## 可用证据

${context}
${notesSection}
## 写作要求

1. 第一行是标题，以 "# " 开头。标题要具体，不要写「关于…的总结」。
2. 正文 3–6 个自然段，逻辑连贯；需要时可以加 "## " 小标题。
3. 用连续的段落写，不要罗列要点。只有内容本身是步骤时才用列表。
4. 每个事实性句子后面标注 [claim:id]，可以放在句末。
5. 只能使用上面给出的证据，不要补充常识，也不要编造数据。
6. 不要写「根据提供的资料」「综上所述」「希望对你有帮助」这类元话术。
7. 证据不足时，在最后一段坦白说明还缺什么，不要硬写。
8. 篇幅跟着证据走：证据少就写短，不要注水。
9. 证据的来源关系（本次选定 / 相关篇）只用于你判断，不要在正文输出 [primary]、[related] 字样。正文只输出 [claim:id]。
10. 「来自你之前的笔记」只是你之前的理解，不能当作事实依据；用到时在句末标 [note]，并尽量回到上面的证据核对。没有 [claim:id] 支撑的结论不要当成事实。`
}

/** 解析作用域：primary 是用户选定的资料，related 是扩展出来的相关篇。 */
function resolveScope(db: Db, scope?: AskScope): ResolvedScope {
  if (!scope) return { primary: [], related: [] }

  const primary = new Set<string>()
  for (const id of scope.sourceIds ?? []) if (id) primary.add(id)
  if (scope.sourceId) primary.add(scope.sourceId)

  const related = new Set<string>()
  if (scope.includeRelated && scope.sourceId) {
    for (const item of relatedSources(db, scope.sourceId, 5)) {
      if (!primary.has(item.id)) related.add(item.id)
    }
  }

  return { primary: [...primary], related: [...related] }
}

function sourceFilter(
  ids: string[],
  sinceDays?: number,
): { sql: string; params: string[] } {
  const clauses: string[] = []
  const params: string[] = []
  // 回收站原文仅保留供恢复，派生文章可阅读但不能作为回答依据。先过滤再限量。
  clauses.push('p.source_id NOT IN (SELECT id FROM source WHERE removed_at IS NOT NULL OR is_synthesis = 1)')
  if (ids.length > 0) {
    clauses.push(`p.source_id IN (${ids.map(() => '?').join(',')})`)
    params.push(...ids)
  }
  if (sinceDays && sinceDays > 0) {
    clauses.push(
      `p.source_id IN (SELECT id FROM source WHERE removed_at IS NULL AND fetched_at >= ?)`,
    )
    params.push(String(Date.now() - sinceDays * 24 * 60 * 60 * 1000))
  }
  return { sql: ` AND ${clauses.join(' AND ')}`, params }
}

function relationMap(
  db: Db,
  claimIds: string[],
  related: Set<string>,
): Map<string, 'primary' | 'related'> {
  const map = new Map<string, 'primary' | 'related'>()
  if (claimIds.length === 0 || related.size === 0) return map

  const placeholders = claimIds.map(() => '?').join(',')
  const rows = db.all<{ id: string; source_id: string }>(
    `SELECT c.id, p.source_id
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     WHERE c.id IN (${placeholders})`,
    ...claimIds,
  )
  for (const row of rows) {
    map.set(row.id, related.has(row.source_id) ? 'related' : 'primary')
  }
  return map
}

function applyRelations(evidence: ClaimEvidence[], ranked: Ranked[]): ClaimEvidence[] {
  const relations = new Map(ranked.map((row) => [row.claimId, row.relation]))
  return evidence.map((item) => ({
    ...item,
    scope: relations.get(item.claimId) ?? 'primary',
  }))
}

function buildScopeSources(evidence: ClaimEvidence[]): AskResult['scopeSources'] {
  const sources = new Map<string, { id: string; title: string; relation: 'primary' | 'related' }>()
  for (const item of evidence) {
    if (sources.has(item.sourceId)) continue
    sources.set(item.sourceId, {
      id: item.sourceId,
      title: item.sourceTitle ?? item.sourceUri,
      relation: item.scope ?? 'primary',
    })
  }
  return sources.size > 0 ? [...sources.values()] : undefined
}

function evidenceContextLine(item: ClaimEvidence, index: number): string {
  return `[${index + 1}] [${item.scope ?? 'primary'}] id=${item.claimId} | 来源:${
    item.sourceTitle ?? item.sourceUri
  } | ${item.text}`
}

function extractiveLine(item: ClaimEvidence): string {
  return `- ${item.text} [claim:${item.claimId}]`
}

export async function ask(
  question: string,
  ctx: AskContext,
  scope?: AskScope,
): Promise<AskResult> {
  const started = Date.now()
  const queryVector = await embedQuery(ctx.runtime, question)
  const ranked = retrieve(ctx.db, question, scope, queryVector)
  const ids = ranked.slice(0, 14).map((row) => row.claimId)
  const evidence = applyRelations(loadEvidence(ctx.db, ids), ranked)
  const scopeSources = buildScopeSources(evidence)
  const notes = loadNotes(ctx.db, question)

  if (evidence.length === 0) {
    if (notes.length > 0) return noteOnlyAnswer(notes, started)
    return {
      answer: '已存资料里还没有找到和这个问题相关的内容。',
      mode: 'extractive',
      sufficient: false,
      missing: '可以先存几篇相关资料，或点下方「深度研究」去公开来源补料。',
      claims: [],
      elapsedMs: Date.now() - started,
    }
  }

  const useModel = !ctx.demoMode && modelUsable(ctx.runtime, ctx.strongModel)

  if (!useModel) {
    const body = evidence.slice(0, 8).map(extractiveLine).join('\n')
    return {
      answer: `本次未调用模型，以下是从资料中检索到的要点。\n\n${body}`,
      mode: 'extractive',
      sufficient: evidenceRelevance(ranked),
      missing: evidenceRelevance(ranked) ? '' : '检索到的内容和问题相关度不高，建议换个说法或补充资料。',
      claims: evidence,
      elapsedMs: Date.now() - started,
      scopeSources,
    }
  }

  const schema = z.object({
    sufficient: z.boolean().default(true),
    answer: z.string().default(''),
    missing: z.string().default(''),
    used_claims: z.array(z.string()).default([]),
  })

  const callAnswer = async (items: ClaimEvidence[]) => {
    const context = items.map(evidenceContextLine).join('\n')
    return generateJson({
      db: ctx.db,
      runtime: ctx.runtime,
      modelRef: ctx.strongModel,
      promptVersion: 'answer@v1',
      schema,
      system: ANSWER_SYSTEM,
      prompt: `${buildAnswerPrompt(question, context, notes)}

补充：如果证据之间矛盾，在同一段里同时呈现两种说法。
另外把 sufficient（证据是否足够）和 missing（缺什么）填进 JSON。`,
      temperature: 0,
      maxOutputTokens: 4000,
      coerce: (raw) => {
        if (typeof raw === 'string') {
          return { answer: raw, sufficient: true, missing: '', used_claims: [] }
        }
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const obj = raw as Record<string, unknown>
          return {
            ...obj,
            answer:
              obj.answer ?? obj.text ?? obj.content ?? obj.markdown ?? obj.result ?? obj.response ?? '',
            sufficient: obj.sufficient ?? true,
            missing: obj.missing ?? '',
            used_claims: obj.used_claims ?? obj.usedClaims ?? [],
          }
        }
        return raw
      },
    })
  }

  let usedEvidence = evidence
  let result: z.infer<typeof schema>
  try {
    result = await callAnswer(evidence)
  } catch (firstError) {
    console.error('[ask] first answer attempt failed', firstError instanceof Error ? firstError.message : firstError)
    try {
      usedEvidence = evidence.slice(0, 6)
      result = await callAnswer(usedEvidence)
    } catch (retryError) {
      console.error('[ask] retry answer attempt failed', retryError instanceof Error ? retryError.message : retryError)
      const body = evidence.slice(0, 8).map(extractiveLine).join('\n')
      return {
        answer: `模型调用失败，以下是从资料中检索到的要点。\n\n${body}`,
        mode: 'extractive',
        sufficient: evidenceRelevance(ranked),
        missing: evidenceRelevance(ranked) ? '' : '检索到的内容和问题相关度不高，建议换个说法或补充资料。',
        claims: evidence,
        elapsedMs: Date.now() - started,
        scopeSources,
      }
    }
  }

  if (!result.answer.trim()) {
    const body = evidence.slice(0, 8).map(extractiveLine).join('\n')
    return {
      answer: `模型没有返回可用答案，以下是从资料中检索到的要点。\n\n${body}`,
      mode: 'extractive',
      sufficient: evidenceRelevance(ranked),
      missing: evidenceRelevance(ranked) ? '' : '检索到的内容和问题相关度不高，建议换个说法或补充资料。',
      claims: evidence,
      elapsedMs: Date.now() - started,
      scopeSources,
    }
  }

  const allowed = new Set(usedEvidence.map((item) => item.claimId))
  const answer = sanitizeCitations(result.answer, allowed)
  const cited = CLAIM_CITATION.test(answer)

  return {
    answer,
    mode: 'model',
    sufficient: cited && result.sufficient,
    missing: cited ? result.missing : notes.length ? NOTE_MISSING : '回答没有有效引用，建议核对原文。',
    claims: evidence,
    elapsedMs: Date.now() - started,
    scopeSources,
  }
}

function sanitizeCitations(answer: string, allowed: Set<string>): string {
  return answer.replace(/\[claim:([A-Za-z0-9_-]+)\]/g, (whole, id: string) =>
    allowed.has(id) ? whole : '',
  )
}

function modelUsable(runtime: AiRuntime, modelRef: string): boolean {
  const name = modelRef.split(':')[0] ?? ''
  const connection = findConnection(runtime, name)
  return Boolean(connection && isConnectionUsable(connection))
}

export function retrieve(
  db: Db,
  question: string,
  scope?: AskScope,
  queryVector?: Float32Array | null,
): Ranked[] {
  const resolved = resolveScope(db, scope)
  const allowed = [...resolved.primary, ...resolved.related]
  const filter = sourceFilter(allowed, scope?.sinceDays)
  const scores = new Map<string, number>()
  const add = (id: string, rank: number) => {
    scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + rank))
  }

  if (db.ftsAvailable) {
    const match = ftsQuery(question)
    if (match) {
      try {
        const rows = db.all<{ claim_id: string }>(
          `SELECT f.claim_id
           FROM claim_fts f
           JOIN claim c ON c.id = f.claim_id
           JOIN passage p ON p.id = c.passage_id
           WHERE claim_fts MATCH ? AND c.superseded_by IS NULL${filter.sql}
           ORDER BY bm25(claim_fts)
           LIMIT 40`,
          match,
          ...filter.params,
        )
        rows.forEach((row, index) => add(row.claim_id, index))
      } catch {
        /* FTS 语法错误时退回 LIKE */
      }
    }
  }

  const terms = Array.from(new Set(tokenize(question))).filter((t) => t.length >= 2).slice(0, 10)
  if (terms.length > 0) {
    const likeParams = terms.map((t) => `%${t}%`)
    const clause = terms.map(() => 'c.text LIKE ?').join(' OR ')
    // 命中词数越多越靠前，其次按显著度；否则 LIKE 的行序是插入序，等于把排名交给偶然
    const hitCount = terms.map(() => 'CASE WHEN c.text LIKE ? THEN 1 ELSE 0 END').join(' + ')
    const rows = db.all<{ id: string }>(
      `SELECT c.id
       FROM claim c
       JOIN passage p ON p.id = c.passage_id
       WHERE c.superseded_by IS NULL AND (${clause})${filter.sql}
       ORDER BY (${hitCount}) DESC, c.salience DESC, c.created_at DESC
       LIMIT 40`,
      ...likeParams,
      ...filter.params,
      ...likeParams,
    )
    rows.forEach((row, index) => add(row.id, index))
  }

  // 概念命中：更精确的一路。一次批量查询替代逐概念 N+1。
  const conceptTerms = terms.slice(0, 6)
  if (conceptTerms.length > 0) {
    const likeClause = conceptTerms.map(() => 'lower(canonical_name) LIKE ?').join(' OR ')
    const matched = db.all<{ id: string }>(
      `SELECT id FROM concept WHERE status = 'active' AND (${likeClause}) LIMIT 30`,
      ...conceptTerms.map((t) => `%${t.toLowerCase()}%`),
    )
    if (matched.length > 0) {
      const placeholders = matched.map(() => '?').join(',')
      const rows = db.all<{ claim_id: string }>(
        `SELECT claim_id FROM (
           SELECT m.claim_id,
                  ROW_NUMBER() OVER (PARTITION BY m.concept_id ORDER BY c.confidence DESC) AS rank
           FROM mention m
           JOIN claim c ON c.id = m.claim_id
           JOIN passage p ON p.id = c.passage_id
           WHERE m.concept_id IN (${placeholders}) AND c.superseded_by IS NULL${filter.sql}
         ) WHERE rank <= 8`,
        ...matched.map((row) => row.id),
        ...filter.params,
      )
      rows.forEach((row, index) => add(row.claim_id, index))
    }
  }

  // 多选对比时，确保每个被选中的来源都至少有 3 条候选，
  // 不能因为固定问题只和其中一篇有词面重合，就把其他篇漏掉。
  if (resolved.primary.length > 1) {
    for (const sourceId of resolved.primary) {
      const rows = db.all<{ id: string }>(
        `SELECT c.id
         FROM claim c
         JOIN passage p ON p.id = c.passage_id
         WHERE c.superseded_by IS NULL AND p.source_id = ?${filter.sql}
         ORDER BY c.salience DESC, c.created_at ASC
         LIMIT 3`,
        sourceId, ...filter.params,
      )
      for (const row of rows) scores.set(row.id, (scores.get(row.id) ?? 0) + 10)
    }
  }

  // 语义召回：问句向量和 claim 向量做余弦。它必须与词面列表同量级，
  // 否则真实语义会被「共用某个汉字」的噪声压过去。
  const semantic = new Map<string, number>()
  if (queryVector) {
    const filter = sourceFilter(allowed, scope?.sinceDays)
    const rows = db.all<{ id: string; embedding: Uint8Array }>(
      `SELECT c.id, c.embedding
       FROM claim c
       JOIN passage p ON p.id = c.passage_id
       WHERE c.superseded_by IS NULL AND c.embedding IS NOT NULL${filter.sql}
       LIMIT 20000`,
      ...filter.params,
    )
    for (const row of rows) {
      const similarity = cosine(queryVector, fromBlob(row.embedding))
      if (similarity < 0.32) continue
      semantic.set(row.id, Math.max(semantic.get(row.id) ?? 0, similarity))
      scores.set(row.id, (scores.get(row.id) ?? 0) + similarity * 0.42)
    }
  }

  // 时间窗口（本周简报）不依赖问题里的词：直接取窗口内最显著的 claim。
  if (scope?.sinceDays && scope.sinceDays > 0) {
    const rows = db.all<{ id: string }>(
      `SELECT c.id
       FROM claim c
       JOIN passage p ON p.id = c.passage_id
       WHERE c.superseded_by IS NULL${filter.sql}
       ORDER BY c.salience DESC, c.created_at ASC
       LIMIT 20`,
      ...filter.params,
    )
    for (const row of rows) scores.set(row.id, (scores.get(row.id) ?? 0) + 10)
  }

  // 指定了来源但问题本身没有词面命中时（典型场景：多选对比的固定问题），
  // 仍然把选定来源里最显著的 claim 作为候选，作用域本身已经限定了范围。
  if (scores.size === 0 && allowed.length > 0) {
    const rows = db.all<{ id: string }>(
      `SELECT c.id
       FROM claim c
       JOIN passage p ON p.id = c.passage_id
       WHERE c.superseded_by IS NULL${filter.sql}
       ORDER BY c.salience DESC, c.created_at ASC
       LIMIT 40`,
      ...filter.params,
    )
    rows.forEach((row, index) => add(row.id, index))
  }

  const ranked = [...scores.entries()]
    .map(([claimId, score]) => ({ claimId, score }))
    .sort((a, b) => b.score - a.score)

  const relations = relationMap(db, ranked.map((row) => row.claimId), new Set(resolved.related))
  return ranked.map((row) => ({
    ...row,
    relation: relations.get(row.claimId) ?? 'primary',
    semantic: semantic.get(row.claimId),
  }))
}

export type StreamEvent =
  | { type: 'evidence'; claims: ClaimEvidence[] }
  | { type: 'notice'; message: string }
  | { type: 'delta'; text: string }
  | {
      type: 'done'
      origin: import('../../shared/evidence.js').AnswerOrigin
      answer: string
      sufficient: boolean
      missing: string
      elapsedMs: number
      model?: string
    }

/**
 * 流式问答：先秒回证据，再逐字吐答案。
 * 用户不会盯着一个空白的「检索中」等十几秒。
 */
export async function streamAnswer(
  question: string,
  ctx: AskContext,
  onEvent: (event: StreamEvent) => void,
  scope?: AskScope,
  signal?: AbortSignal,
): Promise<void> {
  const started = Date.now()
  const abortSignal = signal
    ? AbortSignal.any([AbortSignal.timeout(120_000), signal])
    : AbortSignal.timeout(120_000)
  const queryVector = await embedQuery(ctx.runtime, question)
  const ranked = retrieve(ctx.db, question, scope, queryVector)
  const ids = ranked.slice(0, 10).map((row) => row.claimId)
  const evidence = applyRelations(loadEvidence(ctx.db, ids), ranked)
  const notes = loadNotes(ctx.db, question)

  onEvent({ type: 'evidence', claims: evidence })

  if (evidence.length === 0) {
    if (notes.length > 0) {
      const answer = noteOnlyAnswer(notes, started)
      onEvent({
        type: 'done',
        origin: 'notes',
        answer: answer.answer,
        sufficient: false,
        missing: NOTE_MISSING,
        elapsedMs: Date.now() - started,
      })
      return
    }
    onEvent({
      type: 'done',
      origin: 'empty',
      answer: scope?.sinceDays
        ? `最近 ${scope.sinceDays} 天新增的资料里，没有找到与问题相关的内容。`
        : '已存资料里还没有找到和这个问题相关的内容。',
      sufficient: false,
      missing: scope?.sinceDays
        ? '可以先存几条新内容，或者看全部收藏。'
        : '可以先存几篇相关资料，或点下方「深度研究」去公开来源补料。',
      elapsedMs: Date.now() - started,
    })
    return
  }

  const useModel = !ctx.demoMode && modelUsable(ctx.runtime, ctx.strongModel)
  const allowed = new Set(evidence.map((item) => item.claimId))
  const sufficient = evidenceRelevance(ranked)

  if (!useModel) {
    const parts = evidence
      .slice(0, 5)
      .map(
        (item) => `${item.text.replace(/[。.]?$/, '。')} [claim:${item.claimId}]`,
      )
    const body =
      parts.length <= 2 ? parts.join('') : `${parts.slice(0, 2).join('')}\n\n${parts.slice(2).join('')}`
    onEvent({
      type: 'done',
      origin: 'evidence',
      answer: body,
      sufficient,
      missing: sufficient ? '' : '现有资料与问题的关联较弱，建议换个说法或补充资料。',
      elapsedMs: Date.now() - started,
    })
    return
  }

  const context = evidence.map(evidenceContextLine).join('\n')

  const system = ANSWER_SYSTEM
  const prompt = buildAnswerPrompt(question, context, notes)
  const candidates = [ctx.strongModel, ...textFallbackRefs(ctx.runtime, ctx.strongModel)]

  let text = ''
  let usedRef: string | undefined
  let interrupted = false
  let lastError: unknown

  for (const [index, ref] of candidates.entries()) {
    const next = candidates[index + 1]
    try {
      const model = resolveModel(ref, ctx.runtime)
      text = ''
      const result = streamText({
        model,
        system,
        prompt,
        temperature: 0,
        maxOutputTokens: 4000,
        reasoning: 'none',
        abortSignal,
      })
      for await (const delta of result.textStream) {
        text += delta
        onEvent({ type: 'delta', text: delta })
      }
      recordUsage(ctx.db,ref,'ask',await Promise.resolve(result.totalUsage).catch(()=>undefined))
      if (text.trim()) {
        checkTextFinish(await result.finishReason)
        usedRef = ref
        lastError = undefined
        break
      }

      // 有些兼容端点不真正支持流式：退回一次性生成
      const fallback = await generateText({
        model,
        system,
        prompt,
        temperature: 0,
        maxOutputTokens: 4000,
        reasoning: 'none',
        abortSignal,
      })
      recordUsage(ctx.db,ref,'ask',fallback.usage)
      if (fallback.text.trim()) {
        text = fallback.text
        onEvent({ type: 'delta', text })
        checkTextFinish(fallback.finishReason)
        usedRef = ref
        lastError = undefined
        break
      }
      lastError = new Error('模型没有返回内容')
    } catch (error) {
      lastError = error
      // 已经吐了一部分就别重试，避免答案重复；但要告诉用户答案不完整
      if (text.trim()) {
        interrupted = true
        onEvent({ type: 'notice', message: '生成在中途被打断，答案可能不完整' })
        usedRef = ref
        lastError = undefined
        break
      }
    }

    if (!next || !isQuotaError(lastError)) break
    onEvent({
      type: 'notice',
      message: `${fallbackReason(lastError)}，已从 ${ref} 切换到 ${next}`,
    })
  }

  if (!text.trim() && lastError) {
    const body = evidence.slice(0, 8).map(extractiveLine).join('\n\n')
    text = `模型调用失败，以下是从资料中检索到的要点。\n\n${body}`
    onEvent({ type: 'delta', text })
  }

  const answer = sanitizeCitations(text, allowed)
  const cited = CLAIM_CITATION.test(answer)

  onEvent({
    type: 'done',
    origin: interrupted ? 'interrupted' : !usedRef ? 'fallback' : 'model',
    answer,
    sufficient: Boolean(usedRef) && !interrupted && cited && sufficient,
    missing: interrupted ? '生成中途停止，建议重试。'
      : !usedRef ? '仅列出已检索到的要点，可检查模型连接后重试。'
      : !cited ? notes.length ? NOTE_MISSING : '回答没有有效引用，建议核对原文。'
      : sufficient ? '' : '现有资料与问题的关联较弱，建议换个说法或补充资料。',
    elapsedMs: Date.now() - started,
    model: usedRef,
  })
}

/**
 * 多选对比：固定问题 + 显式来源列表，避免让模型自己决定对比范围。
 * 少于 2 条时直接报错，不编造对比。
 */
export async function compareSources(
  db: Db,
  ctx: AskContext,
  sourceIds: string[],
): Promise<AskResult> {
  const ids = Array.from(
    new Set(sourceIds.map((id) => id.trim()).filter((id) => id.length > 0)),
  )
  if (ids.length < 2) throw new Error('至少选择 2 条资料才能对比')
  return ask(COMPARE_QUESTION, { ...ctx, db }, { sourceIds: ids })
}

export function loadEvidence(db: Db, claimIds: string[]): ClaimEvidence[] {
  if (claimIds.length === 0) return []
  const placeholders = claimIds.map(() => '?').join(',')
  const rows = db.all<{
    claim_id: string
    text: string
    quote: string
    kind: string
    confidence: number
    source_id: string
    title: string | null
    title_zh: string | null
    uri: string
    passage_id: string
    passage_text: string
    evidence: string | null
    start_ms: number | null
    end_ms: number | null
    page: number | null
    corroboration_count: number
  }>(
    `SELECT c.id AS claim_id, c.text, c.quote, c.kind, c.confidence,
            s.id AS source_id, s.title, s.title_zh, s.uri,
            p.id AS passage_id, p.text AS passage_text, c.evidence,
            p.start_ms, p.end_ms, p.page,
            (SELECT COUNT(*) FROM corroboration cb WHERE cb.claim_id = c.id) AS corroboration_count
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
     WHERE c.id IN (${placeholders}) AND c.superseded_by IS NULL`,
    ...claimIds,
  )

  const index = new Map(claimIds.map((id, i) => [id, i]))
  return rows
    .map((row) => {
      const quoteStart = Math.max(0, row.passage_text.indexOf(row.quote))
      return {
        claimId: row.claim_id,
        text: row.text,
        quote: row.quote,
        kind: row.kind as ClaimEvidence['kind'],
        confidence: row.confidence,
        sourceId: row.source_id,
        sourceTitle: row.title_zh ?? row.title,
        sourceUri: row.uri,
        passageId: row.passage_id,
        passageText: row.passage_text,
        evidence: parseEvidence(row.evidence, row.quote, quoteStart, row.passage_id),
        quoteStart,
        quoteEnd: quoteStart + row.quote.length,
        startMs: row.start_ms,
        endMs: row.end_ms,
        page: row.page,
        corroborationCount: row.corroboration_count,
      } satisfies ClaimEvidence
    })
    .sort((a, b) => (index.get(a.claimId) ?? 0) - (index.get(b.claimId) ?? 0))
}

function parseEvidence(
  raw: string | null,
  quote: string,
  quoteStart: number,
  passageId: string,
): Array<{ quote: string; quoteStart: number; passageId: string }> {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown
    if (Array.isArray(parsed)) {
      const list = parsed
        .map((item) => item as { text?: string; quote?: string; quoteStart?: number; passageId?: string })
        .filter((item) => typeof item.quote === 'string')
        .map((item) => ({
          text: typeof item.text === 'string' ? item.text : undefined,
          quote: item.quote as string,
          quoteStart: Number(item.quoteStart ?? 0),
          passageId: String(item.passageId ?? ''),
        }))
      if (list.length > 0) return list
    }
  } catch {
    /* ignore */
  }
  return [{ quote, quoteStart, passageId }]
}
