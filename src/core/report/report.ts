import { z } from 'zod'

import { generateJson, type LlmRequest } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import { cleanTranscriptFor } from '../pipeline/transcript-clean.js'

export const REPORT_VERSION = 'report@v1'

/** 超过该长度的素材先分块“读薄”再成文 */
const CONDENSE_TRIGGER = 24000
const CONDENSE_CHUNK = 6000

import type { ReportDoc, ReportSection } from '../../shared/models.js'

export type { ReportDoc, ReportSection }

export interface ReportOptions {
  runtime: AiRuntime
  /** 成文用的强模型 */
  modelRef: string
  /** 读薄/提取/核对/修复用的快模型；默认回落到 modelRef */
  fastModel?: string
  /** 测试注入 */
  generateJson?: (req: LlmRequest<unknown>) => Promise<unknown>
  /** 跳过单薄章节的扩写轮（测试/低成本场景用） */
  skipExpand?: boolean
  onProgress?: (message: string) => void
}

const KeySchema = z.object({
  entities: z.array(z.string()).default([]),
  viewpoints: z.array(z.string()).default([]),
})
const CondenseSchema = z.object({ text: z.string() })
const WriteSchema = z.object({
  title: z.string(),
  dek: z.string(),
  sections: z
    .array(z.object({ title: z.string(), paragraphs: z.array(z.string()).default([]) }))
    .default([]),
  closing: z.array(z.string()).default([]),
  uncertain: z.array(z.string()).default([]),
})
const ViewCheckSchema = z.object({ missing: z.array(z.string()).default([]) })
const ExpandSchema = z.object({ paragraphs: z.array(z.string()).default([]) })

/** 单节少于 3 段或 550 字就值得扩写一轮。 */
const THIN_SECTION_CHARS = 550
const THIN_SECTION_PARAS = 3

const DE_AI =
  '禁用“首先/其次/综上所述/值得注意的是/赋能/底层逻辑/抓手”式表达；不写三连排比；长短句交替；用具体名词和动词。'

const WRITER_RULES = `你在为“没有读过原始材料”的人撰写中文精读报告：
- 一律输出简体中文；外文素材直接跨语言成文（不逐句翻译），关键术语写作“中文（Original）”。
- 每节 3–5 段，先背景后判断；节标题用常用词写清本节回答的问题，不用空泛标签。
- 保留全部数字、人名、机构名、产品名与限定条件；原文越具体，正文越具体。
- 转写里出现的人名、机构、产品、模型名（包括你不熟悉或看似未来的型号）一律按原样保留，不得改写成你以为的“现实版本”，也不得在正文或 uncertain 里断言它们“尚未发布/疑似口误/可能是某模型”。这类判断不属于你的职责。
- 作者的观点必须归属清楚（“作者认为”“讲述者指出”），不得改写成客观事实，也不得为稳妥删成空话。
- uncertain 只记录素材内部自相矛盾、数字前后不一致、或明确听不清导致无法确定的事实；没有就留空数组，不要为了凑数写“需进一步确认”。
- ${DE_AI}`

function reportTextOf(doc: Pick<ReportDoc, 'title' | 'dek' | 'sections' | 'closing'>): string {
  return [
    doc.title,
    doc.dek,
    ...doc.sections.flatMap((s) => [s.title, ...s.paragraphs]),
    ...doc.closing,
  ].join('\n')
}

async function mapLimitOrdered<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await fn(items[index]!, index)
    }
  })
  await Promise.all(workers)
  return results
}

function missingEntitiesOf(entities: string[], reportText: string): string[] {
  return entities.filter((e) => e.trim() && !reportText.includes(e))
}

function clampDocs(raw: z.infer<typeof WriteSchema>): ReportDoc | null {
  const sections = raw.sections
    .map((s) => ({ title: s.title.trim(), paragraphs: s.paragraphs.map((p) => p.trim()).filter(Boolean) }))
    .filter((s) => s.title && s.paragraphs.length > 0)
  const dek = raw.dek.trim()
  if (!dek || sections.length === 0) return null
  return {
    title: raw.title.trim() || '精读报告',
    dek,
    sections,
    closing: raw.closing.map((p) => p.trim()).filter(Boolean),
    uncertain: raw.uncertain.map((p) => p.trim()).filter(Boolean),
    coverage: { missingEntities: [], missingViewpoints: [] },
  }
}

/**
 * 主交付物生成：正文（长文先读薄）→ 覆盖清单 → 中文精读报告 → 观点级回查与一轮修复。
 * 失败时写 report_error 返回 null，调用方决定降级行为。
 */
