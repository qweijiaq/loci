import { z } from 'zod'

import type { ResearchCandidate } from '../../shared/models.js'
import { generateJson } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'

const TranslationSchema = z.object({
  translations: z
    .array(
      z.object({
        id: z.string().default(''),
        titleZh: z.string().default(''),
        summaryZh: z.string().default(''),
      }),
    )
    .default([]),
})

function cjkCount(text: string): number {
  return (text.match(/[\u3400-\u9fff]/g) ?? []).length
}

function latinCount(text: string): number {
  return (text.match(/[A-Za-z]/g) ?? []).length
}

/** 标题/摘要明显是外文时才翻译，避免给中文内容硬加一层。 */
export function needsChinese(text: string): boolean {
  const value = text.trim()
  if (value.length < 4) return false
  const cjk = cjkCount(value)
  const latin = latinCount(value)
  if (latin < 4) return false
  return cjk < Math.max(2, latin * 0.35)
}

export interface TranslateOptions {
  db: Db
  runtime: AiRuntime
  modelRef: string
  candidates: ResearchCandidate[]
  useModel?: boolean
  maxItems?: number
}

/**
 * 给外文候选补中文标题/摘要。一次调用批量翻译，失败就保留原文。
 * 译文只作为展示字段，不进入证据层。
 */
export async function translateResearchCandidates(
  options: TranslateOptions,
): Promise<ResearchCandidate[]> {
  if (!options.useModel) return options.candidates
  const targets = options.candidates
    .filter(
      (candidate) =>
        needsChinese(candidate.title) || needsChinese(candidate.summary),
    )
    .slice(0, Math.max(1, Math.min(options.maxItems ?? 10, 12)))
  if (targets.length === 0) return options.candidates

  try {
    const result = await generateJson({
      db: options.db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'research-translate@v1',
      schema: TranslationSchema,
      system:
        '你是一位中文译者。你把外文标题和摘要翻成简洁、准确的中文，不做扩写或评论。',
      prompt: `把下面资料条目的标题和摘要翻成简体中文。

要求：
1. 标题要像中文标题，不要逐词硬翻；专有名词（模型名、公司名、人名、论文名）保留英文，必要时在括号里补中文。
2. 摘要在 120 字以内，说清楚这篇资料讲什么。
3. 如果某条原文已经是中文，titleZh / summaryZh 返回空字符串。
4. 只返回 JSON：{"translations":[{"id":"条目 id","titleZh":"中文标题","summaryZh":"中文摘要"}]}

条目：
${targets
  .map(
    (candidate) =>
      `id=${candidate.id}\n标题：${candidate.title}\n摘要：${candidate.summary.slice(0, 600)}`,
  )
  .join('\n\n')}`,
      temperature: 0.2,
      maxOutputTokens: 3000,
      timeoutMs: 60_000,
    })

    const byId = new Map(
      result.translations
        .map((item) => [
          item.id.trim(),
          {
            titleZh: item.titleZh.trim(),
            summaryZh: item.summaryZh.trim(),
          },
        ] as const)
        .filter(([id]) => Boolean(id)),
    )
    return options.candidates.map((candidate) => {
      const translation = byId.get(candidate.id)
      if (!translation) return candidate
      return {
        ...candidate,
        titleZh: translation.titleZh || undefined,
        summaryZh: translation.summaryZh || undefined,
      }
    })
  } catch {
    return options.candidates
  }
}
