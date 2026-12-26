import { z } from 'zod'

import { tokenize } from '../util/tokenize.js'

import type { DigestConflict, DigestItem, SourceDigest } from '../../shared/models.js'
import { generateJson } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'

export const DIGEST_VERSION = 'digest@v1'

const MAX_CLAIMS = 24
const MAX_LIMITATIONS = 4

const GENERIC_QUESTIONS = [
  '这篇的核心结论是什么？',
  '哪些说法有原文依据？',
  '这篇和我存过的内容有什么冲突？',
]

const KIND_LABEL: Record<string, string> = {
  fact: '事实',
  definition: '定义',
  procedure: '流程',
  causal: '因果',
  opinion: '观点',
  quantity: '数据',
  event: '事件',
}

const DigestRawItemSchema = z.object({
  text: z.string(),
  claim_ids: z.array(z.string()).default([]),
  inferred: z.boolean().default(false),
})

const DigestRawConflictSchema = z.object({
  a: DigestRawItemSchema,
  b: DigestRawItemSchema,
  topic: z.string().optional(),
})

/** 模型返回的原始结构（snake_case），交给 validateDigest 做引用校验。 */
const DigestRawSchema = z.object({
  tldr: z.string(),
  learnings: z.array(DigestRawItemSchema).default([]),
  facts: z.array(DigestRawItemSchema).default([]),
  opinions: z.array(DigestRawItemSchema).default([]),
  limitations: z.array(z.string()).default([]),
  worth_reading: z.string().optional(),
  reading_minutes: z.union([z.number(), z.string()]).optional(),
  suggested_questions: z.array(z.string()).default([]),
  conflicts: z.array(DigestRawConflictSchema).default([]),
})

export interface DigestOptions {
  runtime: AiRuntime
  modelRef: string
  demoMode?: boolean
  /** 测试注入；生产环境使用 llm.ts 的 generateJson */
  generateJson?: typeof generateJson
  onModelChange?: (from: string, to: string, error: unknown) => void
}

interface DigestClaimRow {
  id: string
  text: string
  quote: string
  kind: string
  salience: number
}


function claimOverlap(text: string, claim: DigestClaimRow): number {
  const a = new Set(tokenize(text))
  const b = new Set(tokenize(`${claim.text} ${claim.quote}`))
  if (a.size === 0 || b.size === 0) return 0
  let common = 0
  for (const token of a) if (b.has(token)) common++
  return common / Math.min(a.size, b.size)
}

function matchClaimIds(text: string, claims: DigestClaimRow[]): string[] {
  if (!text.trim()) return []
  return claims
    .map((claim) => ({ id: claim.id, score: claimOverlap(text, claim) }))
    .filter((item) => item.score >= 0.25)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((item) => item.id)
}

/**
 * 按 passage 分层取样：轮转每个段落取其中最显著的 claim，直到 max 条。
 * 只按全局 salience 排序会让长文导读偏置到个别高显著段落。
 */
function stratifyClaims<T>(
  rows: Array<T & { seq: number; salience: number }>,
  max: number,
): T[] {
  if (rows.length <= max) return rows
  const byPassage = new Map<number, Array<T & { seq: number; salience: number }>>()
  for (const row of rows) {
    const list = byPassage.get(row.seq) ?? []
    list.push(row)
    byPassage.set(row.seq, list)
  }
  const groups = [...byPassage.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, list]) => list.sort((x, y) => y.salience - x.salience))
  const picked: Array<T & { seq: number; salience: number }> = []
  let cursor = 0
  while (picked.length < max) {
    let advanced = false
    for (const group of groups) {
      if (cursor < group.length) {
        picked.push(group[cursor]!)
        advanced = true
        if (picked.length >= max) break
      }
    }
    if (!advanced) break
    cursor += 1
  }
  return picked
}

