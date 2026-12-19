import fs from 'node:fs/promises'
import path from 'node:path'

import type { Receipt, SourceDigest, SourceStatus } from '../../shared/models.js'
import type { IngestInput, ProgressEvent } from '../../shared/protocol.js'
import { fallbackReason, hasUsableConnection, type AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import { deleteSource, replaceSource } from '../db/delete-source.js'
import type { ParsedDoc } from '../ingest/types.js'
import type { VisualConfig } from '../ingest/media.js'
import { documentText } from '../ingest/types.js'
import { resolveInputs } from '../ingest/resolve.js'
import { rawDir } from '../util/paths.js'
import { sha256, shortHash } from '../util/hash.js'
import { ulid } from '../util/id.js'
import { EXTRACT_VERSION, buildMockTerms, extractPassage } from './extract.js'
import { persistClaims } from './persist.js'
import { generateDigest } from './digest.js'
import {
  TRANSCRIPT_DIGEST_VERSION,
  buildTranscriptDigest,
  usesTranscriptPipeline,
} from './transcript-digest.js'
import { correctTranscriptTerms } from './transcript-correct.js'
import { cleanTranscript } from './transcript-clean.js'
import { generateReport } from '../report/report.js'
import { embedSourceClaims } from './embeddings.js'
import { segmentDoc } from './segment.js'
import { longFormLength } from '../research/quality.js'

function setStatus(db: Db, sourceId: string, status: SourceStatus, error?: string): void {
  db.run(
    'UPDATE source SET status = ?, status_error = ?, processed_at = ? WHERE id = ?',
    status,
    error ?? null,
    status === 'processing' ? null : Date.now(),
    sourceId,
  )
}

function clampLimit(value: number | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, Math.round(parsed)))
}

export interface IngestContext {
  db: Db
  runtime: AiRuntime
  fastModel: string
  strongModel: string
  demoMode: boolean
  onProgress?: (event: ProgressEvent) => void
  replacementFor?: string
  /** 用隐藏窗口渲染网页（能拿到登录态和 JS 渲染结果） */
  fetchHtml?: (url: string) => Promise<string>
  fetchMedia?: (url: string, referer?: string) => Promise<Buffer>
  /** 语音转写配置 */
  asr?: { apiKey: string; baseUrl?: string; model?: string }
  /** 画面理解配置 */
  visual?: VisualConfig
  /** 并发设置（来自设置页） */
  concurrency?: { docs?: number; extracts?: number }
  /** 测试注入；默认调用 generateDigest，成功时应自行写入 source.digest */
  digest?: (db: Db, sourceId: string) => Promise<SourceDigest | null>
  /** 自动研究场景只抽取前 N 个片段，避免超长文章拖死整轮 */
  maxPassages?: number
}

export interface IngestBatchResult {
  receipts: Receipt[]
  failures: Array<{ uri: string; message: string }>
}

