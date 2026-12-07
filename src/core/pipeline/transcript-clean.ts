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
  const meta = db.get<{ meta: string | null }>('SELECT meta FROM source WHERE id = ?', sourceId)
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
  const cleaned: string[] = []
  let tail = ''
  try {
    for (const chunk of chunks) {
      const result = (await call({
        db,
        runtime: options.runtime,
        modelRef: options.modelRef,
        promptVersion: 'transcript-clean@v1',
        schema: ChunkSchema,
        system:
          '你在整理一段语音转写的文字稿。只做机械性修复：把被切断的句子接顺、纠正明显的同音/近音错字' +
          '和写错的专有名词、按说话脉络合理分段。你必须逐句忠于原意，不增补、不删减、不概括、不评论、' +
          '不改变事实、数字与人名机构名的原意。拿不准的专有名词保留转写原样，不要臆造。',
        prompt: `素材标题：${title || '（无）'}
${tail ? `上一段结尾（用于接顺，不要重复它）：……${tail}` : ''}

整理这段转写，输出连贯正文（保留口语信息，但去掉无意义的语气词碎屑）：
${chunk}`,
        temperature: 0,
        maxOutputTokens: 3000,
        timeoutMs: 120_000,
      })) as z.infer<typeof ChunkSchema>
      const text = result.text.trim()
      if (!text) continue
      cleaned.push(text)
      tail = text.slice(-60)
    }
  } catch {
    // 整理失败时保留已有整理稿（若有），不阻断导读/报告
    return null
  }

  const transcriptClean = cleaned.join('\n\n').trim()
  if (transcriptClean.length < MIN_CHARS) return null
  db.run('UPDATE source SET transcript_clean = ?, transcript_clean_at = ? WHERE id = ?',
    transcriptClean, Date.now(), sourceId)
  return transcriptClean
}

/** 读取整理稿，供导读/报告优先使用；无整理稿时回退原文拼接。 */
export function cleanTranscriptFor(db: Db, sourceId: string, fallback: string): string {
  const row = db.get<{ transcript_clean: string | null }>(
    'SELECT transcript_clean FROM source WHERE id = ?',
    sourceId,
  )
  const clean = row?.transcript_clean?.trim()
  return clean && clean.length > 0 ? clean : fallback
}