/** 模型偶尔把条目写成字符串；这里补齐成对象并回填 claim id。 */
function coerceDigest(raw: unknown, claims: DigestClaimRow[]): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const data = raw as Record<string, unknown>
  const normalize = (value: unknown) =>
    readArray(value).map((item) => {
      if (typeof item === 'string') {
        // 字符串条目没有模型给的出处，按重叠度回填 → 标 inferred
        return { text: item, claim_ids: matchClaimIds(item, claims), inferred: true }
      }
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>
        const text = readString(obj.text ?? obj.point ?? obj.title ?? obj.statement)
        const ids = readArray(obj.claim_ids ?? obj.claimIds)
          .map(readString)
          .filter(Boolean)
        if (ids.length > 0) return { ...obj, claim_ids: ids }
        // 模型漏了 claim_ids：回填并标 inferred，避免看起来像有据的结论
        return { ...obj, claim_ids: matchClaimIds(text, claims), inferred: true }
      }
      return item
    })
  const conflicts = readArray(data.conflicts).map((group) => {
    if (!group || typeof group !== 'object' || Array.isArray(group)) return group
    const record = group as Record<string, unknown>
    const left = record.a ?? record.left
    const right = record.b ?? record.right
    const normalizeOne = (value: unknown) =>
      typeof value === 'string'
        ? { text: value, claim_ids: matchClaimIds(value, claims) }
        : value
    return { ...record, a: normalizeOne(left), b: normalizeOne(right) }
  })

  return {
    ...data,
    learnings: normalize(data.learnings),
    facts: normalize(data.facts),
    opinions: normalize(data.opinions),
    conflicts,
  }
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function normalizeItem(value: unknown, validClaimIds: Set<string>): DigestItem | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  const text = readString(item.text)
  if (!text) return null

  const ids = readArray(item.claim_ids ?? item.claimIds)
    .map((id) => readString(id))
    .filter((id) => id.length > 0 && validClaimIds.has(id))

  const claimIds = [...new Set(ids)]
  if (claimIds.length === 0) return null

  return {
    text,
    claimIds,
    ...(item.inferred === true ? { inferred: true } : {}),
  }
}

/**
 * 校验并规范化导读。
 *
 * 事实 / 学习点 / 观点必须绑定至少一个属于本资源的 claim id；
 * 绑不上的条目直接丢弃，全部丢弃时返回 null（不展示不可信导读）。
 */
export function validateDigest(
  sourceClaimIds: Set<string>,
  raw: unknown,
): SourceDigest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const data = raw as Record<string, unknown>

  const tldr = readString(data.tldr)
  if (!tldr) return null

  const normalizeItems = (value: unknown): DigestItem[] =>
    readArray(value)
      .map((item) => normalizeItem(item, sourceClaimIds))
      .filter((item): item is DigestItem => item !== null)

  const learnings = normalizeItems(data.learnings)
  const facts = normalizeItems(data.facts)
  const opinions = normalizeItems(data.opinions)
  if (learnings.length + facts.length + opinions.length === 0) return null

  const limitations = readArray(data.limitations)
    .map(readString)
    .filter(Boolean)
    .slice(0, MAX_LIMITATIONS)

  const worthReading =
    readString(data.worth_reading ?? data.worthReading) === 'read_original'
      ? 'read_original'
      : 'summary_only'

  const minutesRaw = data.reading_minutes ?? data.readingMinutes
  const minutes =
    typeof minutesRaw === 'number' ? minutesRaw : Number.parseFloat(String(minutesRaw ?? ''))
  const readingMinutes =
    Number.isFinite(minutes) && minutes > 0 ? Math.max(1, Math.floor(minutes)) : 1

  const suggestedQuestions = [
    ...new Set(
      readArray(data.suggested_questions ?? data.suggestedQuestions)
        .map(readString)
        .filter(Boolean),
    ),
  ]
  if (suggestedQuestions.length < 3) {
    for (const question of GENERIC_QUESTIONS) {
      if (!suggestedQuestions.includes(question)) suggestedQuestions.push(question)
    }
  }

  const conflicts: DigestConflict[] = []
  for (const group of readArray(data.conflicts)) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue
    const record = group as Record<string, unknown>
    const a = normalizeItem(record.a, sourceClaimIds)
    const b = normalizeItem(record.b, sourceClaimIds)
    if (!a || !b) continue
    conflicts.push({
      a,
      b,
      topic: readString(record.topic) || undefined,
    })
    if (conflicts.length >= 3) break
  }

  return {
    tldr,
    learnings,
    facts,
    opinions,
    limitations,
    worthReading,
    readingMinutes,
    suggestedQuestions,
    conflicts,
  }
}

