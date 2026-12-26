import { z } from 'zod'

import { generateJson, generateMarkdown, streamMarkdown } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import type {
  ArticleAudit,
  ArticleTemplate,
  ArticleAuditIssue,
  ArticleOutline,
  RewriteMode,
  TransitionSuggestion,
  HeadingSuggestion,
  OutlinePoint,
  OutlineSection,
} from '../../shared/models.js'
import { loadEvidence } from '../query/ask.js'

interface ArticleClaim {
  id: string
  text: string
  quote: string
  kind: string
  salience: number
  sourceId: string
  sourceTitle: string | null
}

interface SourceDigestRow {
  id: string
  title: string | null
  digest: string | null
}

const MAX_OUTLINE_CLAIMS = 12
const MAX_DRAFT_CLAIMS = 20
const MAX_AUDIT_CLAIMS = 15

export interface WritingOptions {
  runtime: AiRuntime
  modelRef: string
  template?: ArticleTemplate
  generateJson?: typeof generateJson
  generateMarkdown?: typeof generateMarkdown
  onDelta?: (delta: string) => void
  onModelChange?: (from: string, to: string, error: unknown) => void
}

const OutlineSchema = z.object({
  title: z.string().default(''),
  thesis: z.string().default(''),
  sections: z
    .array(
      z.object({
        title: z.string().default(''),
        points: z
          .array(
            z.object({
              text: z.string().default(''),
              claim_ids: z.array(z.string()).default([]),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
})

const TransitionSchema = z.object({
  transitions: z
    .array(
      z.object({
        after_section: z.string().default(''),
        text: z.string().default(''),
      }),
    )
    .default([]),
})

const HeadingSchema = z.object({
  headings: z
    .array(
      z.object({
        section: z.string().default(''),
        title: z.string().default(''),
        reason: z.string().default(''),
      }),
    )
    .default([]),
})

const AuditSchema = z.object({
  summary: z.string().default(''),
  issues: z
    .array(
      z.object({
        kind: z.string().default('unsupported'),
        text: z.string().default(''),
        detail: z.string().default(''),
      }),
    )
    .default([]),
})

function loadClaims(db: Db, sourceIds: string[], limit: number): ArticleClaim[] {
  if (sourceIds.length === 0) return []
  const placeholders = sourceIds.map(() => '?').join(',')
  // 草稿可以重新打开。来源已移走时保留手稿，不能悄悄用过期或不完整的材料另写一篇。
  const active = db.get<{ n: number }>(
    `SELECT COUNT(*) n FROM source WHERE id IN (${placeholders}) AND removed_at IS NULL`,
    ...sourceIds,
  )
  if (active?.n !== new Set(sourceIds).size) throw new Error('部分资料已移走或不存在，请先恢复资料或重新选择')
  return db.all<ArticleClaim>(
    `SELECT c.id, c.text, c.quote, c.kind, c.salience,
            s.id AS sourceId, s.title AS sourceTitle
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     JOIN source s ON s.id = p.source_id AND s.removed_at IS NULL
     WHERE p.source_id IN (${placeholders})
       AND c.superseded_by IS NULL
     ORDER BY c.salience DESC, c.created_at ASC
     LIMIT ?`,
    ...sourceIds,
    limit,
  )
}

function loadDigests(db: Db, sourceIds: string[]): SourceDigestRow[] {
  if (sourceIds.length === 0) return []
  const placeholders = sourceIds.map(() => '?').join(',')
  return db.all<SourceDigestRow>(
    `SELECT id, title, digest FROM source WHERE id IN (${placeholders}) AND removed_at IS NULL`,
    ...sourceIds,
  )
}

function digestSummary(digest: string | null): string {
  if (!digest) return ''
  try {
    const parsed = JSON.parse(digest) as { tldr?: string; learnings?: Array<{ text?: string }> }
    const learnings = (parsed.learnings ?? [])
      .map((item) => item.text)
      .filter(Boolean)
      .slice(0, 4)
      .join('；')
    return [parsed.tldr ?? '', learnings].filter(Boolean).join(' ')
  } catch {
    return ''
  }
}

function claimList(claims: ArticleClaim[], includeQuote = false): string {
  return claims
    .map((claim) =>
      includeQuote
        ? `[${claim.id}] [${claim.kind}] ${claim.text}\n  来源：${claim.sourceTitle ?? claim.sourceId}\n  原文：${claim.quote}`
        : `[${claim.id}] [${claim.kind}] ${claim.text}（${claim.sourceTitle ?? claim.sourceId}）`,
    )
    .join('\n')
}

const REWRITE_INSTRUCTIONS: Record<RewriteMode, string> = {
  rewrite: '保持原意，重新组织表达，使逻辑更顺。',
  expand: '扩写到约原来的 1.5 倍，补充原文已有但这段没有展开的依据；不要编造新事实。',
  condense: '压缩到约原来的 60%，保留关键事实、条件和引用。',
  casual: '改成更口语、自然的表达，像在向同事解释；保留事实和引用。',
  merge: '把选中的几段合并成一段连贯的文字，保留所有事实、条件和引用，不要丢失信息。',
}

const TEMPLATE_LABELS: Record<ArticleTemplate, string> = {
  free: '自由结构',
  opinion: '观点文',
  tutorial: '教程',
  comparison: '对比评测',
  research: '研究报告',
  brief: '本周简报',
}

const TEMPLATE_INSTRUCTIONS: Record<ArticleTemplate, string> = {
  free: '按资料本身的逻辑组织，不预设固定结构。',
  opinion:
    '开头直接给出一个明确判断；正文 3–5 个论证，每个论证要有证据；结尾回应最强的反方观点。',
  tutorial:
    '按「适用场景 → 前置条件 → 步骤 → 常见错误 → 验收方法」组织；步骤必须可执行，不能写成概念介绍。',
  comparison:
    '按 2–4 个对比维度并列展开；每个维度下同时写两边，最后给出选择建议和适用边界，不要只夸一边。',
  research:
    '按「背景 → 资料与方法 → 主要发现 → 分歧与局限 → 待补问题」组织；区分事实、观点和推断。',
  brief:
    '按「本周新增 → 关键结论 → 分歧与变化 → 值得优先读 → 待补问题」组织；只总结最近窗口内的资料，不写泛泛趋势，明确哪些内容是新出现的。',
}

function fallbackOutline(
  claims: ArticleClaim[],
  digests: SourceDigestRow[],
  topic: string,
): ArticleOutline {
  const bySource = new Map<string, ArticleClaim[]>()
  for (const claim of claims) {
    const list = bySource.get(claim.sourceId) ?? []
    list.push(claim)
    bySource.set(claim.sourceId, list)
  }
  const sections: OutlineSection[] = []
  for (const list of bySource.values()) {
    const points = list.slice(0, 3).map((claim) => ({
      text: claim.text,
      claimIds: [claim.id],
    }))
    if (points.length === 0) continue
    sections.push({
      title: list[0]?.sourceTitle ?? '资料',
      points,
    })
    if (sections.length >= 5) break
  }
  return {
    title: topic.trim() || digests[0]?.title || '资料整理',
    thesis: digestSummary(digests[0]?.digest ?? null),
    sections,
  }
}

function normalizeEvidenceIds(claims: ArticleClaim[], ids: string[]): string[] {
  const valid = new Set(claims.map((claim) => claim.id))
  return Array.from(new Set(ids.filter((id) => valid.has(id))))
}

/** 根据选中的资料生成可编辑大纲；每个要点绑定 claim id。 */
export async function outlineArticle(
  db: Db,
  sourceIds: string[],
  topic: string,
  options: WritingOptions,
): Promise<ArticleOutline> {
  const claims = loadClaims(db, sourceIds, MAX_OUTLINE_CLAIMS)
  if (claims.length === 0) throw new Error('选中的资料还没有可用的知识点，先等处理完成')

  const digests = loadDigests(db, sourceIds)
  const digestLines = digests
    .map((row) => `《${row.title ?? row.id}》：${digestSummary(row.digest) || '（暂无导读）'}`)
    .join('\n')

  const template = options.template ?? 'free'
  const templateInstruction = TEMPLATE_INSTRUCTIONS[template]
  const runJson = options.generateJson ?? generateJson
  const promptFor = (subset: ArticleClaim[], compact = false) => `为下面的资料规划一篇文章。

文章类型：${TEMPLATE_LABELS[template]}
${templateInstruction}

主题/角度：${topic.trim() || '基于这些资料写一篇有明确论点的文章'}

资料导读：
${digestLines || '（暂无导读）'}

可用知识点（每条前面的方括号是 claim id）：
${claimList(subset)}

要求：
1. title：具体、有信息量的文章标题，不要写「关于……的总结」。
2. thesis：一句话说清这篇文章的核心论点。
3. sections：${compact ? '3–4' : '3–6'} 节，每节有明确的小标题；每节 ${compact ? '2–3' : '2–4'} 个要点。
4. 每个要点必须给出至少 1 个 claim_ids，只能使用上面方括号里的 id，不能改写。
5. 要点是「这一节要讲什么」，不是把正文写出来；不要重复同一件事。
6. 如果资料之间有明显冲突，单独安排一节呈现两种说法，不要替读者裁决。
7. 资料不足的地方不要硬编，可以在要点里写「需要补充……」，但不要伪造 claim。
${compact ? '8. 输出尽量短，避免 JSON 过长被截断。' : ''}

只返回 JSON：
{"title":"...","thesis":"...","sections":[{"title":"...","points":[{"text":"...","claim_ids":["..."]}]}]}`

  let result: z.infer<typeof OutlineSchema>
  try {
    result = await runJson({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'article-outline@v1',
      schema: OutlineSchema,
      system:
        '你是一位研究型编辑。你只根据给定资料规划文章，不编造资料里没有的内容。',
      prompt: promptFor(claims),
      temperature: 0,
      maxOutputTokens: 2000,
      timeoutMs: 75_000,
      onModelChange: options.onModelChange,
    })
  } catch {
    return { ...fallbackOutline(claims, digests, topic), fallback: true }
  }

  const sections: OutlineSection[] = []
  for (const section of result.sections) {
    const title = section.title.trim()
    if (!title) continue
    const points: OutlinePoint[] = []
    for (const point of section.points) {
      const text = point.text.trim()
      const claimIds = normalizeEvidenceIds(claims, point.claim_ids)
      if (!text || claimIds.length === 0) continue
      points.push({ text, claimIds })
    }
    if (points.length === 0) continue
    sections.push({ title, points })
    if (sections.length >= 8) break
  }

  if (sections.length === 0) throw new Error('模型没有生成可用大纲，请重试或换一种问法')

  return {
    title: result.title.trim() || topic.trim() || '未命名文章',
    thesis: result.thesis.trim(),
    sections,
  }
}

/** 按大纲写正文；Markdown 中的 [claim:id] 已校验。 */
export async function draftArticle(
  db: Db,
  sourceIds: string[],
  outline: ArticleOutline,
  options: WritingOptions,
): Promise<{ markdown: string; claims: ReturnType<typeof loadEvidence>; fallback?: boolean }> {
  const claims = loadClaims(db, sourceIds, MAX_DRAFT_CLAIMS)
  if (claims.length === 0) throw new Error('选中的资料还没有可用的知识点')

  const outlineText = outline.sections
    .map(
      (section, index) =>
        `${index + 1}. ${section.title}\n${section.points
          .map((point) => `   - ${point.text}（依据：${point.claimIds.join(', ')}）`)
          .join('\n')}`,
    )
    .join('\n')

  const runMarkdown =
    options.onDelta && !options.generateMarkdown
      ? (req: Parameters<typeof streamMarkdown>[0]) =>
          streamMarkdown({ ...req, onDelta: options.onDelta })
      : (options.generateMarkdown ?? generateMarkdown)
  let raw: string
  try {
    raw = await runMarkdown({
    db,
    runtime: options.runtime,
    modelRef: options.modelRef,
    system:
      '你是一位作者。你根据给定资料和已确认的大纲写一篇完整、可读、可核对的文章。不要编造资料之外的事实。',
    prompt: `请根据下面的资料和大纲写一篇完整文章。

标题：${outline.title}
核心论点：${outline.thesis}

大纲：
${outlineText}

可用知识点（[claim:id] 是依据）：
${claimList(claims)}

写作要求：
1. 用 Markdown 写：先写标题（# ），再写导语、各节正文和结尾。
2. 用连续段落写，不要罗列要点；只有步骤、清单类内容才用列表。
3. 每个事实性句子后面标 [claim:id]，只能使用上面给出的 id；不要编造 id。
4. 资料之间矛盾时在同一段里并列呈现两种说法，不要替读者裁决。
5. 资料不足时明确写「目前资料没有覆盖……」，不要补常识。
6. 不要写「根据提供的资料」「综上所述」「希望对你有帮助」这类元话术。
7. 篇幅跟着证据走，目标 1500–2500 字，但不要为了凑字数注水。`,
      maxOutputTokens: 4000,
      timeoutMs: 90_000,
      onModelChange: options.onModelChange,
    })
  } catch {
    return {
      fallback: true,
      markdown: fallbackDraft(outline, claims),
      claims: loadEvidence(db, claims.map((claim) => claim.id)),
    }
  }

  const allowed = new Set(claims.map((claim) => claim.id))
  const markdown = raw.replace(/\[claim:([A-Za-z0-9_-]+)\]/g, (whole, id: string) =>
    allowed.has(id) ? whole : '',
  )
  if (!markdown.trim()) throw new Error('模型没有返回可用正文，原稿已保留')
  return { markdown, claims: loadEvidence(db, claims.map((claim) => claim.id)) }
}

function fallbackDraft(outline: ArticleOutline, claims: ArticleClaim[]): string {
  const allowed = new Set(claims.map((claim) => claim.id))
  const refs = (ids: string[]) => {
    const valid = ids.filter((id) => allowed.has(id))
    return valid.length > 0 ? ` ${valid.map((id) => `[claim:${id}]`).join(' ')}` : ''
  }
  const lines = [
    `# ${outline.title}`,
    '',
    '> 模型未完成正文。以下按大纲列出要点，可直接编辑或稍后重新生成。',
    '',
  ]
  if (outline.thesis) {
    lines.push(outline.thesis, '')
  }
  for (const section of outline.sections) {
    lines.push(`## ${section.title}`, '')
    for (const point of section.points) {
      if (!point.text.trim()) continue
      lines.push(`- ${point.text.trim()}${refs(point.claimIds)}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

/** 只重写一节，保留文章其余部分。返回的 Markdown 不包含小节标题。 */
export async function rewriteSection(
  db: Db,
  sourceIds: string[],
  section: OutlineSection,
  current: string,
  options: WritingOptions,
  mode: RewriteMode = 'rewrite',
): Promise<{ markdown: string; claims: ReturnType<typeof loadEvidence> }> {
  const claims = loadClaims(db, sourceIds, MAX_DRAFT_CLAIMS)
  if (claims.length === 0) throw new Error('选中的资料还没有可用的知识点')

  const runMarkdown =
    options.onDelta && !options.generateMarkdown
      ? (req: Parameters<typeof streamMarkdown>[0]) =>
          streamMarkdown({ ...req, onDelta: options.onDelta })
      : (options.generateMarkdown ?? generateMarkdown)
  const points = section.points
    .map((point) => `- ${point.text}（依据：${point.claimIds.join(', ')}）`)
    .join('\n')

  let raw: string
  try {
    raw = await runMarkdown({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      system:
        '你是一位作者。你只重写给定的这一节，保持与整篇文章一致的语气；不编造资料之外的事实。',
      prompt: `只重写下面这一节，不要写标题，不要写其他小节。

小节标题：${section.title}
这一节要讲：
${points}

现有内容（可以参考，不必照抄）：
${current || '（空）'}

可用知识点：
${claimList(claims)}

改写方式：${REWRITE_INSTRUCTIONS[mode]}

要求：
1. 只输出这一节的正文，2–4 段，不要输出 "## 标题"。
2. 每个事实性句子后面标 [claim:id]，只能使用上面给出的 id。
3. 资料不足时明确写「目前资料没有覆盖……」，不要补常识。
4. 不要写「根据提供的资料」「综上所述」这类元话术。`,
      maxOutputTokens: 2500,
      timeoutMs: 90_000,
      onModelChange: options.onModelChange,
    })
  } catch {
    throw new Error('改写未完成，已保留原文。请检查模型连接或缩短内容后重试。')
  }

  const allowed = new Set(claims.map((claim) => claim.id))
  const markdown = raw
    .replace(/^##\s+.*$/gm, '')
    .replace(/\[claim:([A-Za-z0-9_-]+)\]/g, (whole, id: string) =>
      allowed.has(id) ? whole : '',
    )
    .trim()

  if (!markdown) throw new Error('改写结果为空，已保留原文。请重试。')
  return {
    markdown,
    claims: loadEvidence(db, claims.map((claim) => claim.id)),
  }
}

/** 给相邻小节生成过渡句；只做连接，不引入新事实。 */
export async function suggestTransitions(
  db: Db,
  sourceIds: string[],
  outline: ArticleOutline,
  markdown: string,
  options: WritingOptions,
): Promise<TransitionSuggestion[]> {
  const sectionTitles = outline.sections.map((section) => section.title)
  if (sectionTitles.length < 2) return []

  const runJson = options.generateJson ?? generateJson
  try {
    const result = await runJson({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'article-transitions@v1',
      schema: TransitionSchema,
      system: '你是一位编辑。你只写连接段落的过渡句，不引入新事实。',
      prompt: `下面是文章的小节顺序和正文。请为相邻小节写过渡句。

小节顺序：
${sectionTitles.map((title, index) => `${index + 1}. ${title}`).join('\n')}

正文：
${markdown}

要求：
1. 每个相邻小节之间给 1 条过渡句，1–2 句话，放在前一小节末尾。
2. 过渡句只负责承接和引出下一节，不要引入新的数据、结论或原文没有的内容。
3. after_section 必须使用上面的小节标题原文。
4. 最多返回 6 条；如果某处不需要过渡，不要硬写。
5. 只返回 JSON：{"transitions":[{"after_section":"小节标题","text":"过渡句"}]}`,
      temperature: 0,
      maxOutputTokens: 1500,
      timeoutMs: 60_000,
      onModelChange: options.onModelChange,
    })

    const valid = new Set(sectionTitles)
    return result.transitions
      .map((item) => ({
        afterSection: item.after_section.trim(),
        text: item.text.trim(),
      }))
      .filter((item) => valid.has(item.afterSection) && item.text.length > 0)
      .slice(0, 6)
  } catch {
    throw new Error('未能获取过渡句建议，请检查模型连接后重试')
  }
}

/** 给小节提供更具体的小标题；只基于现有正文，不新增事实。 */
export async function suggestHeadings(
  db: Db,
  sourceIds: string[],
  outline: ArticleOutline,
  markdown: string,
  options: WritingOptions,
): Promise<HeadingSuggestion[]> {
  const sectionTitles = outline.sections.map((section) => section.title)
  if (sectionTitles.length === 0) return []

  const runJson = options.generateJson ?? generateJson
  try {
    const result = await runJson({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'article-headings@v1',
      schema: HeadingSchema,
      system: '你是一位编辑。你只改写小标题，不增加原文没有的信息。',
      prompt: `下面是一篇文章的小节和正文。请为每个小节建议一个更具体、更有信息量的小标题。

现有小节：
${sectionTitles.map((title, index) => `${index + 1}. ${title}`).join('\n')}

正文：
${markdown}

要求：
1. 每个小节给 1 个建议标题，8–20 字，能概括该节的具体内容。
2. 不要用「概述」「分析」「总结」这类空泛词。
3. 不要引入正文里没有的数据、结论或事实。
4. section 必须使用上面的小节标题原文。
5. 只返回 JSON：{"headings":[{"section":"原小节标题","title":"建议标题","reason":"一句话理由"}]}`,
      temperature: 0,
      maxOutputTokens: 1200,
      timeoutMs: 60_000,
      onModelChange: options.onModelChange,
    })

    const valid = new Set(sectionTitles)
    const seen = new Set<string>()
    return result.headings
      .map((item) => ({
        section: item.section.trim(),
        title: item.title.trim(),
        reason: item.reason.trim(),
      }))
      .filter((item) => {
        if (!valid.has(item.section)) return false
        if (!item.title || item.title.length > 40) return false
        if (seen.has(item.section)) return false
        seen.add(item.section)
        return true
      })
      .slice(0, 10)
  } catch {
    throw new Error('未能获取小标题建议，请检查模型连接后重试')
  }
}

/** 审稿：找无依据、冲突、缺资料、重复。 */
export async function auditArticle(
  db: Db,
  sourceIds: string[],
  markdown: string,
  options: WritingOptions,
): Promise<ArticleAudit> {
  const claims = loadClaims(db, sourceIds, MAX_AUDIT_CLAIMS)
  const runJson = options.generateJson ?? generateJson

  try {
    const result = await runJson({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'article-audit@v1',
      schema: AuditSchema,
      system: '你是一位严格的审稿编辑。你只检查给定文章和证据，不重写文章。',
      prompt: `审阅下面这篇文章，找出四类问题：无原文依据、与资料冲突、资料缺失、重复。

文章：
${markdown}

可用证据：
${claimList(claims)}

要求：
1. 只列出真实存在的问题；没有问题就返回空数组。
2. 每条问题给出 kind（unsupported|conflict|missing|repetition）、原文片段 text、原因 detail。
3. 不要因为文章写得短就报「缺失」；只有明确缺少关键论证时才报。
4. summary 用 1–2 句说明整体是否可用。
5. 只返回 JSON：{"summary":"...","issues":[{"kind":"unsupported","text":"...","detail":"..."}]}`,
      temperature: 0,
      maxOutputTokens: 1500,
      timeoutMs: 60_000,
      onModelChange: options.onModelChange,
    })

    const issues: ArticleAuditIssue[] = result.issues
      .filter((issue) => ['unsupported', 'conflict', 'missing', 'repetition'].includes(issue.kind))
      .map((issue) => ({
        kind: issue.kind as ArticleAuditIssue['kind'],
        text: issue.text.trim(),
        detail: issue.detail.trim(),
      }))
      .filter((issue) => issue.text.length > 0)
      .slice(0, 12)

    return { summary: result.summary.trim() || '审稿完成。', issues }
  } catch {
    return { ...localAudit(markdown, claims), fallback: true }
  }
}

/** 模型审稿失败时的本地兜底：至少能指出没有引用的正文段落。 */
function localAudit(markdown: string, claims: ArticleClaim[]): ArticleAudit {
  const cited = new Set(
    [...markdown.matchAll(/\[claim:([A-Za-z0-9_-]+)\]/g)].map((match) => match[1]),
  )
  const paragraphs = markdown
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(
      (paragraph) =>
        paragraph.length >= 40 &&
        !paragraph.startsWith('#') &&
        !paragraph.startsWith('- ') &&
        !paragraph.startsWith('>'),
    )

  const issues: ArticleAuditIssue[] = paragraphs
    .filter((paragraph) => !paragraph.includes('[claim:'))
    .slice(0, 6)
    .map((paragraph) => ({
      kind: 'unsupported',
      text: paragraph.slice(0, 80),
      detail: '这一段没有标注原文依据，建议补上引用或删掉无法核实的判断。',
    }))

  if (issues.length === 0 && cited.size === 0) {
    issues.push({
      kind: 'unsupported',
      text: markdown.slice(0, 80),
      detail: '整篇文章没有 [claim:id] 引用，无法核对事实。',
    })
  }

  return {
    summary:
      issues.length === 0
        ? '模型审稿未完成。本地检查没有发现明显缺少依据的段落。'
        : `本地检查发现 ${issues.length} 处可能缺少依据的段落。模型审稿未完成，建议人工复核。`,
    issues,
  }
}