export async function ingest(input: IngestInput, ctx: IngestContext): Promise<IngestBatchResult> {
  const progress = (event: ProgressEvent) => ctx.onProgress?.(event)

  progress({ stage: 'resolve', message: '正在读取资源…' })
  const resolved = await resolveInputs(input, {
    fetchHtml: ctx.fetchHtml,
    fetchMedia: ctx.fetchMedia,
    asr: ctx.asr,
    visual: ctx.visual,
  })

  if (resolved.length === 0) throw new Error('没有找到可导入的内容')

  if (ctx.replacementFor && resolved.length !== 1)
    throw new Error('重新抽取需要唯一的资料来源')
  const docLimit = clampLimit(ctx.concurrency?.docs, 2, 1, 8)
  const outcomes = await mapLimitOrdered(resolved, docLimit, async (item, index) => {
    progress({
      stage: 'resolve',
      message: `(${index + 1}/${resolved.length}) ${item.doc.title || item.uri}`,
      done: index,
      total: resolved.length,
    })
    try {
      return { receipt: await ingestDoc(item.doc, item.uri, ctx) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      progress({ stage: 'error', message: `${item.doc.title || item.uri}：${message}` })
      return { failure: { uri: item.uri, message } }
    }
  })

  const receipts: Receipt[] = []
  const failures: Array<{ uri: string; message: string }> = []
  for (const outcome of outcomes) {
    if ('receipt' in outcome && outcome.receipt) receipts.push(outcome.receipt)
    if ('failure' in outcome && outcome.failure) failures.push(outcome.failure)
  }

  if (receipts.length === 0 && failures.length > 0) {
    throw new Error(failures[0]?.message ?? '全部导入失败')
  }

  progress({ stage: 'done', message: '完成' })
  return { receipts, failures }
}

async function ingestDoc(doc: ParsedDoc, uri: string, ctx: IngestContext): Promise<Receipt> {
  const started = Date.now()
  const progress = (event: ProgressEvent) => ctx.onProgress?.(event)
  const canUseModel = !ctx.demoMode && hasUsableConnection(ctx.runtime)
  const usedModels = new Set<string>()
  if (canUseModel) usedModels.add(ctx.fastModel)
  const visionModel =
    typeof doc.meta.visionModel === 'string' ? doc.meta.visionModel : undefined
  const text = documentText(doc)
  const contentStats = longFormLength(text)
  const contentHash = sha256(text)
  const rawPath = await saveRaw(doc, uri, text, contentHash)

  const existing = ctx.db.get<{ id: string; uri: string; claims: number; removed_at: number | null }>(
    `SELECT s.id, s.uri, s.removed_at,
       (SELECT COUNT(*) FROM claim c JOIN passage p ON p.id = c.passage_id WHERE p.source_id = s.id) AS claims
     FROM source s WHERE s.content_hash = ? AND s.status <> 'processing' AND s.uri NOT LIKE 'retry:%'
     ORDER BY (s.uri = ?) DESC, claims DESC LIMIT 1`,
    contentHash, uri,
  )
  if (existing && (existing.claims > 0 || existing.removed_at !== null) && !ctx.replacementFor) {
    return {
      sourceId: existing.id,
      title: doc.title,
      kind: doc.kind,
      duplicate: true,
      passages: 0,
      claimsExtracted: 0,
      claimsKept: 0,
      claimsDropped: 0,
      dropReasons: {},
      newConcepts: 0,
      conceptsTouched: 0,
      edgesCreated: 0,
      corroborations: 0,
      contradictions: 0,
      failedPassages: 0,
      models: [],
      contentChars: contentStats.chars,
      contentHan: contentStats.han,
      contentWords: contentStats.words,
      durationMs: Date.now() - started,
    }
  }
  // 同内容可能来自不同网址。只有同一来源的重试才替换旧行，写入失败时旧行保持可用。
  const retry = ctx.replacementFor ?? (existing?.uri === uri ? existing.id : null)
  const sourceId = ulid()
  const finish = (receipt: Receipt) => {
    if (retry) {
      if (!receipt.passages) throw new Error('未能提取原文，已保留原资料')
      replaceSource(ctx.db, retry, sourceId)
    }
    return receipt
  }
  let extractionRunId: string | null = null
  try {
    ctx.db.run(
      `INSERT INTO source (
         id, uri, kind, title, author, published_at, fetched_at, content_hash, raw_path,
         lang, trust, quality, duration_ms, is_synthesis, derivation_depth, meta, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
      sourceId,
      retry ? `retry:staged:${sourceId}` : uri,
      doc.kind,
      doc.title,
      doc.author ?? null,
      doc.publishedAt ?? null,
      Date.now(),
      contentHash,
      rawPath,
      'zh',
      doc.trust,
      doc.quality < 0.4 ? 'low_quality' : 'ok',
      null,
      JSON.stringify(doc.meta),
      Date.now(),
    )
    setStatus(ctx.db, sourceId, 'processing')

    if (doc.quality < 0.4) {
      setStatus(ctx.db, sourceId, 'raw')
      return finish({
        sourceId,
        title: doc.title,
        kind: doc.kind,
        duplicate: false,
        passages: 0,
        claimsExtracted: 0,
        claimsKept: 0,
        claimsDropped: 0,
        dropReasons: {},
        newConcepts: 0,
        conceptsTouched: 0,
        edgesCreated: 0,
        corroborations: 0,
        contradictions: 0,
        failedPassages: 0,
        models: [...usedModels],
        visionModel,
        errors: ['解析质量过低，已跳过抽取'],
        durationMs: Date.now() - started,
      })
    }

    const runId = ulid()
    extractionRunId = runId
    ctx.db.run(
      `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?)`,
      runId,
      sourceId,
      'extract',
      ctx.demoMode ? 'mock' : ctx.fastModel.split(':')[0] ?? 'unknown',
      ctx.demoMode ? 'rules' : ctx.fastModel,
      EXTRACT_VERSION,
      '0.1.0',
      Date.now(),
    )

    const drafts = segmentDoc(doc)
    const selectedDrafts =
      ctx.maxPassages && ctx.maxPassages > 0 ? drafts.slice(0, ctx.maxPassages) : drafts
    const passages: Array<{ id: string; draft: (typeof drafts)[number] }> = []
    for (const draft of selectedDrafts) {
      const passageId = ulid()
      ctx.db.run(
        `INSERT INTO passage (
           id, source_id, seq, text, search_text, char_start, char_end,
           start_ms, end_ms, page, modality, asset_path, asset_desc, section_path, token_count, embedding, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, ?)`,
        passageId,
        sourceId,
        draft.seq,
        draft.text,
        draft.searchText,
        draft.charStart,
        draft.charEnd,
        draft.startMs,
        draft.endMs,
        draft.page,
        draft.modality,
        JSON.stringify(draft.sectionPath),
        draft.tokenCount,
        Date.now(),
      )
      passages.push({ id: passageId, draft })
    }

    // 视频/音频：整篇转写一次理解（术语求证 → 全文导读），不逐片段碎抽
    if (usesTranscriptPipeline(doc.kind) && canUseModel) {
      progress({ stage: 'extract', message: '正在通读完整转写并生成导读…' })
      try {
        // 术语求证是质量关键单程调用：走强模型（flash 额度耗尽时会静默返回 0 条）
        await correctTranscriptTerms(ctx.db, sourceId, {
          runtime: ctx.runtime,
          modelRef: ctx.strongModel,
        })
      } catch {
        /* 术语求证失败不影响导读 */
      }
      // 整理稿：缝合碎片段 + 修明显错字/专名，供原文展示与精读报告复用
      try {
        await cleanTranscript(ctx.db, sourceId, {
          runtime: ctx.runtime,
          modelRef: ctx.strongModel,
        })
      } catch {
        /* 整理失败退回原始转写 */
      }
      progress({ stage: 'persist', message: '正在生成导读与中文精读报告…' })
      const [transcriptDigest] = await Promise.all([
        buildTranscriptDigest(ctx.db, sourceId, {
          runtime: ctx.runtime,
          modelRef: ctx.strongModel,
        }),
        generateReport(ctx.db, sourceId, {
          runtime: ctx.runtime,
          modelRef: ctx.strongModel,
          fastModel: ctx.fastModel,
        }).catch(() => null),
      ])
      const boundClaimIds = new Set<string>()
      if (transcriptDigest) {
        for (const item of [
          ...transcriptDigest.learnings,
          ...transcriptDigest.facts,
          ...transcriptDigest.opinions,
        ]) {
          for (const id of item.claimIds) boundClaimIds.add(id)
        }
        try {
          await embedSourceClaims(ctx.db, sourceId, ctx.runtime)
        } catch {
          /* 向量失败不阻塞 */
        }
        setStatus(ctx.db, sourceId, 'ready')
      } else {
        setStatus(ctx.db, sourceId, 'raw', '转写导读没有生成，原文已保留，可以重试')
      }
      ctx.db.run(
        `UPDATE extraction_run SET status = 'ok', finished_at = ? WHERE id = ?`,
        Date.now(),
        runId,
      )
      return finish({
        sourceId,
        title: doc.title,
        kind: doc.kind,
        duplicate: false,
        passages: passages.length,
        claimsExtracted: boundClaimIds.size,
        claimsKept: boundClaimIds.size,
        claimsDropped: 0,
        claimsAfterMerge: boundClaimIds.size,
        extractVersion: TRANSCRIPT_DIGEST_VERSION,
        dropReasons: {},
        newConcepts: 0,
        conceptsTouched: 0,
        edgesCreated: 0,
        corroborations: 0,
        contradictions: 0,
        failedPassages: 0,
        models: [ctx.strongModel],
        visionModel,
        digest: !!transcriptDigest,
        contentChars: contentStats.chars,
        contentHan: contentStats.han,
        contentWords: contentStats.words,
        durationMs: Date.now() - started,
        errors: [],
      })
    }

    const mockTerms = ctx.demoMode ? buildMockTerms(text) : []

    let claimsExtracted = 0
    let claimsKept = 0
    let claimsDropped = 0
    const dropReasons: Record<string, number> = {}
    let newConcepts = 0
    let conceptsTouched = 0
    let edgesCreated = 0
    let corroborations = 0
    let failedPassages = 0
    const failures: string[] = []

    if (ctx.demoMode || canUseModel) {
      progress({
        stage: 'extract',
        message: `正在抽取 ${passages.length} 个片段…`,
        done: 0,
        total: passages.length,
      })

      let completed = 0
      await mapLimit(
        passages,
        clampLimit(ctx.concurrency?.extracts, 6, 1, 12),
        async (item) => {
          try {
            const result = await extractPassage({
              db: ctx.db,
              runtime: ctx.runtime,
              modelRef: ctx.fastModel,
              onModelChange: (from, to, error) => {
                usedModels.delete(from)
                usedModels.add(to)
                progress({
                  stage: 'extract',
                  message: `${fallbackReason(error)}，已从 ${from} 切换到 ${to}`,
                })
              },
              mock: ctx.demoMode,
              mockTerms,
              title: doc.title,
              passage: item.draft,
            })

            claimsExtracted += result.claims.length + sum(result.dropped)
            claimsKept += result.claims.length
            claimsDropped += sum(result.dropped)
            for (const [reason, count] of Object.entries(result.dropped)) {
              dropReasons[reason] = (dropReasons[reason] ?? 0) + count
            }

            if (result.claims.length > 0) {
              const persisted = persistClaims(
                ctx.db,
                sourceId,
                item.id,
                item.draft.text,
                result.claims,
                { trust: doc.trust, derivationDepth: 0, runId },
              )
              newConcepts += persisted.newConcepts
              conceptsTouched += persisted.conceptsTouched
              edgesCreated += persisted.edgesCreated
              corroborations += persisted.corroborations
            }
          } catch (error) {
            failedPassages++
            const message = error instanceof Error ? error.message : String(error)
            if (failures.length < 3) failures.push(message)
          } finally {
            completed++
            progress({
              stage: 'extract',
              message: `已处理 ${completed}/${passages.length} 个片段`,
              done: completed,
              total: passages.length,
            })
          }
        },
      )

      if (claimsKept === 0 && failedPassages > 0) {
        throw new Error(
          `抽取失败：${failedPassages}/${passages.length} 个片段没有拿到可用结果。${failures[0] ?? ''}`,
        )
      }
    }

    const claimsAfterMerge = claimsKept

    let digestGenerated = false
    if (canUseModel) {
      progress({ stage: 'persist', message: '正在建立索引并生成导读与精读报告…' })
      const runEmbed = async () => {
        if (claimsKept <= 0) return
        try {
          await embedSourceClaims(ctx.db, sourceId, ctx.runtime)
        } catch {
          /* 向量失败不影响入库，检索自动退回关键词 */
        }
      }
      const runDigest =
        ctx.digest ??
        ((db: Db, id: string) =>
          generateDigest(db, id, {
            runtime: ctx.runtime,
            modelRef: ctx.strongModel,
            onModelChange: (from, to, error) => {
              progress({
                stage: 'persist',
                message: `${fallbackReason(error)}，已从 ${from} 切换到 ${to}`,
              })
            },
          }))
      const runReport = () =>
        generateReport(ctx.db, sourceId, {
          runtime: ctx.runtime,
          modelRef: ctx.strongModel,
          fastModel: ctx.fastModel,
        }).catch(() => null)

      let digest: SourceDigest | null = null
      if (ctx.digest) {
        const [, digestResult] = await Promise.all([
          runEmbed(),
          runDigest(ctx.db, sourceId).catch(() => null),
        ])
        digest = digestResult
        if (digest) {
          digestGenerated = true
          await runReport()
          setStatus(ctx.db, sourceId, 'ready')
        } else {
          setStatus(ctx.db, sourceId, 'raw', '导读生成失败')
        }
      } else {
        const [, digestResult] = await Promise.all([
          runEmbed(),
          runDigest(ctx.db, sourceId).catch(() => null),
          runReport(),
        ])
        digest = digestResult
        if (digest) {
          digestGenerated = true
          setStatus(ctx.db, sourceId, 'ready')
        } else {
          setStatus(ctx.db, sourceId, 'raw', '导读生成失败')
        }
      }
    } else {
      if (claimsKept > 0) {
        progress({ stage: 'persist', message: '正在建立语义索引…' })
        try {
          await embedSourceClaims(ctx.db, sourceId, ctx.runtime)
        } catch {
          /* 向量失败不影响入库，检索自动退回关键词 */
        }
      }
      // 演示模式或没有可用模型：原文已入库，停在「仅原文」，不标失败。
      setStatus(ctx.db, sourceId, 'raw')
    }

    ctx.db.run(
      `UPDATE extraction_run SET status = ?, finished_at = ? WHERE id = ?`,
      failedPassages > 0 ? 'partial' : 'ok',
      Date.now(),
      runId,
    )

    return finish({
      sourceId,
      title: doc.title,
      kind: doc.kind,
      duplicate: false,
      passages: passages.length,
      claimsExtracted,
      claimsKept,
      claimsDropped,
      claimsAfterMerge,
      extractVersion: EXTRACT_VERSION,
      dropReasons,
      newConcepts,
      conceptsTouched,
      edgesCreated,
      corroborations,
      contradictions: 0,
      failedPassages,
      models: [...usedModels],
      visionModel,
      digest: digestGenerated,
      contentChars: contentStats.chars,
      contentHan: contentStats.han,
      contentWords: contentStats.words,
      errors: failures,
      durationMs: Date.now() - started,
    })
  } catch (error) {
    if (retry) {
      deleteSource(ctx.db, sourceId)
      throw error
    }
    const message = error instanceof Error ? error.message : String(error)
    try {
      if (extractionRunId) {
        ctx.db.run(
          `UPDATE extraction_run SET status = 'failed', error = ?, finished_at = ? WHERE id = ?`,
          message,
          Date.now(),
          extractionRunId,
        )
      }
    } catch {
      /* 运行记录可能还没创建 */
    }
    try {
      setStatus(ctx.db, sourceId, 'failed', message)
    } catch {
      /* 源记录可能还没创建 */
    }
    throw error
  }
}

async function saveRaw(
  doc: ParsedDoc,
  uri: string,
  text: string,
  hash: string,
): Promise<string> {
  const dir = rawDir()
  const filePath = typeof doc.meta.filePath === 'string' ? doc.meta.filePath : ''
  if (filePath) {
    const ext = path.extname(filePath).toLowerCase()
    const target = path.join(dir, `${shortHash(hash, 24)}${ext}`)
    try {
      await fs.copyFile(filePath, target)
      return target
    } catch {
      /* fall through */
    }
  }
  const target = path.join(dir, `${shortHash(hash, 24)}.md`)
  await fs.writeFile(target, text, 'utf8')
  return target
}

function sum(record: Record<string, number>): number {
  return Object.values(record).reduce((a, b) => a + b, 0)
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

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let index = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++]
      if (current !== undefined) await fn(current)
    }
  })
  await Promise.all(workers)
}