function buildPrompt(title: string | null, claims: DigestClaimRow[]): string {
  const list = claims
    .map(
      (claim) =>
        `[${claim.id}] [${KIND_LABEL[claim.kind] ?? claim.kind}] ${claim.text}`,
    )
    .join('\n')

  return `下面是从一份资料里抽取的知识点。每条前面的方括号里是它的 claim id。

资料标题：${title ?? '（无标题）'}

知识点：
${list}

请输出一份结构化导读 JSON，字段如下：
{
  "tldr": "脉络一句话开头（这份材料在解决什么问题、给出的答案是什么），随后 2–4 句展开",
  "learnings": [{"text": "一句可带走的结论", "claim_ids": ["claim id"]}],
  "facts": [{"text": "可直接引用的事实、数字或条件", "claim_ids": ["claim id"]}],
  "opinions": [{"text": "作者的判断、评价或预测", "claim_ids": ["claim id"]}],
  "limitations": ["样本、前提、作者没覆盖的部分"],
  "worth_reading": "summary_only|read_original",
  "reading_minutes": 8,
  "suggested_questions": ["读者可能会问的问题"]
}

要求：
1. tldr 的第一句必须写成「在解决什么问题」——例如「当团队快速扩张时，怎么让新人独立上手——答案是先交接判断标准而不是操作步骤」；随后 2–4 句展开，不重复原文结构。
2. learnings 写 3–5 条判断和可复用结论，不要写成目录。
3. facts 只放可直接引用的事实、数字、条件；opinions 只放作者的观点。事实和观点必须分开，不得混放。
   注意：learnings / facts / opinions 的每一项必须是对象 {"text": "...", "claim_ids": ["..."]}，不能写成字符串。
4. 每条 learnings / facts / opinions 的 claim_ids 必须逐字复制上面方括号里的 claim id，至少 1 个；不得改写、编造或以序号代替。没有原文依据的条目不要写。
5. limitations 最多 4 条。facts 最多 5 条，opinions 最多 3 条。信息量不足时直接写「信息量有限，不建议精读」，不要硬凑条目，也不要假装内容完整。
   总输出控制在 2500 字以内，避免被截断。
6. worth_reading 只能是 summary_only 或 read_original；reading_minutes 是正整数。
7. suggested_questions 给 3 个具体问题，能引导读者回到原文。
8. 如果一条学习点是你综合多条原文得出的、原文没有直接这么说，把 inferred 设为 true。
9. 如果证据之间有相反说法，放进 conflicts，a/b 各带 claim_ids，不要替读者裁决；没有冲突就给空数组。
8. 直接陈述内容，不要写「本文」「这篇文章」「作者认为」「综上所述」这类元话语。
10. 只依据上面的知识点，不要补充资料里没有的信息。`
}

function ensureSentence(text: string): string {
  return /[。！？.!?]$/.test(text) ? text : `${text}。`
}

/** 模型完全不可用时的降级导读：直接取原文要点，保证不是空白。 */
function extractiveDigest(claims: DigestClaimRow[]): SourceDigest {
  const top = claims.slice(0, 6)
  const learnings: DigestItem[] = claims.slice(0, 5).map((claim) => ({
    text: ensureSentence(claim.text),
    claimIds: [claim.id],
  }))
  const facts: DigestItem[] = claims
    .filter((claim) => ['fact', 'quantity', 'event', 'definition'].includes(claim.kind))
    .slice(0, 5)
    .map((claim) => ({ text: ensureSentence(claim.text), claimIds: [claim.id] }))
  const opinions: DigestItem[] = claims
    .filter((claim) => claim.kind === 'opinion')
    .slice(0, 3)
    .map((claim) => ({ text: ensureSentence(claim.text), claimIds: [claim.id] }))
  const chars = claims.reduce((total, claim) => total + claim.text.length, 0)

  return {
    tldr:
      top.map((claim) => ensureSentence(claim.text)).join(' ') ||
      '这条资料暂时没有生成模型导读。',
    learnings,
    facts,
    opinions,
    limitations: ['模型未能生成导读，以下要点直接摘自原文。'],
    worthReading: 'read_original',
    readingMinutes: Math.max(1, Math.round(chars / 400)),
    suggestedQuestions: [...GENERIC_QUESTIONS],
  }
}

