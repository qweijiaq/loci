import { z } from 'zod'

import type { ClaimKind, RelationType } from '../../shared/models.js'
import { generateJson } from '../ai/llm.js'
import type { Db } from '../db/db.js'
import type { AiRuntime } from '../ai/models.js'
import { coerceExtraction } from './normalize.js'
import { claimFingerprint } from '../util/hash.js'
import { estimateTokens } from '../util/tokenize.js'
import type { PassageDraft } from './segment.js'

export const RELATIONS = [
  'is_a',
  'part_of',
  'causes',
  'enables',
  'prerequisite_of',
  'instance_of',
  'similar_to',
  'contradicts',
  'measured_by',
  'authored_by',
] as const

export const CLAIM_KINDS = [
  'fact',
  'definition',
  'procedure',
  'causal',
  'opinion',
  'quantity',
  'event',
] as const

const ConceptSchema = z.object({
  name: z.string(),
  type: z.string().default('term'),
  role: z.enum(['subject', 'object', 'context']).default('context'),
})

const RelationSchema = z.object({
  src: z.string().default(''),
  // 模型偶尔会自造关系名。先把整条 claim 保住，未知关系在 validateClaims 里单独丢弃。
  rel: z.string().default(''),
  dst: z.string().default(''),
})

const ClaimSchema = z.object({
  quote: z.string(),
  text: z.string(),
  kind: z.enum(CLAIM_KINDS),
  confidence: z.number().min(0).max(1).default(0.7),
  salience: z.number().min(0).max(1).default(0.5),
  concepts: z.array(ConceptSchema).default([]),
  relations: z.array(RelationSchema).default([]),
})

export const ExtractSchema = z.object({
  claims: z.array(ClaimSchema).default([]),
})

export type ExtractedClaim = z.infer<typeof ClaimSchema>
export type ExtractedConcept = z.infer<typeof ConceptSchema>
export type ExtractedRelation = z.infer<typeof RelationSchema>

export const EXTRACT_VERSION = 'extract@v2'

const SYSTEM = `你是严谨的知识抽取器。你只做一件事：从给定文本片段中抽取原子知识断言。
你必须遵守：quote 只能是原文的逐字连续子串；抽不到就返回空数组，绝不凑数。`

function buildPrompt(passage: string, title: string, sectionPath: string[]): string {
  return `从下面的文本片段中抽取原子知识断言。

## 硬性规则

1. quote 必须是从原文【逐字复制】的连续子串，长度 8–200 字。
   不得改写、不得拼接、不得跨段拼接、不得补全标点。
   如果你不能逐字复制，就不要输出这条。

2. 一条断言只表达一个可独立验证的事实。
   含"因为…所以…"的句子拆成两条，用 causes 关系连接。

3. 断言必须自足：脱离上下文也能读懂。代词必须替换为具体名称。

## 什么值得抽取

把资料里**所有有信息量的内容**抽出来：事实、定义、机制、方法、数据、因果、观点、判断、经验教训、反例。

- 观点、判断、预测用 opinion，不要因为它是主观的就不抽
- 个人经历里如果包含可迁移的经验或结论，抽出那个结论，而不是叙事本身
- 例子如果包含具体数据或可复用的事实，抽出该事实；纯修辞性举例跳过
- 只跳过：纯过渡句、章节预告、情绪化修辞、没有信息量的寒暄

宁可覆盖不全被责怪，也不要主动漏掉有信息量的内容。

## kind 的用法

- fact：可以被独立核对的事实、已确立的机制、客观描述
- definition：定义、术语解释
- quantity：数据、金额、比例、指标
- event：发生过的事件
- causal：明确的因果
- procedure：步骤、方法
- opinion：作者的观点、预测、评价，或转述他人但未经证实的主张

不要因为原文用了肯定语气就标成 fact；作者的主观判断一律用 opinion。

## 完整性与显著度

- **覆盖所有有信息量的内容，不要遗漏任何事实、数据、条件、例子或结论。**
- 宁可完整，不要漏；但也不要编造原文没有的内容。
- 给每条 0–1 的 salience（只影响默认展示，不影响是否入库）：
  - 0.8 以上：读完值得记住的核心结论
  - 0.5：有用的细节
  - 0.3 以下：可有可无的背景，宁可不写

## 输出格式（字段名必须完全一致）

{"claims":[{"quote":"原文逐字子串","text":"规范化后的陈述","kind":"fact","confidence":0.9,"salience":0.8,"concepts":[{"name":"概念名","type":"term","role":"subject"}],"relations":[{"src":"概念A","rel":"causes","dst":"概念B"}]}]}

- 字段名不得改写：不要用 claim / statement / type / entity / evidence 等别名
- quote 和 text 必填且必须是字符串
- kind 只能是 fact / definition / procedure / causal / opinion / quantity / event 之一
- concepts / relations 没有内容时返回 []
- 不要输出代码块标记，不要输出解释

## 上下文

文档标题：${title}
章节路径：${sectionPath.length > 0 ? sectionPath.join(' / ') : '（无）'}

## 文本片段

${passage}`
}

