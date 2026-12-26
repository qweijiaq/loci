import { z } from 'zod'

import { generateJson, type LlmRequest } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import { applyCorrections, transcriptCorrections } from './transcript-correct.js'

export interface TranscriptCleanOptions {
  runtime: AiRuntime
  modelRef: string
  /** 测试注入 */
  generateJson?: (req: LlmRequest<unknown>) => Promise<unknown>
}

const ChunkSchema = z.object({ text: z.string().default('') })

/** 每次喂给模型的转写长度；碎片靠这个窗口缝合。 */
const CLEAN_CHUNK = 5000
/** 过短的转写不值得整理。 */
const MIN_CHARS = 120

function rawTranscript(db: Db, sourceId: string): string {
  return db
    .all<{ text: string }>('SELECT text FROM passage WHERE source_id = ? ORDER BY seq', sourceId)
    .map((row) => row.text.trim())
    .filter(Boolean)
    .join('\n')
}

function chunkTranscript(text: string, size: number): string[] {
  if (text.length <= size) return [text]
  const chunks: string[] = []
  let i = 0
  while (i < text.length) {
    let end = Math.min(i + size, text.length)
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end)
      if (nl > i) end = nl
    }
    chunks.push(text.slice(i, end).trim())
    i = end
  }
  return chunks.filter(Boolean)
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

/**
 * 音视频转写的整理稿：把 ASR 的碎片段缝合成连贯正文，顺手修正明显同音错字与
 * 专有名词（沿用已求证的术语修正）。原始转写永不修改，整理稿是派生阅读视图，
 * 供原文展示、导读与精读报告复用。字幕来源（本身已较干净）跳过。
 */
export async function cleanTranscript(
  db: Db,
  sourceId: string,
  options: TranscriptCleanOptions,
): Promise<string | null> {
  const meta = db.get<{ meta: string | null; transcript_clean: string | null; body_override: string | null }>(
    'SELECT meta, transcript_clean, body_override FROM source WHERE id=? AND removed_at IS NULL', sourceId)
  if (!meta) return null
  let sourceTag = ''
  try {
    sourceTag = String((JSON.parse(meta?.meta ?? '{}') as { source?: unknown }).source ?? '')
  } catch {
    sourceTag = ''
  }
  if (sourceTag === 'subtitle') return null

  const corrected = applyCorrections(rawTranscript(db, sourceId), transcriptCorrections(db, sourceId))
  const raw = corrected.text
  if (raw.length < MIN_CHARS) return null

  const call =
    options.generateJson ?? (generateJson as unknown as (req: LlmRequest<unknown>) => Promise<unknown>)
  const title =
    db.get<{ title: string | null }>('SELECT title FROM source WHERE id = ?', sourceId)?.title ?? ''

  const chunks = chunkTranscript(raw, CLEAN_CHUNK)
  let cleaned: string[] = []
  try {
    cleaned = await mapLimitOrdered(chunks, 3, async (chunk, index) => {
      const prevTail = index > 0 ? chunks[index - 1]!.slice(-120) : ''
      const result = (await call({
        db,
        runtime: options.runtime,
        modelRef: options.modelRef,
        promptVersion: 'transcript-clean@v1',
        schema: ChunkSchema,
        system:
          '你在整理一段语音转写的文字稿。只做机械性修复：把被切断的句子接顺、纠正明显的同音/近音错字' +
          '和写错的专有名词、按说话脉络合理分段。你必须逐句忠于原意，不增补、不删减、不概括、不评论、' +
          '不改变事实、数字与人名机构名的原意。拿不准的专有名词保留转写原样，不要臆造。' +
          '特别注意：说话人提到的产品版本号、模型型号（包括你不熟悉或看似未来的名字，如 GPT-6、Opus 5.5）' +
          '一律原样保留，绝不能替换成你以为更合理的当前版本。',
        prompt: `素材标题：${title || '（无）'}
${prevTail ? `上一段结尾（用于接顺，不要重复它）：……${prevTail}` : ''}

整理这段转写，输出连贯正文（保留口语信息，但去掉无意义的语气词碎屑）：
${chunk}`,
        temperature: 0,
        maxOutputTokens: 3000,
        timeoutMs: 120_000,
      })) as z.infer<typeof ChunkSchema>
      return result.text.trim()
    })
  } catch {
    // 整理失败时保留已有整理稿（若有），不阻断导读/报告
    return null
  }

  const transcriptClean = cleaned.filter(Boolean).join('\n\n').trim()
  if (transcriptClean.length < MIN_CHARS) return null
  // 兜底：整理模型可能把已求证的专名又写回错拼（如 Oyo Studio 被改写回 Ori Studio），
  // 对 supported 修正再确定性地压一遍，保证导读/报告读到的名字与原文一致。
  const finalText = applyCorrections(transcriptClean, transcriptCorrections(db, sourceId)).text
  if (finalText.length < MIN_CHARS) return null
  const result = db.run(`UPDATE source SET transcript_clean=?, transcript_clean_at=?
    WHERE id=? AND removed_at IS NULL AND transcript_clean IS ? AND body_override IS ?`,
    finalText, Date.now(), sourceId, meta.transcript_clean, meta.body_override)
  return result.changes ? finalText : null
}

/** 读取整理稿，供导读/报告优先使用；无整理稿时回退原文拼接。 */
export function cleanTranscriptFor(db: Db, sourceId: string, fallback: string): string {
  const row = db.get<{ transcript_clean: string | null; body_override: string | null }>(
    'SELECT transcript_clean, body_override FROM source WHERE id = ?',
    sourceId,
  )
  // 用户手改过的正文优先级最高：改完原文再重生成导读/精读，应当读到改后的版本。
  const override = row?.body_override?.trim()
  if (override && override.length > 0) return override
  const clean = row?.transcript_clean?.trim()
  return clean && clean.length > 0 ? clean : fallback
}

