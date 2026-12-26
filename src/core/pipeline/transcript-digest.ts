import { z } from 'zod'

import { generateJson, type LlmRequest } from '../ai/llm.js'
import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import type { ClaimEvidence, DigestItem, SourceDigest, SourceKind } from '../../shared/models.js'
import { locateQuote } from './extract.js'
import { digestSource, persistDigest } from './digest.js'
import { applyCorrections, transcriptCorrections } from './transcript-correct.js'
import { claimFingerprint } from '../util/hash.js'
import { ulid } from '../util/id.js'
import { searchText } from '../util/tokenize.js'

/** 视频/音频走“整篇转写一次理解”的导读通道，不再逐片段碎抽。 */
export function usesTranscriptPipeline(kind: SourceKind): boolean {
  return kind === 'video' || kind === 'audio'
}

export const TRANSCRIPT_DIGEST_VERSION = 'digest-transcript@v1'

const PointSchema = z.object({ text: z.string(), quote: z.string() })
const Schema = z.object({
  tldr: z.string(),
  learnings: z.array(PointSchema).default([]),
  facts: z.array(PointSchema).default([]),
  opinions: z.array(PointSchema).default([]),
  limitations: z.array(z.string()).default([]),
  worthReading: z.enum(['summary_only', 'read_original']).default('summary_only'),
  readingMinutes: z.number().int().positive().default(5),
  suggestedQuestions: z.array(z.string()).default([]),
})

interface PassageRow {
  id: string
  text: string
  seq: number
  start_ms: number | null
}

export interface TranscriptDigestOptions {
  runtime: AiRuntime
  modelRef: string
  generateJson?: (req: LlmRequest<unknown>) => Promise<unknown>
}

/** 把修正版引语里的 to→from 还原，保证入库引语逐字命中原始转写。 */
function reverseQuote(quote: string, reverse: Map<string, string>): string {
  let out = quote
  for (const [to, from] of reverse) {
    if (out.includes(to)) out = out.split(to).join(from)
  }
  return out
}

/**
 * 音视频导读：整篇转写（含术语求证副本）一次给强模型，
 * 产出要点必须逐字锚回原始转写，锚不上的丢弃——溯源诚实优先于条数。
 */