export interface ExtractOptions {
  db: Db
  runtime: AiRuntime
  modelRef: string
  onModelChange?: (from: string, to: string, error: unknown) => void
  mock: boolean
  mockTerms?: string[]
  title: string
  passage: PassageDraft
}

export interface ExtractResult {
  claims: ExtractedClaim[]
  dropped: Record<string, number>
}

export async function extractPassage(options: ExtractOptions): Promise<ExtractResult> {
  const raw = options.mock
    ? mockClaims(options.passage.text, options.mockTerms ?? [])
    : (
        await generateJson({
          db: options.db,
          runtime: options.runtime,
          modelRef: options.modelRef,
          promptVersion: EXTRACT_VERSION,
          schema: ExtractSchema,
          coerce: coerceExtraction,
          onModelChange: options.onModelChange,
          system: SYSTEM,
          prompt: buildPrompt(options.passage.text, options.title, options.passage.sectionPath),
          temperature: 0,
          maxOutputTokens: 8000,
        })
      ).claims

  return validateClaims(options.passage.text, raw)
}

/**
 * 代码层校验：不通过就整条丢弃。
 * 这是最便宜、最强的一道反幻觉闸门。
 */
/**
 * 全角/半角标点归一表：模型常把「，」写成「,」，逐字 indexOf 会误杀真实引用。
 */
const PUNCT_MAP: Record<string, string> = {
  '，': ',', '。': '.', '．': '.', '、': ',', '；': ';', '：': ':',
  '！': '!', '？': '?', '（': '(', '）': ')', '【': '[', '】': ']',
  '“': '"', '”': '"', '‘': "'", '’': "'", '《': '<', '》': '>',
  '—': '-', '–': '-', '…': '...', '　': ' ',
}

function normalizeChar(ch: string): string | null {
  if (/\s/.test(ch)) return null
  const lower = ch.toLowerCase()
  return PUNCT_MAP[ch] ?? lower
}

function normalizeWithIndex(text: string): { norm: string; starts: number[] } {
  let norm = ''
  const starts: number[] = []
  for (let i = 0; i < text.length; i++) {
    const n = normalizeChar(text[i]!)
    if (n === null) continue
    norm += n
    starts.push(i)
  }
  return { norm, starts }
}

/** 在原文中定位 quote：先精确，再按“忽略空白 + 标点归一”匹配并映射回原始偏移。 */
export function locateQuote(passageText: string, quote: string): { start: number; end: number } | null {
  const exact = passageText.indexOf(quote)
  if (exact >= 0) return { start: exact, end: exact + quote.length }
  const hay = normalizeWithIndex(passageText)
  const needle = normalizeWithIndex(quote).norm
  if (!needle) return null
  const at = hay.norm.indexOf(needle)
  if (at < 0) return null
  const start = hay.starts[at] ?? -1
  const endChar = hay.starts[at + needle.length - 1]
  const end = endChar === undefined ? start + quote.length : endChar + 1
  if (start < 0) return null
  return { start, end }
}

export function validateClaims(passageText: string, claims: ExtractedClaim[]): ExtractResult {
  const dropped: Record<string, number> = {}
  const kept: ExtractedClaim[] = []
  const seen = new Set<string>()

  const drop = (reason: string) => {
    dropped[reason] = (dropped[reason] ?? 0) + 1
  }

  for (const claim of claims) {
    let quote = claim.quote?.trim() ?? ''
    const text = claim.text?.trim() ?? ''

    // 模型偶尔只给 text 不给 quote：如果 text 是原文子串，可以直接当引用
    if (!quote && text && passageText.includes(text)) quote = text

    if (!quote) {
      drop('quote_empty')
      continue
    }
    if (quote.length < 8 || quote.length > 240) {
      drop('quote_length')
      continue
    }
    const located = locateQuote(passageText, quote)
    if (!located) {
      drop('quote_not_found')
      continue
    }
    if (text.length < 10) {
      drop('claim_too_short')
      continue
    }
    if (!CLAIM_KINDS.includes(claim.kind)) {
      drop('bad_kind')
      continue
    }
    const fingerprint = claimFingerprint(text)
    if (seen.has(fingerprint)) {
      drop('duplicate')
      continue
    }
    seen.add(fingerprint)

    const salience = clamp(claim.salience ?? 0.5)

    // 只丢弃没有原文依据的概念，claim 本身保留（模型常输出规范化名或译名）
    const concepts = (claim.concepts ?? []).filter((concept) =>
      locateQuote(passageText, concept.name) !== null,
    )

    const names = new Set(concepts.map((concept) => concept.name))
    const relations = (claim.relations ?? []).filter((relation) => {
      if (!names.has(relation.src) || !names.has(relation.dst)) return false
      if (!(RELATIONS as readonly string[]).includes(relation.rel)) return false
      return relation.src !== relation.dst
    })

    kept.push({
      quote,
      text,
      kind: claim.kind as ClaimKind,
      confidence: clamp(claim.confidence ?? 0.7),
      salience,
      concepts,
      relations: relations.map((r) => ({ ...r, rel: r.rel as RelationType })),
    })
  }

  // quote 偏移由校验结果回填（这里用非枚举属性传递，避免改 schema）
  for (const claim of kept) {
    const loc = locateQuote(passageText, claim.quote)
    if (loc) (claim as ExtractedClaim & { quoteStart?: number }).quoteStart = loc.start
  }

  return { claims: kept, dropped }
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, value))
}