export async function generateReport(db: Db, sourceId: string, options: ReportOptions): Promise<ReportDoc | null> {
  const call = (req:LlmRequest<unknown>) =>
    (options.generateJson ?? generateJson)({...req,sourceId})
  const passages = db.all<{ text: string }>(
    'SELECT text FROM passage WHERE source_id = ? ORDER BY seq',
    sourceId,
  )
  const fullText = cleanTranscriptFor(
    db,
    sourceId,
    passages.map((row) => row.text).join('\n\n'),
  )
  if (fullText.trim().length < 40) return null

  const fail = (message: string) => {
    db.run('UPDATE source SET report_error = ? WHERE id = ?', message, sourceId)
    return null
  }

  try {
    // 1) 长文读薄（并发 3 路 + 块尾衔接防复读）
    let material = fullText
    if (fullText.length > CONDENSE_TRIGGER) {
      options.onProgress?.('正在分块读薄…')
      const chunks: string[] = []
      for (let i = 0; i < fullText.length; i += CONDENSE_CHUNK) {
        chunks.push(fullText.slice(i, i + CONDENSE_CHUNK))
      }
      const condensed = await mapLimitOrdered(chunks, 3, async (chunk, index) => {
        const prevTail = index > 0 ? chunks[index - 1]!.slice(-160) : ''
        const result = (await call({
          db,
          runtime: options.runtime,
          promptVersion: 'condense@v1',
          schema: CondenseSchema,
          modelRef: options.fastModel ?? options.modelRef,
          system: '你把材料读薄：保留事实、数字、观点及其性质，输出连贯中文段落。',
          prompt: `压缩到原文的 45–60%，输出连贯段落，禁止列表和“本章/作者认为”式元话语；不要重复上一段已写过的内容。
${prevTail ? `上一块结尾（衔接用）：……${prevTail}` : ''}

<material>
${chunk}
</material>`,
          temperature: 0.2,
          maxOutputTokens: 2000,
          timeoutMs: 120_000,
        })) as z.infer<typeof CondenseSchema>
        return result.text.trim()
      })
      material = condensed.join('\n\n')
    }

    // 2) 覆盖清单：先抽实体与观点，注入写作
    options.onProgress?.('正在提取关键实体与观点…')
    const key = (await call({
      db,
      runtime: options.runtime,
      promptVersion: 'key@v1',
      modelRef: options.fastModel ?? options.modelRef,
      schema: KeySchema,
      system: '你从材料里提取必须覆盖的关键信息。',
      prompt: `从下面材料提取：entities（专有名词/数字结论/机构产品名，最多20个，每个≤15字）；viewpoints（作者的核心主张，最多5个，每个≤30字）。

<material>
${material.slice(0, 24000)}
</material>`,
      temperature: 0.2,
      maxOutputTokens: 1200,
      timeoutMs: 120_000,
    })) as z.infer<typeof KeySchema>

    // 3) 成文
    options.onProgress?.('正在撰写中文精读报告…')
    const written = (await call({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'write@v1',
      schema: WriteSchema,
      system: WRITER_RULES,
      prompt: `必须覆盖的实体：${key.entities.join('、') || '（无）'}
必须覆盖的观点：${key.viewpoints.join('、') || '（无）'}

<material>
${material.slice(0, 24000)}
</material>

输出 JSON：{"title":"…","dek":"导读2-4句：在解决什么问题、答案是什么","sections":[{"title":"…","paragraphs":["…","…"]}],"closing":["2-3段收束，给具体判断"],"uncertain":["待核实项"]}
节数按材料内容组织（通常 3–8 节），每节 3–5 段、每段不超过 500 字。`,
      temperature: 0.4,
      maxOutputTokens: 6000,
      timeoutMs: 180_000,
    })) as z.infer<typeof WriteSchema>

    let doc = clampDocs(written)
    if (!doc) return fail('报告结构不完整')

    // 3.5) 一轮扩写：单节太薄就并发（限 3 路）基于材料重写厚一些；失败保留原节
    const thinIndices = doc.sections
      .map((s, index) =>
        s.paragraphs.length < THIN_SECTION_PARAS ||
        s.paragraphs.join('').length < THIN_SECTION_CHARS
          ? index
          : -1,
      )
      .filter((index) => index >= 0)
    if (thinIndices.length > 0 && !options.skipExpand) {
      const baseDoc = doc
      options.onProgress?.(`正在扩写 ${thinIndices.length} 个单薄的章节…`)
      const expanded = [...baseDoc.sections]
      await mapLimitOrdered(thinIndices, 3, async (i) => {
        const section = baseDoc.sections[i]!
        try {
          const result = (await call({
            db,
            runtime: options.runtime,
            modelRef: options.modelRef,
            promptVersion: 'expand@v1',
            schema: ExpandSchema,
            system: WRITER_RULES,
            prompt: `把这份精读报告里的这一节扩写厚实，其他节的内容与文风保持一致：

本节标题：${section.title}
现有内容：
${section.paragraphs.join('\n\n') || '（空）'}

必须覆盖的实体：${key.entities.join('、') || '（无）'}
必须覆盖的观点：${key.viewpoints.join('、') || '（无）'}

<material>
${material.slice(0, 24000)}
</material>

要求：3–5 段、每段不超过 500 字；只使用材料里的事实、数字与论述展开（补背景解释、
因果链条、作者的论证过程与反方考虑），不得引入材料之外的新事实；保留并充实现有段落
的每个论断，不删已有信息，不复述其他章节已写透的内容，不写空话套话。
输出 JSON：{"paragraphs":["…","…"]}`,
            temperature: 0.4,
            maxOutputTokens: 3000,
            timeoutMs: 180_000,
          })) as z.infer<typeof ExpandSchema>
          const paragraphs = result.paragraphs.map((p) => p.trim()).filter(Boolean)
          // 采用条件：确实变厚且没丢原意规模（新段总字数 ≥ 原段 1.2 倍）
          if (
            paragraphs.length >= THIN_SECTION_PARAS &&
            paragraphs.join('').length >= Math.max(THIN_SECTION_CHARS, section.paragraphs.join('').length * 1.2)
          ) {
            expanded[i] = { title: section.title, paragraphs }
          }
        } catch {
          /* 扩写失败保留原节 */
        }
      })
      doc = { ...doc, sections: expanded }
    }

    // 4) 观点级覆盖回查
    options.onProgress?.('正在核对覆盖与归属…')
    let missEnt = missingEntitiesOf(key.entities, reportTextOf(doc))
    let missView: string[] = []
    if (key.viewpoints.length > 0) {
      const viewCheck = (await call({
        db,
        runtime: options.runtime,
        promptVersion: 'viewcheck@v1',
        modelRef: options.fastModel ?? options.modelRef,
        schema: ViewCheckSchema,
        system: '你核对报告是否覆盖了给定的观点。',
        prompt: `下面是一份报告和它应当覆盖的观点列表。逐观点判断报告正文是否实质覆盖（意思到位即可，不要求原话）。只返回未覆盖的观点原文，全部覆盖则返回空数组。

观点：
${key.viewpoints.map((v) => `- ${v}`).join('\n')}

报告：
${reportTextOf(doc).slice(0, 20000)}`,
        temperature: 0.2,
        maxOutputTokens: 800,
        timeoutMs: 120_000,
      })) as z.infer<typeof ViewCheckSchema>
      missView = viewCheck.missing.filter((m) => key.viewpoints.includes(m))
    }

    // 5) 一轮修复：只有确实减少缺失才采用
    doc = { ...doc, coverage: { missingEntities: missEnt, missingViewpoints: missView } }
    if (missEnt.length > 0 || missView.length > 0) {
      options.onProgress?.('正在补写缺失内容…')
      try {
        const repairedRaw = (await call({
          db,
          runtime: options.runtime,
          promptVersion: 'repair@v1',
          modelRef: options.fastModel ?? options.modelRef,
          schema: WriteSchema,
          system: `${WRITER_RULES}\n这是一次定向修复：只做最小改动补入缺失项，其余内容原样保留。`,
          prompt: `当前报告：
${JSON.stringify({ title: doc.title, dek: doc.dek, sections: doc.sections, closing: doc.closing, uncertain: doc.uncertain }).slice(0, 20000)}

必须补入但当前缺失的实体：${missEnt.join('、') || '（无）'}
必须补入但当前缺失的观点：${missView.join('、') || '（无）'}

输出修复后的完整报告 JSON（同样的字段结构）。`,
          temperature: 0.3,
          maxOutputTokens: 6000,
          timeoutMs: 180_000,
        })) as z.infer<typeof WriteSchema>
        const repaired = clampDocs(repairedRaw)
        if (repaired) {
          const newEnt = missingEntitiesOf(key.entities, reportTextOf(repaired))
          // 采用条件：实体缺失严格减少（观点缺失交给 uncertain 兜底，不阻断采用）
          if (newEnt.length < missEnt.length) {
            doc = { ...repaired, coverage: { missingEntities: newEnt, missingViewpoints: missView } }
          }
        }
      } catch {
        /* 修复失败保留原报告与缺失清单 */
      }
    }

    db.run(
      `UPDATE source
       SET report = ?, report_model = ?, report_version = ?, report_generated_at = ?, report_error = NULL,
           report_edited_at = NULL
       WHERE id = ?`,
      JSON.stringify(doc),
      options.modelRef,
      REPORT_VERSION,
      Date.now(),
      sourceId,
    )
    return doc
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}

export function readReport(db: Db, sourceId: string): ReportDoc | null {
  const row = db.get<{ report: string | null }>('SELECT report FROM source WHERE id = ?', sourceId)
  if (!row?.report) return null
  try {
    const parsed = JSON.parse(row.report) as unknown
    const parsedDoc = WriteSchema.extend({ coverage: z.object({ missingEntities: z.array(z.string()).default([]), missingViewpoints: z.array(z.string()).default([]) }).default({ missingEntities: [], missingViewpoints: [] }) }).safeParse(parsed)
    if (parsedDoc.success) {
      return { ...parsedDoc.data, sections: parsedDoc.data.sections.map((s) => ({ title: s.title, paragraphs: s.paragraphs })) }
    }
    return null
  } catch {
    return null
  }
}