export async function buildTranscriptDigest(
  db: Db,
  sourceId: string,
  options: TranscriptDigestOptions,
): Promise<SourceDigest | null> {
  const passages = db.all<PassageRow>(
    'SELECT id, text, seq, start_ms FROM passage WHERE source_id = ? ORDER BY seq',
    sourceId,
  )
  if (passages.length === 0) return null
  const original = passages.map((row) => row.text).join('\n\n')
  const { text: corrected, reverse } = applyCorrections(original, transcriptCorrections(db, sourceId))
  // 有整理稿时优先用它：连贯、已修专名，引语锚得上 → 导读不再因碎片而丢条；
  // 用户手改过的正文（body_override）优先级最高。
  const cleanRow = digestSource(db, sourceId)
  if (!cleanRow) return null
  const override = cleanRow?.body_override?.trim() ?? ''
  const clean = override.length >= 40 ? override : (cleanRow?.transcript_clean?.trim() ?? '')
  const useClean = clean.length >= 120
  const material = useClean ? clean : corrected

  // 整理稿引语映射回最贴合的原始片段做宿主（外键需指向真实 passage）
  const hostForQuote = (quote: string): { host: PassageRow; loc: { start: number; end: number } } | null => {
    if (useClean) {
      for (const p of passages) {
        const loc = locateQuote(p.text, quote)
        if (loc) return { host: p, loc }
      }
      // 跨碎片：从长到短找能整体落进某段的最大前缀
      for (let n = Math.min(quote.length, 40); n >= 8; n--) {
        const head = quote.slice(0, n)
        const host = passages.find((p) => locateQuote(p.text, head))
        if (host) return { host, loc: locateQuote(host.text, head)! }
      }
      // 整理稿会删语气词，前缀可能整体失效：用 6 字滑窗找命中最多的宿主段，
      // 引语取该段内真实覆盖区间（保证逐字锚点不失真）
      const hits = new Map<string, number>()
      for (let i = 0; i + 8 <= quote.length; i += 3) {
        const w = quote.slice(i, i + 8)
        for (const p of passages) if (p.text.includes(w)) hits.set(p.id, (hits.get(p.id) ?? 0) + 1)
      }
      const top = [...hits.entries()].sort((a, b) => b[1] - a[1])[0]
      if (top && top[1] >= 2) {
        const host = passages.find((p) => p.id === top[0])
        if (host) {
          let start = -1
          let end = -1
          for (let i = 0; i + 8 <= quote.length; i += 3) {
            const idx = host.text.indexOf(quote.slice(i, i + 8))
            if (idx < 0) continue
            if (start < 0 || idx < start) start = idx
            if (idx + 8 > end) end = idx + 8
          }
          if (start >= 0 && end > start) return { host, loc: { start, end: Math.min(end, host.text.length) } }
        }
      }
      return null
    }
    return null
  }

  // 原始转写里每段的起始偏移，用于把跨碎片的引语挂到覆盖其起点的段上
  const offsets: Array<{ id: string; start: number; end: number }> = []
  {
    let cursor = 0
    for (const p of passages) {
      offsets.push({ id: p.id, start: cursor, end: cursor + p.text.length })
      cursor += p.text.length + 2 // '\n\n'
    }
  }
  const hostSpan = (start: number): (typeof offsets)[number] | undefined =>
    offsets.find((o) => start >= o.start && start < o.end) ?? offsets.find((o) => o.start >= start)

  const title = cleanRow.title ?? ''
  const call = options.generateJson ?? (generateJson as unknown as (req: LlmRequest<unknown>) => Promise<unknown>)
  let raw: z.infer<typeof Schema>
  try {
    raw = (await call({
      db,
      runtime: options.runtime,
      modelRef: options.modelRef,
      promptVersion: TRANSCRIPT_DIGEST_VERSION,
      schema: Schema,
      system:
        '你是严谨的编辑，把一段音视频转写整理成结构化导读。你只使用给定材料，不编造；' +
        '先完整理解再输出，不逐段摘要。',
      prompt: `素材标题：${title || '（无）'}
完整转写（含时间顺序）：
${material.slice(0, 24000)}

输出 JSON：
{
  "tldr": "脉络一句话开头：这段视频/音频在解决什么问题、给出的答案是什么，随后 2–4 句展开",
  "learnings": [{"text": "一句可带走的结论", "quote": "支撑它的转写原文逐字片段（20–120字）"}],
  "facts": [{"text": "可直接引用的事实/数字/条件", "quote": "转写原文逐字片段"}],
  "opinions": [{"text": "讲述者的判断或预测", "quote": "转写原文逐字片段"}],
  "limitations": ["样本、前提、没讲到的部分，最多4条"],
  "worthReading": "summary_only|read_original",
  "readingMinutes": 8,
  "suggestedQuestions": ["3个具体问题"]
}

规则：
1. learnings 3–5 条、facts 最多 5 条、opinions 最多 3 条；每条的 quote 必须逐字摘自上面的转写，找不到依据的观点不要写。
2. 商业推广（赞助披露、优惠引导、购买话术及其专属铺垫）不进入任何条目；混合段只保留独立成立的信息。
3. 保留原文的不确定性强度（“可能”不升格为结论）、数字的单位与“约”、动作的时态；相关/先后不写成因果。
4. 归属分清实际说话人；不把转述写成亲历。
5. quote 之外的 text 用常用词直接陈述内容，不写“视频提到”“讲述者认为”这类转述包装，不写“本期/这段视频”等自我指涉。`,
      temperature: 0,
      maxOutputTokens: 3000,
      timeoutMs: 150_000,
    })) as z.infer<typeof Schema>
  } catch {
    return null
  }

  // 只有最终导读有效且资料版本未变，才一起提交摘录、锚点和提取记录。
  const unavailable = new Error('资料已变更或导读缺少可用依据')
  try {
    return db.tx(() => {
      const runId = ulid()
      const now = Date.now()
      db.run(
        `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at, finished_at)
         VALUES (?, ?, 'transcript', ?, ?, ?, '0.1.0', 'ok', ?, ?)`,
        runId,
        sourceId,
        options.modelRef.split(':')[0] ?? 'unknown',
        options.modelRef,
        TRANSCRIPT_DIGEST_VERSION,
        now,
        now,
      )

      const bind = (points: z.infer<typeof PointSchema>[], kind: 'fact' | 'opinion'): DigestItem[] => {
        const out: DigestItem[] = []
        for (const point of points) {
          const text = point.text.trim()
          if (!text) continue
          let verbatim = point.quote
          let host: PassageRow | undefined
          let hostLoc: { start: number; end: number } | null = null
          if (useClean) {
            // 引语出自整理稿；映射回最贴合的原始碎片，入库引语取原文逐字，锚点不失真
            const mapped = hostForQuote(verbatim) ?? (() => {
              const back = reverseQuote(verbatim, reverse)
              return back === verbatim ? null : hostForQuote(back)
            })()
            if (!mapped) continue
            host = mapped.host
            hostLoc = mapped.loc
            verbatim = host.text.slice(hostLoc.start, hostLoc.end)
          } else {
            if (!locateQuote(original, verbatim)) verbatim = reverseQuote(point.quote, reverse)
            const located = locateQuote(original, verbatim)
            if (!located) continue // 锚不回原文的条目宁可不显示
            host = passages.find((p) => locateQuote(p.text, verbatim))
            hostLoc = host ? locateQuote(host.text, verbatim)! : null
            if (!host || !hostLoc) {
              // 引语跨越 ASR 碎片边界：挂到覆盖起点的段，偏移夹到该段范围
              const span = hostSpan(located.start)
              const row = span && passages.find((p) => p.id === span.id)
              if (!row) continue
              const start = Math.max(0, located.start - span!.start)
              const end = Math.min(row.text.length, located.end - span!.start)
              if (end <= start) continue
              host = row
              hostLoc = { start, end }
              verbatim = row.text.slice(start, end)
            }
          }
          if (!host || !hostLoc) continue
          const fp = claimFingerprint(text)
          const existing = db.get<{ id: string }>(
            `SELECT c.id FROM claim c JOIN passage p ON p.id = c.passage_id
             WHERE p.source_id = ? AND c.fingerprint = ? LIMIT 1`,
            sourceId,
            fp,
          )
          let claimId = existing?.id
          if (!claimId) {
            claimId = ulid()
            db.run(
              `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
                 kind, confidence, salience, derivation_depth, fingerprint, evidence, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.85, 0.7, 0, ?, ?, ?)`,
              claimId,
              host.id,
              runId,
              verbatim,
              hostLoc.start,
              hostLoc.end,
              text,
              searchText(text),
              kind,
              fp,
              JSON.stringify([{ text, quote: verbatim, quoteStart: hostLoc.start, passageId: host.id }]),
              now,
            )
          }
          out.push({ text, claimIds: [claimId] })
        }
        return out
      }

      const learnings = bind(raw.learnings, 'fact')
      const facts = bind(raw.facts, 'fact')
      const opinions = bind(raw.opinions, 'opinion')
      const tldr = raw.tldr.trim()
      if (!tldr || (learnings.length === 0 && facts.length === 0)) throw unavailable

      const digest: SourceDigest = {
        tldr,
        learnings,
        facts,
        opinions,
        limitations: raw.limitations.slice(0, 4),
        worthReading: raw.worthReading,
        readingMinutes: raw.readingMinutes,
        suggestedQuestions: raw.suggestedQuestions.slice(0, 6),
      }
      if (!persistDigest(db, sourceId, digest, options.modelRef, TRANSCRIPT_DIGEST_VERSION, cleanRow)) throw unavailable
      return digest
    })
  } catch (error) {
    if (error === unavailable) return null
    throw error
  }
}