interface DigestSource {
  title: string | null
  digest: string | null
  digest_edited_at: number | null
  body_override: string | null
  transcript_clean: string | null
}

/** 网络请求期间用户可能移走资料、修改导读或调整正文，旧结果不能覆盖更新的内容。 */
export function digestSource(db: Db, sourceId: string) {
  return db.get<DigestSource>(
    `SELECT title, digest, digest_edited_at, body_override, transcript_clean
     FROM source WHERE id=? AND removed_at IS NULL`, sourceId)
}

export function persistDigest(
  db: Db,
  sourceId: string,
  digest: SourceDigest,
  model: string,
  version: string,
  before: DigestSource,
): boolean {
  return db.run(
    `UPDATE source
     SET digest = ?, digest_model = ?, digest_version = ?, processed_at = ?, digest_edited_at = NULL
     WHERE id=? AND removed_at IS NULL AND digest IS ? AND digest_edited_at IS ?
       AND body_override IS ? AND transcript_clean IS ? AND title IS ?`,
    JSON.stringify(digest),
    model,
    version,
    Date.now(),
    sourceId, before.digest, before.digest_edited_at, before.body_override, before.transcript_clean, before.title,
  ).changes > 0
}

/** 不走模型的快速导读：抽取式要点，合并/研究场景可以立刻可读。 */
export function quickDigest(db: Db, sourceId: string): SourceDigest | null {
  const rows = db.all<DigestClaimRow & { seq: number }>(
    `SELECT c.id, c.text, c.quote, c.kind, c.salience, p.seq
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     WHERE p.source_id = ? AND c.superseded_by IS NULL
     ORDER BY p.seq ASC, c.salience DESC`,
    sourceId,
  )
  const claims = stratifyClaims(rows, MAX_CLAIMS)
  if (claims.length < 2) return null
  const digest = extractiveDigest(claims)
  const source = digestSource(db, sourceId)
  if (!source || source.digest) return null
  return persistDigest(db, sourceId, digest, 'extractive-quick', 'digest-quick@v1', source) ? digest : null
}

/** 为单篇资料生成结构化导读；模型失败时降级为原文要点。 */
export async function generateDigest(
  db: Db,
  sourceId: string,
  options: DigestOptions,
): Promise<SourceDigest | null> {
  if (options.demoMode) return null

  const source = digestSource(db, sourceId)
  if (!source) return null

  const rows = db.all<DigestClaimRow & { seq: number }>(
    `SELECT c.id, c.text, c.quote, c.kind, c.salience, p.seq
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     WHERE p.source_id = ? AND c.superseded_by IS NULL
     ORDER BY p.seq ASC, c.salience DESC`,
    sourceId,
  )
  const claims = stratifyClaims(rows, MAX_CLAIMS)
  if (claims.length < 2) return null

  const runJson = options.generateJson ?? generateJson
  const callDigest = async (input: DigestClaimRow[]): Promise<unknown> => {
    return runJson({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: DIGEST_VERSION,
      schema: DigestRawSchema,
      system:
        '你是一位严谨的编辑，擅长把零散的知识点整理成可快速判断价值的结构化导读。你只使用给定的证据，不编造。',
      prompt: buildPrompt(source.title, input),
      temperature: 0,
      maxOutputTokens: 6000,
      fallbackOnEmpty: true,
      coerce: (raw) => coerceDigest(raw, input),
      onModelChange: options.onModelChange,
    })
  }

  const extract = () => {
    // 仅在没有旧版导读时降级。已有内容不能因模型临时失败而被覆盖。
    if (source.digest) return null
    const fallback = extractiveDigest(claims)
    return persistDigest(db, sourceId, fallback, 'extractive', 'digest-extractive@v1', source) ? fallback : null
  }

  let raw: unknown
  try {
    raw = await callDigest(claims)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('EMPTY_MODEL_OUTPUT')) return extract()
    // 输出截断时缩短输入重试一次。
    try {
      raw = await callDigest(claims.slice(0, 12))
    } catch {
      return extract()
    }
  }

  const digest = validateDigest(new Set(claims.map((claim) => claim.id)), raw)
  if (!digest) return extract()
  if (!persistDigest(db, sourceId, digest, options.modelRef, DIGEST_VERSION, source)) return null
  return digest
}
