import { z } from 'zod'

import { generateJson, type LlmRequest } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'

export interface TermCorrection {
  from: string
  to: string
  evidence: string
  status: 'supported' | 'candidate'
}

const Schema = z.object({
  corrections: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        evidence: z.string().default(''),
        status: z.enum(['supported', 'candidate']).default('candidate'),
      }),
    )
    .default([]),
})

export interface TranscriptCorrectOptions {
  runtime: AiRuntime
  modelRef: string
  /** 测试注入 */
  generateJson?: (req: LlmRequest<unknown>) => Promise<unknown>
}

function readMeta(db: Db, sourceId: string): Record<string, unknown> {
  const row = db.get<{ meta: string | null }>('SELECT meta FROM source WHERE id = ?', sourceId)
  try {
    const parsed = JSON.parse(row?.meta ?? '{}') as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function transcriptCorrections(db: Db, sourceId: string): TermCorrection[] {
  const stored = readMeta(db, sourceId).termCorrections
  if (!Array.isArray(stored)) return []
  return stored.filter(
    (item): item is TermCorrection =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as TermCorrection).from === 'string' &&
      typeof (item as TermCorrection).to === 'string',
  )
}

/** 只应用有依据（supported）的修正；reverse 供引语从修正文本映射回原文。 */
export function applyCorrections(
  text: string,
  corrections: TermCorrection[],
): { text: string; reverse: Map<string, string> } {
  const reverse = new Map<string, string>()
  let out = text
  // 长的 from 先替换，避免 "Oyo" 先命中把 "Oyo Studio" 拆开；已生成的正确写法记进 produced，
  // 防止后续修正把它改回错拼（例如 Oyo Studio 已确认后，又遇到 Oyo→Ori 的回环）。
  const usable = corrections
    .filter((item) => item.status === 'supported' && item.from && item.to)
    .sort((a, b) => b.from.length - a.from.length)
  const produced = new Set<string>()
  for (const item of usable) {
    if (produced.has(item.from)) continue
    if (!out.includes(item.from)) continue
    out = out.split(item.from).join(item.to)
    produced.add(item.to)
    reverse.set(item.to, item.from)
  }
  return { text: out, reverse }
}

function fullTranscript(db: Db, sourceId: string): string {
  return db
    .all<{ text: string }>(
      'SELECT text FROM passage WHERE source_id = ? ORDER BY seq',
      sourceId,
    )
    .map((row) => row.text)
    .join('\n\n')
}

/**
 * ASR 同音/替换错字的术语求证：结合视频标题元数据核对，证据不足只标 candidate。
 * 原始转写永不修改，修正只存进 meta 供导读输入使用。
 */
export async function correctTranscriptTerms(
  db: Db,
  sourceId: string,
  options: TranscriptCorrectOptions,
): Promise<number> {
  const meta = readMeta(db, sourceId)
  if (meta.source === 'subtitle') return 0
  const transcript = fullTranscript(db, sourceId)
  if (transcript.length < 40) return 0

  // 已有 supported 修正视为已人工/高可信确认：重新求证时保留它们，
  // 避免较弱模型把正确专名“纠正”回错拼（例如把 Oyo Studio 改回 Ori Studio）。
  const existing = transcriptCorrections(db, sourceId)
  const lockedFrom = new Set(existing.filter((item) => item.status === 'supported').map((item) => item.from))

  const call = options.generateJson ?? (generateJson as unknown as (req: LlmRequest<unknown>) => Promise<unknown>)
  const title = db.get<{ title: string | null }>('SELECT title FROM source WHERE id = ?', sourceId)?.title ?? ''
  let result: z.infer<typeof Schema>
  try {
    result = (await call({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: 'terms@v1',
      schema: Schema,
      system: '你在校对语音转写文本里的术语，只处理影响理解的专有名词，不改写句子。',
      prompt: `视频标题：${title || '（无）'}

下面是语音转写的正文（可能有同音字、替换词错误）：
${transcript.slice(0, 12000)}

找出转写里可疑的人名、机构名、产品名、技术术语，最多 8 条：
- from：转写里的写法；to：正确的写法
- evidence：修正依据（标题/常见专名/上下文一致用法）
- status：有明确依据用 "supported"，仅凭发音猜测用 "candidate"
没有可疑项就返回空数组。不要臆造术语，不处理普通词语。`,
      temperature: 0,
      maxOutputTokens: 1200,
      timeoutMs: 90_000,
    })) as z.infer<typeof Schema>
  } catch {
    return 0
  }
  if (result.corrections.length === 0) return 0
  // 已有 supported 的 to 是“正确写法”，绝不能再被改回任何错拼：
  // 丢弃与锁定链冲突或回环的推断（如 Ori→Oyo 已确认后，又冒出 Oyo→Ori）。
  const lockedSafe = existing.filter((item) => item.status === 'supported')
  const lockedTargets = new Set(lockedSafe.map((item) => item.to))
  const fresh = result.corrections.filter((item) => {
    if (lockedFrom.has(item.from)) return false // 同一处已被锁定
    if (lockedTargets.has(item.from)) return false // 试图把正确名改回去
    return true
  })
  const merged = [...lockedSafe, ...fresh]
  const update = db.run(
    `UPDATE source SET meta = json_set(COALESCE(meta, '{}'), '$.termCorrections', json(?)) WHERE id=? AND removed_at IS NULL`,
    JSON.stringify(merged),
    sourceId,
  )
  return update.changes ? merged.length : 0
}
