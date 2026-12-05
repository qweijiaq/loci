import { z } from 'zod'

import { generateJson } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import { needsChinese } from '../research/translate.js'

const SourceTranslationSchema = z.object({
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

export interface SourceTranslationOptions {
  db: Db
  runtime: AiRuntime
  modelRef: string
  limit?: number
  generateJson?: typeof generateJson
}

interface PendingSource {
  id: string
  title: string | null
  summary: string | null
}

/**
 * 给外文资料补中文展示名。只更新 source.title_zh / summary_zh，
 * 原文、title 和 claim 都不动；已经是中文的资料只标记已处理。
 */
export async function translatePendingSources(
  options: SourceTranslationOptions,
): Promise<number> {
  const limit = Math.max(1, Math.min(options.limit ?? 4, 10))
  const rows = options.db.all<PendingSource>(
    `SELECT id, title, summary FROM source
     WHERE translated_at IS NULL AND status <> 'processing'
       AND COALESCE(translate_attempts, 0) < 3
     ORDER BY fetched_at DESC LIMIT ?`,
    limit,
  )
  if (rows.length === 0) return 0

  const targets = rows.filter(
    (row) => needsChinese(row.title ?? '') || needsChinese(row.summary ?? ''),
  )
  const skip = rows.filter((row) => !targets.includes(row))
  const now = Date.now()
  for (const row of skip) {
    options.db.run(
      `UPDATE source SET translated_at = ?, translate_attempts = 0,
       translate_error = NULL WHERE id = ?`,
      now,
      row.id,
    )
  }
  if (targets.length === 0) return 0

  try {
    const runJson = options.generateJson ?? generateJson
    const result = await runJson({
      db: options.db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'source-translate@v1',
      schema: SourceTranslationSchema,
      system:
        '你是一位中文译者。你把外文资料的标题和摘要翻成简洁、准确的中文，不做扩写。',
      prompt: `把下面资料的标题和摘要翻成简体中文。

要求：
1. 标题要像中文标题，不要逐词硬翻；专有名词保留英文，必要时括号补中文。
2. 摘要控制在 120 字以内，说清楚这篇资料讲什么。
3. 如果标题或摘要已经是中文，对应字段返回空字符串。
4. 只返回 JSON：{"translations":[{"id":"资料 id","titleZh":"中文标题","summaryZh":"中文摘要"}]}

资料：
${targets
  .map(
    (source) =>
      `id=${source.id}\n标题：${source.title ?? ''}\n摘要：${(source.summary ?? '').slice(0, 700)}`,
  )
  .join('\n\n')}`,
      temperature: 0.2,
      maxOutputTokens: 3000,
      timeoutMs: 60_000,
    })

    const byId = new Map(
      result.translations.map((item) => [
        item.id.trim(),
        {
          titleZh: item.titleZh.trim(),
          summaryZh: item.summaryZh.trim(),
        },
      ]),
    )
    let translated = 0
    for (const source of targets) {
      const translation = byId.get(source.id)
      if (translation?.titleZh || translation?.summaryZh) {
        options.db.run(
          `UPDATE source
           SET title_zh = ?, summary_zh = ?, translated_at = ?, translate_model = ?,
               translate_attempts = 0, translate_error = NULL
           WHERE id = ?`,
          translation?.titleZh || null,
          translation?.summaryZh || null,
          Date.now(),
          options.modelRef,
          source.id,
        )
        translated++
      } else {
        options.db.run(
          `UPDATE source SET translate_attempts = COALESCE(translate_attempts, 0) + 1,
             translate_error = ? WHERE id = ?`,
          '模型没有返回这条的译文',
          source.id,
        )
      }
    }
    return translated
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    for (const source of targets) {
      options.db.run(
        `UPDATE source SET translate_attempts = COALESCE(translate_attempts, 0) + 1,
           translate_error = ? WHERE id = ?`,
        message,
        source.id,
      )
    }
    return 0
  }
}