// ---------------------------------------------------------------------------
// 演示模式：不调用模型，用本地规则产出可用图谱
// ---------------------------------------------------------------------------

const CJK_STOP = new Set(['这个', '那个', '我们', '你们', '他们', '可以', '进行', '一个', '以及', '因此', '但是', '如果', '因为', '所以', '已经', '非常', '同时', '通过'])

const CJK_BAD_START = /^[的了是在和与或为对从把被将而且并因所但如由虽则这那其何谁怎]/
const CJK_BAD_END = /[的了是在和与或为对从把被将而且并中上下内外时后前里间]$/

export function buildMockTerms(text: string): string[] {
  const counts = new Map<string, number>()

  for (const match of text.matchAll(/[\u3400-\u4dbf\u4e00-\u9fff]{2,}/g)) {
    const run = match[0]
    for (let len = 5; len >= 2; len--) {
      for (let i = 0; i + len <= run.length; i++) {
        const term = run.slice(i, i + len)
        if (CJK_STOP.has(term)) continue
        if (CJK_BAD_START.test(term)) continue
        if (CJK_BAD_END.test(term)) continue
        counts.set(term, (counts.get(term) ?? 0) + 1)
      }
    }
  }

  for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9_-]{2,}/g)) {
    const term = match[0]
    counts.set(term, (counts.get(term) ?? 0) + 1)
  }

  const scoreOf = (term: string, count: number) => count * Math.log2(term.length + 1)

  const scored = [...counts.entries()]
    .filter(([term, count]) => count >= 2 && term.length >= 3)
    .map(([term, count]) => ({ term, score: scoreOf(term, count) }))
    .sort((a, b) => b.score - a.score)

  // 短文本里很多词只出现一次，放宽到 count >= 1，否则演示模式几乎没有概念
  const fallback =
    scored.length > 0
      ? scored
      : [...counts.entries()]
          .filter(([term]) => term.length >= 3)
          .map(([term, count]) => ({ term, score: scoreOf(term, count) }))
          .sort((a, b) => b.score - a.score)

  // 去掉"被更长且同样高频的词包含"的截断词（注意力机 / 注意力机制）
  const top = fallback.slice(0, 300)
  const topCounts = new Map(top.map((item) => [item.term, counts.get(item.term) ?? 0]))
  const candidates = top.filter(({ term }) => {
    const own = counts.get(term) ?? 0
    for (const [other, otherCount] of topCounts) {
      if (other === term) continue
      if (other.includes(term) && otherCount >= own) return false
    }
    return true
  })

  const picked: string[] = []
  for (const { term } of candidates) {
    if (picked.some((longer) => longer.includes(term))) continue
    picked.push(term)
    if (picked.length >= 24) break
  }
  return picked
}

export function mockClaims(passageText: string, terms: string[]): ExtractedClaim[] {
  const sentences = passageText
    .split(/(?<=[。！？!?；;])|\n+|(?<=[.!?])\s+/)
    .flatMap((chunk) => (chunk.length > 260 ? chunk.split(/(?<=[，,])/) : [chunk]))
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && s.length <= 300)

  const claims: ExtractedClaim[] = []
  for (const sentence of sentences) {
    const found = terms.filter((term) => sentence.includes(term)).slice(0, 4)
    const kind: ClaimKind = /因为|所以|导致|因此|由于/.test(sentence)
      ? 'causal'
      : /首先|然后|步骤|最后|其次/.test(sentence)
        ? 'procedure'
        : /认为|我觉得|或许|可能/.test(sentence)
          ? 'opinion'
          : 'fact'

    claims.push({
      quote: sentence,
      text: sentence,
      kind,
      confidence: 0.55,
      salience: 0.6,
      concepts: found.map((name, index) => ({
        name,
        type: /^[A-Za-z]/.test(name) ? 'term' : 'term',
        role: index === 0 ? 'subject' : index === 1 ? 'object' : 'context',
      })),
      relations: [],
    })
  }
  return claims
}

export function estimateClaimTokens(text: string): number {
  return estimateTokens(text)
}
