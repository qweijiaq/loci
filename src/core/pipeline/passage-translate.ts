import { z } from 'zod'

import { generateJson } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import { needsChinese } from '../research/translate.js'

const PassageTranslationSchema = z.object({
  translations: z
    .array(
      z.object({
        id: z.string().default(''),
        text: z.string().default(''),
      }),
    )
    .default([]),
})

export interface PassageTranslationResult {
  translations: Array<{ passageId: string; text: string }>
  missing: number
}

export interface PassageTranslationOptions {
  db: Db
  runtime: AiRuntime
  modelRef: string
  passageIds: string[]
  generateJson?: typeof generateJson
}

/**
 * 翻译原文段落。只写 passage_translation，不碰 passage.text。
 * 已经是中文的段落会跳过，不浪费一次翻译。
 */
export async function translatePassages(
  options: PassageTranslationOptions,
): Promise<PassageTranslationResult> {
  const ids = Array.from(new Set(options.passageIds.filter(Boolean))).slice(0, 12)
  if (ids.length === 0) return { translations: [], missing: 0 }
  const placeholders = ids.map(() => '?').join(',')
  const rows = options.db.all<{
    id: string
    text: string
    translation: string | null
  }>(
    `SELECT p.id, p.text, pt.text AS translation
     FROM passage p
     LEFT JOIN passage_translation pt ON pt.passage_id = p.id
     WHERE p.id IN (${placeholders})`,
    ...ids,
  )

  const translations = rows
    .filter((row) => row.translation)
    .map((row) => ({ passageId: row.id, text: row.translation ?? '' }))
  const targets = rows.filter(
    (row) => !row.translation && needsChinese(row.text),
  )
  if (targets.length === 0) {
    return { translations, missing: 0 }
  }

  try {
    const runJson = options.generateJson ?? generateJson
    const result = await runJson({
      db: options.db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'passage-translate@v1',
      schema: PassageTranslationSchema,
      system:
        '你是一位严谨的中文译者。你逐段忠实翻译原文，不总结、不扩写、不评论。',
      prompt: `把下面的原文段落翻译成简体中文。

要求：
1. 忠实翻译，不省略、不总结、不补充原文没有的信息。
2. 保留专有名词；必要时在括号里补中文。
3. 保持原文段落结构，每段单独翻译。
4. 只返回 JSON：{"translations":[{"id":"段落 id","text":"中文译文"}]}

段落：
${targets
  .map((row) => `id=${row.id}\n${row.text.slice(0, 4000)}`)
  .join('\n\n')}`,
      temperature: 0.1,
      maxOutputTokens: 6000,
      timeoutMs: 90_000,
    })

    const byId = new Map(
      result.translations
        .map((item) => [item.id.trim(), item.text.trim()] as const)
        .filter(([id, text]) => Boolean(id) && Boolean(text)),
    )
    const now = Date.now()
    for (const target of targets) {
      const text = byId.get(target.id)
      if (!text) continue
      options.db.run(
        `INSERT INTO passage_translation (passage_id, text, model, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(passage_id) DO UPDATE SET
           text = excluded.text,
           model = excluded.model,
           created_at = excluded.created_at`,
        target.id,
        text,
        options.modelRef,
        now,
      )
      translations.push({ passageId: target.id, text })
    }
    return {
      translations,
      missing: targets.filter((target) => !byId.has(target.id)).length,
    }
  } catch {
    return { translations, missing: targets.length }
  }
}
