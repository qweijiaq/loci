import path from 'node:path'
import fs from 'node:fs'
import http from 'node:http'
import { createHash } from 'node:crypto'

import {
  BrowserWindow,
  Notification as ElectronNotification,
  app,
  clipboard as electronClipboard,
  dialog,
  globalShortcut,
  ipcMain,
  net,
  shell,
  type WebContents,
} from 'electron'

import { openDb } from '../core/db/db.js'
import {
  findConnection,
  fallbackReason,
  hasUsableConnection,
  isConnectionUsable,
  isQuotaError,
  pickVisionModel,
} from '../core/ai/models.js'
import { deleteSource } from '../core/db/delete-source.js'
import { getFeedback, saveFeedback } from '../core/query/feedback.js'
import { currentJudgment, judgmentHistory, saveJudgment } from '../core/query/judgments.js'
import { detectContradictions, sourceLinks } from '../core/query/links.js'
import { ingest } from '../core/pipeline/ingest.js'
import { cleanRawArticle } from '../core/ingest/clean.js'
import { extractPassage } from '../core/pipeline/extract.js'
import { generateDigest, quickDigest } from '../core/pipeline/digest.js'
import { translatePendingSources } from '../core/pipeline/source-translate.js'
import { translatePassages } from '../core/pipeline/passage-translate.js'
import {
  discoveryCandidateById,
  discoveryOverview,
  gapSeedForConcept,
  discoverySeeds,
  ignoreSignals,
  markDiscoveryCandidate,
  recordDiscoveryCandidates,
  recordDiscoveryRun,
  setDiscoveryCandidateIgnored,
} from '../core/discovery/discovery.js'
import { discoverFeedsFromLibrary } from '../core/discovery/feeds.js'
import { deleteResource } from '../core/pipeline/delete-resource.js'
import {
  listDeleted,
  purgeExpiredDeleted,
  restoreSource,
  softDeleteResource,
} from '../core/pipeline/soft-delete.js'
import { listLegacySources, upgradeLegacySource } from '../core/pipeline/legacy-upgrade.js'
import {
  auditArticle,
  draftArticle,
  outlineArticle,
  rewriteSection,
  suggestHeadings,
  suggestTransitions,
} from '../core/writing/article.js'
import { mostRecentWeeklyRun, runWeeklyBrief } from '../core/writing/weekly.js'
import { buildDocx, buildExportHtml } from './export.js'
import { buildPdf } from './pdf.js'
import { exportLibraryMarkdown } from './library-export.js'
import { buildImportPreview, detectAndParse } from '../core/import/collections.js'
import {
  createBackup,
  createScheduledBackup,
  defaultBackupDir,
  pruneBackups,
  restoreBackup,
} from './backup.js'
import { embedMissingClaims } from '../core/pipeline/embeddings.js'
import { embedQuery, embedTexts, pickEmbeddingProvider } from '../core/ai/embeddings.js'
import { parseVideoUrl } from '../core/ingest/video-link.js'
import {
  ask,
  compareSources,
  streamAnswer,
  type AskContext,
  type StreamEvent,
} from '../core/query/ask.js'
import {
  itemDetail,
  listInbox,
  saveReadingState,
  mergeSemanticSources,
  searchInbox,
  semanticSourceMatches,
} from '../core/query/inbox.js'
import {
  appendMessage,
  createThread,
  getThread,
  deleteThread,
  listNotes,
  listThreads,
  saveNote,
  updateNote,
  deleteNote,
  searchNotes,
  searchThreads,
} from '../core/query/threads.js'
import {
  claimById,
  conceptDetail,
  dailyReadings,
  todayOverview,
  graphStats,
  searchMaterials,
  sourceRawPath,
  topicGraph,
  topicOverview,
} from '../core/query/read.js'
import { mergeTopics, suggestTopicMerges } from '../core/query/concepts.js'
import {
  mergeSources,
  pairSimilarSources,
  similarSourceRows,
} from '../core/query/source-merge.js'
import {
  canonicalizeUrl,
  fetchFeedCandidates,
  LONG_FORM_FEEDS,
  scoreCandidates,
  type NegativeSignals,
  searchArxiv,
  searchEuropePmc,
  searchHackerNews,
  searchJuejin,
  searchLobsters,
  searchLobstersForQuery,
  searchWeb,
} from '../core/research/connectors.js'
import {
  planResearchQueries,
  runResearch,
  selectResearchCandidates,
} from '../core/research/research.js'
import {
  needsChinese,
  translateResearchCandidates,
} from '../core/research/translate.js'
import {
  isLongFormStats,
  isPaperCandidate,
  longFormLength,
} from '../core/research/quality.js'
import { dbPath, kgHome } from '../core/util/paths.js'
import { tokenize } from '../core/util/tokenize.js'
import { ulid } from '../core/util/id.js'
import {
  IPC,
  type AskEvent,
  type IngestBatchResult,
  type IngestInput,
  type IngestJobState,
  type ProgressEvent,
  type QueueJob,
  type SettingsPatch,
} from '../shared/protocol.js'
import type {
  AskScope,
  ClaimEvidence,
  InboxItem,
  ResearchAddedSource,
  ResearchCandidate,
  SourceStatus,
} from '../shared/models.js'
import {
  connectionRuntime,
  deleteConnection,
  getConcurrency,
  getRuntime,
  loadDotEnv,
  patchSettings,
  providerStatuses,
  publicSettings,
  readSettings,
  saveConnection,
  webSearchConfig,
} from './settings.js'
import { listConnectionModels, testConnection } from './connectivity.js'
import {
  CAPTURE_PORT,
  captureUrl,
  lanAddress,
  startCaptureServer,
  type CaptureServer,
} from './capture-server.js'

app.setName('Knowledge Graph')
loadDotEnv()

let db = openDb(dbPath())

process.on('uncaughtException', (error) => {
  console.error('[main] uncaughtException', error)
})
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection', reason)
})

/** 主进程后台定时器统一登记，退出时清理 */
const backgroundTimers: NodeJS.Timeout[] = []

/** 备份恢复期间暂停队列，避免旧库连接上的任务与换库冲突 */
let queuePaused = false

async function waitForJobsIdle(timeoutMs = 30_000): Promise<void> {
  const until = Date.now() + timeoutMs
  while ((runningJob || pendingJobs.length > 0) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** UI smoke 需要一个确定性的答案流：不依赖本机是否配置了可用模型。 */
const UI_SMOKE = process.argv.includes('--ui-smoke')

/** 与 src/core/query/ask.ts 的 compareSources 保持一致。 */
const COMPARE_QUESTION = '请对比这些资料：共同点、关键分歧、各自结论、哪篇更值得读。'

/** 只有作用域里恰好一条资料时，才把问答历史挂到该资料上。 */
function singleScopeSourceId(scope?: AskScope): string | undefined {
  if (!scope) return undefined
  if (scope.sourceId) return scope.sourceId
  const ids = (scope.sourceIds ?? []).filter((id) => Boolean(id))
  return ids.length === 1 ? ids[0] : undefined
}

/**
 * 追问内容属于「问答 / 笔记」层：只写 qa_thread / qa_message，
 * 绝不写入 passage / claim 等证据表。写入失败不能影响已经生成好的答案。
 */
function persistAnswerThread(
  question: string,
  scope: AskScope | undefined,
  answer: string,
  claims: ClaimEvidence[],
  model?: string,
): string | undefined {
  try {
    const threadId = createThread(db, {
      title: question,
      sourceId: singleScopeSourceId(scope),
    })
    appendMessage(db, threadId, { role: 'user', content: question })
    appendMessage(db, threadId, {
      role: 'assistant',
      content: answer,
      citations: claims,
      model,
    })
    return threadId
  } catch {
    return undefined
  }
}

async function executeIngest(
  input: IngestInput,
  onProgress: (event: ProgressEvent) => void,
  options: { quickDigest?: boolean; maxPassages?: number } = {},
): Promise<IngestBatchResult> {
  const context = modelContext()
  const visionRef = pickVisionModel(context.runtime)
  return ingest(input, {
    db,
    runtime: context.runtime,
    fastModel: context.fastModel,
    strongModel: context.strongModel,
    demoMode: context.demoMode,
    fetchHtml: renderPage,
    fetchMedia,
    asr: asrConfig(),
    digest: options.quickDigest
      ? (target, sourceId) => Promise.resolve(quickDigest(target, sourceId))
      : undefined,
    maxPassages: options.maxPassages,
    concurrency: {
      docs: context.concurrency.docs,
      extracts: context.concurrency.extracts,
    },
    visual: visionRef
      ? {
          runtime: context.runtime,
          modelRef: visionRef,
          onProgress: (message: string) => onProgress({ stage: 'resolve', message }),
        }
      : undefined,
    onProgress,
  })
}

/** 入库后为每篇新资料找「相反说法」，静默进行，失败不影响主流程。 */
async function linkSources(batch: IngestBatchResult): Promise<void> {
  try {
    const stored = readSettings()
    if (!stored.autoLink || stored.demoMode) return
    const context = modelContext()
    if (!hasUsableConnection(context.runtime)) return
    for (const receipt of batch.receipts) {
      if (receipt.duplicate || receipt.claimsKept === 0) continue
      await detectContradictions(db, receipt.sourceId, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
    }
    broadcastDiscovery()
  } catch {
    /* 连接是锦上添花，失败静默 */
  }
}

interface InternalJob extends QueueJob {
  input: IngestInput
  /** 正式开始前要做的清理 / 重建 */
  prelude?: () => Promise<void>
  onSuccess?: (batch: IngestBatchResult) => void | Promise<void>
  onFailure?: (error: unknown) => void | Promise<void>
}

let runningJob: InternalJob | null = null
let pendingJobs: InternalJob[] = []
let finishedJobs: InternalJob[] = []
let currentProgress: ProgressEvent | null = null
let lastBatch: IngestBatchResult | null = null
let mainWindow: BrowserWindow | null = null
let captureServer: CaptureServer | null = null

function publicJob(job: InternalJob): QueueJob {
  const {
    input: _input,
    prelude: _prelude,
    onSuccess: _onSuccess,
    onFailure: _onFailure,
    batch: _batch,
    ...rest
  } = job
  return rest
}

function jobSnapshot(): IngestJobState {
  return {
    running: runningJob ? publicJob(runningJob) : null,
    pending: pendingJobs.map(publicJob),
    finished: finishedJobs.slice(-8).reverse().map(publicJob),
    progress: currentProgress,
    lastBatch: null,
  }
}

function jobSnapshotWithBatch(): IngestJobState {
  return { ...jobSnapshot(), lastBatch }
}

function broadcastDiscovery(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IPC.discoveryChanged)
  }
}

function broadcastJobs(): void {
  const snapshot = jobSnapshot()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IPC.jobs, snapshot)
  }
}

function emitProgress(event: ProgressEvent): void {
  // 进度统一走 jobs 快照推送（IngestJobState.progress）
  currentProgress = event
}

function jobLabel(input: IngestInput): string {
  if (input.kind === 'text') return input.title || '粘贴的文字'
  if (input.kind === 'url') return input.url
  if (input.kind === 'file') return path.basename(input.path)
  if (input.kind === 'folder') return path.basename(input.path)
  return input.paths.map((item) => path.basename(item)).join('、')
}

function enqueueIngest(
  input: IngestInput,
  label = jobLabel(input),
  prelude?: () => Promise<void>,
  hooks?: {
    onSuccess?: (batch: IngestBatchResult) => void | Promise<void>
    onFailure?: (error: unknown) => void | Promise<void>
  },
): { jobId: string } {
  const job: InternalJob = {
    id: ulid(),
    label,
    status: 'queued',
    input,
    prelude,
    onSuccess: hooks?.onSuccess,
    onFailure: hooks?.onFailure,
  }
  pendingJobs.push(job)
  broadcastJobs()
  void pumpJobs()
  return { jobId: job.id }
}

async function pumpJobs(): Promise<void> {
  if (queuePaused || runningJob || pendingJobs.length === 0) return
  const job = pendingJobs.shift()!
  runningJob = job
  job.status = 'running'
  job.startedAt = Date.now()
  currentProgress = { stage: 'resolve', message: `准备处理「${job.label}」…` }
  broadcastJobs()

  try {
    if (job.prelude) {
      currentProgress = { stage: 'persist', message: `准备重新抽取「${job.label}」…` }
      broadcastJobs()
      await job.prelude()
    }
    const batch = await executeIngest(job.input, (event) => {
      job.message = event.message
      emitProgress(event)
      broadcastJobs()
    })
    job.batch = batch
    job.claims = batch.receipts.reduce((total, receipt) => total + receipt.claimsKept, 0)
    job.units = batch.receipts.reduce((total, receipt) => total + (receipt.units ?? 0), 0)
    await job.onSuccess?.(batch)
    job.status = 'done'
    lastBatch = batch
    void translateSources(2)
    void linkSources(batch)
    const failed = batch.failures.length
    currentProgress = {
      stage: 'done',
      message: failed > 0
        ? `完成：${batch.receipts.length} 份成功，${failed} 份失败`
        : `完成：${batch.receipts.length} 份资源`,
      done: 1,
      total: 1,
    }
  } catch (error) {
    try {
      await job.onFailure?.(error)
    } catch {
      /* 回滚失败不能掩盖原始错误 */
    }
    job.status = 'failed'
    job.error = error instanceof Error ? error.message : String(error)
    if (isQuotaError(error)) {
      const reset = /resets in [^).,]+/i.exec(job.error)?.[0]
      job.quota = {
        message: fallbackReason(error),
        suggestion: reset ? `额度${reset}，可先在设置里切换备用模型` : '可在设置里切换备用模型',
      }
    }
    currentProgress = {
      stage: 'error',
      message: job.error,
      done: 1,
      total: 1,
    }
  } finally {
    job.finishedAt = Date.now()
    finishedJobs.push(job)
    if (finishedJobs.length > 50) finishedJobs.shift()
    runningJob = null
    broadcastJobs()
    void pumpJobs()
  }
}


/** 用隐藏窗口渲染网页，能拿到 JS 渲染结果和已登录的会话。 */
async function renderPage(url: string): Promise<string> {
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: { sandbox: true, javascript: true, images: false },
  })
  try {
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        window.loadURL(url),
        new Promise<never>(
          (_resolve, reject) =>
            (timer = setTimeout(() => reject(new Error('页面渲染超时')), 20_000)),
        ),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
    await new Promise((resolve) => setTimeout(resolve, 1200))
    return String(await window.webContents.executeJavaScript('document.documentElement.outerHTML'))
  } finally {
    window.destroy()
  }
}


const MEDIA_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36'

/** 用 Electron 的 net.fetch 下载媒体，自动带上默认会话的 Cookie。 */
async function fetchMedia(url: string, referer?: string): Promise<Buffer> {
  const response = await net.fetch(url, {
    headers: {
      'user-agent': MEDIA_UA,
      ...(referer ? { referer } : {}),
    },
  })
  if (!response.ok) throw new Error(`媒体下载失败：HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

function asrConfig(): { apiKey: string; baseUrl?: string } | undefined {
  const runtime = getRuntime()
  const connection = runtime.connections.find(
    (item) => item.provider === 'alibaba' && (item.apiKey || process.env.ALIBABA_API_KEY),
  )
  if (connection) {
    const raw = connection.baseUrl ?? ''
    // 语音转写必须走 compatible-mode；如果连接里填的是原生 API 地址，这里纠正
    const baseUrl = raw.includes('/compatible-mode/')
      ? raw.replace(/\/+$/, '')
      : 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    return { apiKey: connection.apiKey || process.env.ALIBABA_API_KEY || '', baseUrl }
  }
  if (process.env.ALIBABA_API_KEY) return { apiKey: process.env.ALIBABA_API_KEY }
  return undefined
}

function modelContext() {
  const stored = readSettings()
  process.env.KG_OCR = stored.ocr ? '1' : ''
  return {
    runtime: getRuntime(),
    fastModel: stored.fastModel,
    strongModel: stored.strongModel,
    demoMode: stored.demoMode,
    concurrency: getConcurrency(),
  }
}

/** 问答上下文：模型设置 + 数据库，供 ask / streamAnswer 使用。 */
function askContext(): AskContext {
  const context = modelContext()
  return {
    db,
    runtime: context.runtime,
    fastModel: context.fastModel,
    strongModel: context.strongModel,
    // UI smoke 不依赖真实模型，避免网络或额度让断言不稳定。
    demoMode: UI_SMOKE ? true : context.demoMode,
  }
}

let weeklyBriefRunning = false
let weeklyCooldownUntil = 0
let discoveryRunning = false
let discoveryCooldownUntil = 0
let translationRunning = false
let backupRunning = false
let backupCooldownUntil = 0

function translationStats(): {
  total: number
  translated: number
  pending: number
  failed: number
} {
  const rows = db.all<{
    title: string | null
    summary: string | null
    translated_at: number | null
    translate_attempts: number | null
  }>(
    `SELECT title, summary, translated_at, translate_attempts FROM source
     WHERE status <> 'processing'`,
  )
  const foreign = rows.filter(
    (row) => needsChinese(row.title ?? '') || needsChinese(row.summary ?? ''),
  )
  const translated = foreign.filter((row) => row.translated_at != null).length
  const failed = foreign.filter(
    (row) =>
      row.translated_at == null && (row.translate_attempts ?? 0) >= 3,
  ).length
  return {
    total: foreign.length,
    translated,
    failed,
    pending: foreign.length - translated - failed,
  }
}

async function translateSources(limit = 4, force = false): Promise<number> {
  if (translationRunning) return 0
  const stored = readSettings()
  if (!force && !stored.autoTranslate) return 0
  const context = modelContext()
  if (context.demoMode || !hasUsableConnection(context.runtime)) return 0
  translationRunning = true
  if (force) {
    db.run(
      'UPDATE source SET translate_attempts = 0 WHERE translated_at IS NULL',
    )
  }
  try {
    return await translatePendingSources({
      db,
      runtime: context.runtime,
      modelRef: context.fastModel,
      limit,
    })
  } catch (error) {
    console.warn('[translate] failed', error)
    return 0
  } finally {
    translationRunning = false
  }
}

function startTranslationScheduler(): void {
  const timer = setInterval(() => {
    void translateSources(4)
  }, 15 * 60_000)
  timer.unref?.()
  const first = setTimeout(() => {
    void translateSources(8)
  }, 10_000)
  first.unref?.()
}

function discoveryDue(stored: ReturnType<typeof readSettings>, now = Date.now()): boolean {
  if (!stored.discoveryEnabled) return false
  const due = new Date(now)
  due.setHours(stored.discoveryHour, 0, 0, 0)
  if (due.getTime() > now) due.setDate(due.getDate() - 1)
  return !stored.lastDiscoveryAt || stored.lastDiscoveryAt < due.getTime()
}

async function executeDiscovery(
  trigger: 'scheduled' | 'manual',
  forcedSeed?: import('../shared/models.js').DiscoverySeed,
): Promise<void> {
  if (discoveryRunning) return
  const stored = readSettings()
  const seed =
    forcedSeed ??
    discoverySeeds(db, Date.now(), {
      tech: stored.interestTech,
      growth: stored.interestGrowth,
      health: stored.interestHealth,
      categories: stored.discoveryCategories,
      tags: stored.discoveryTags,
    })[0] ??
    null
  if (!seed) {
    patchSettings({ lastDiscoveryAt: Date.now() })
    return
  }

  discoveryRunning = true
  broadcastDiscovery()
  const started = Date.now()
  const context = modelContext()
  const useModel = hasUsableConnection(context.runtime) && !context.demoMode
  const queries: string[] = []
  let ranked: ResearchCandidate[] = []
  let selected: ResearchCandidate[] = []
  const attempted = new Set<string>()

  try {
    const result = await runResearch({
      question: seed.question,
      missing: seed.reason,
      knownUrls: new Set([...knownSourceUrls(), ...recentDiscoveryUrls()]),
      plan: () =>
        planResearchQueries({
          db,
          runtime: context.runtime,
          modelRef: context.fastModel,
          question: seed.question,
          missing: seed.reason,
          useModel,
        }),
      search: searchDiscoveryCandidates,
      prefetch: customFeedPrefetch,
      rank: (candidates) => {
        // 搜索会返回一些只沾了一个泛词的结果。发现场景先做一次硬相关过滤，
        // 避免「考研英语真题」这种内容靠长度混进长文推荐。
        const terms = new Set(
          tokenize(queries.join(' '))
            .map((term) => term.toLowerCase())
            .filter((term) => term.length >= 2),
        )
        const relevant =
          terms.size === 0
            ? candidates
            : candidates.filter((candidate) => {
                const text = `${candidate.title} ${candidate.summary}`.toLowerCase()
                return Array.from(terms).some((term) => text.includes(term))
              })
        return rankResearchCandidates(
          relevant.filter((candidate) => !isPaperCandidate(candidate)),
          seed.question,
          seed.reason,
          context.runtime,
          ignoreSignals(db),
        )
      },
      translate: (candidates) =>
        translateResearchCandidates({
          db,
          runtime: context.runtime,
          modelRef: context.fastModel,
          candidates,
          useModel,
        }),
      select: (candidates) =>
        selectResearchCandidates({
          db,
          runtime: context.runtime,
          modelRef: context.fastModel,
          question: seed.question,
          missing: seed.reason,
          candidates,
          useModel,
          maxSelect: Math.min(6, stored.discoveryLimit + 3),
        }),
      ingest: (candidate) => ingestResearchCandidate(candidate, { longForm: true }),
      onEvent: (event) => {
        if (event.type === 'queries') queries.push(...(event.queries ?? []))
        if (event.type === 'candidates') ranked = event.candidates ?? []
        if (event.type === 'selected') selected = event.candidates ?? []
        if (event.type === 'ingest' && event.candidate) {
          attempted.add(canonicalizeUrl(event.candidate.url))
        }
      },
      maxQueries: 4,
      perQuery: 5,
      maxCandidates: 30,
      maxIngest: stored.discoveryLimit,
      maxAttempts: Math.min(6, stored.discoveryLimit + 3),
      keepUnfilteredPrefetch: true,
    })

    const elapsedMs = Date.now() - started
    const selectedByUrl = new Map(
      selected.map((candidate) => [canonicalizeUrl(candidate.url), candidate]),
    )
    const selectedUrls = new Set(selectedByUrl.keys())
    // 候选池不是另一个信息流：保留这一轮真正选中的，再加少量高分备选。
    // 选中的可能不在 rank 的前 10 条里，所以要从 selected 本身开始拼。
    const extras = ranked
      .filter((candidate) => !selectedUrls.has(canonicalizeUrl(candidate.url)))
      .slice(0, 2)
    const seenKept = new Set<string>()
    const kept = [...selected, ...extras]
      .filter((candidate) => {
        const url = canonicalizeUrl(candidate.url)
        if (seenKept.has(url)) return false
        seenKept.add(url)
        return true
      })
      .slice(0, 6)
    const runId = recordDiscoveryRun(db, {
      trigger,
      seed,
      queries,
      candidateCount: kept.length,
      ingestedCount: result.added.filter((item) => !item.duplicate).length,
      failedCount: result.failed,
      elapsedMs,
      now: Date.now(),
    })

    const addedByUrl = new Map(
      result.added.map((item) => [canonicalizeUrl(item.url), item]),
    )
    const inserts = kept.map((candidate) => {
      const url = canonicalizeUrl(candidate.url)
      const added = addedByUrl.get(url)
      const picked = selectedByUrl.get(url)
      return {
        title: candidate.title,
        titleZh: candidate.titleZh,
        url,
        source: candidate.source,
        summary: candidate.summary,
        summaryZh: candidate.summaryZh,
        score: candidate.score ?? 0,
        reason: picked?.reason || candidate.reason || '相关性较高',
        status: added
          ? ('ingested' as const)
          : picked
            ? ('failed' as const)
            : ('candidate' as const),
        sourceId: added?.sourceId,
      }
    })
    recordDiscoveryCandidates(db, runId, inserts)
    patchSettings({ lastDiscoveryAt: Date.now() })

    const fresh = result.added.filter((item) => !item.duplicate)
    if (trigger === 'scheduled') {
      new ElectronNotification({
        title: fresh.length > 0 ? 'AI 发现：新增资料' : 'AI 发现：今天没有合适的新资料',
        body:
          fresh.length > 0
            ? `${fresh.length} 篇 · ${fresh.map((item) => item.title).slice(0, 2).join('；')}`
            : seed.reason,
      }).show()
    }
  } catch (error) {
    console.error('[discovery] failed', error)
    discoveryCooldownUntil = Date.now() + 10 * 60_000
  } finally {
    discoveryRunning = false
    broadcastDiscovery()
  }
}

function startDiscovery(trigger: 'scheduled' | 'manual'): { started: boolean; message?: string } {
  if (discoveryRunning) return { started: false, message: 'AI 正在找资料，稍等一下' }
  if (trigger === 'scheduled' && Date.now() < discoveryCooldownUntil) {
    return { started: false, message: '上次失败，稍后再试' }
  }
  setImmediate(() => {
    void executeDiscovery(trigger)
  })
  return { started: true }
}

/**
 * 修复旧版本留下的降级导读：之前模型把输出预算全花在 reasoning 上，
 * 正文为空，导读被写成了「直接摘自原文」。这里用修好的调用方式补一遍。
 */
async function startExtractiveRepair(): Promise<void> {
  const stored = readSettings()
  if (stored.demoMode) return
  const last = stored.digestRepairedAt ?? 0
  if (Date.now() - last < 6 * 60 * 60 * 1000) return

  const context = modelContext()
  const connection = findConnection(context.runtime, context.fastModel.split(':')[0] ?? '')
  if (!connection || !isConnectionUsable(connection)) return

  const pending = db.all<{ id: string; title: string | null }>(
    `SELECT id, title FROM source
     WHERE digest_model IN ('extractive', 'extractive-quick') AND status = 'ready'
     ORDER BY fetched_at ASC LIMIT 20`,
  )
  if (pending.length === 0) {
    patchSettings({ digestRepairedAt: Date.now() })
    return
  }

  for (const [index, source] of pending.entries()) {
    emitProgress({
      stage: 'persist',
      message: `重新生成导读（${index + 1}/${pending.length}）：${source.title ?? source.id}`,
      done: index,
      total: pending.length,
    })
    try {
      await generateDigest(db, source.id, {
        runtime: context.runtime,
        modelRef: context.fastModel,
      })
    } catch {
      /* 单篇失败不影响其他，下一轮再补 */
    }
    await new Promise((resolve) => setTimeout(resolve, 800))
  }
  patchSettings({ digestRepairedAt: Date.now() })
}

let digestQueue: Promise<void> = Promise.resolve()

/** 快速入库后，后台补完整导读；不阻塞发现和阅读。 */
function queueDigest(sourceId: string): void {
  const context = modelContext()
  if (context.demoMode) return
  digestQueue = digestQueue
    .then(() =>
      generateDigest(db, sourceId, {
        runtime: context.runtime,
        modelRef: context.fastModel,
      }),
    )
    .then(() => undefined)
    .catch(() => undefined)
}

function startDiscoveryScheduler(): void {
  const tick = () => {
    const stored = readSettings()
    if (!discoveryDue(stored)) return
    if (discoveryRunning) return
    startDiscovery('scheduled')
  }
  const timer = setInterval(tick, 30 * 60_000)
  timer.unref?.()
  const first = setTimeout(tick, 8_000)
  first.unref?.()
}

async function exportWeeklyBrief(
  title: string,
  markdown: string,
  format: 'none' | 'docx' | 'pdf' | 'both',
  dir: string,
): Promise<string[]> {
  if (format === 'none') return []
  await fs.promises.mkdir(dir, { recursive: true })
  const date = new Date().toISOString().slice(0, 10)
  const written: string[] = []
  if (format === 'docx' || format === 'both') {
    const file = path.join(dir, `weekly-brief-${date}.docx`)
    await fs.promises.writeFile(file, await buildDocx(title, markdown))
    written.push(file)
  }
  if (format === 'pdf' || format === 'both') {
    const file = path.join(dir, `weekly-brief-${date}.pdf`)
    await fs.promises.writeFile(file, await buildPdf(title, markdown))
    written.push(file)
  }
  return written
}

async function maybeRunWeeklyBrief(): Promise<void> {
  const stored = readSettings()
  if (!stored.weeklyBriefEnabled || weeklyBriefRunning) return
  if (Date.now() < weeklyCooldownUntil) return

  const due = mostRecentWeeklyRun(Date.now(), stored.weeklyBriefDay, stored.weeklyBriefHour)
  if (stored.lastWeeklyBriefAt && stored.lastWeeklyBriefAt >= due) return

  const runtime = getRuntime()
  if (!runtime.connections.some(isConnectionUsable)) return

  weeklyBriefRunning = true
  try {
    const result = await runWeeklyBrief(db, {
      runtime,
      modelRef: stored.strongModel,
    })
    patchSettings({ lastWeeklyBriefAt: Date.now() })
    if (result) {
      const dir = stored.autoBackupDir || defaultBackupDir()
      let exported: string[] = []
      try {
        exported = await exportWeeklyBrief(
          result.title,
          result.markdown,
          stored.weeklyBriefExport,
          dir,
        )
      } catch (error) {
        console.error('[weekly-brief] export failed', error)
      }
      if (exported.length > 0) {
        try {
          shell.showItemInFolder(exported[0]!)
        } catch (error) {
          console.error('[weekly-brief] reveal failed', error)
        }
      }
      new ElectronNotification({
        title: '本周简报已生成',
        body: `${result.sources} 篇资料 · 已保存到笔记${
          exported.length > 0 ? ` · 已导出 ${exported.length} 个文件` : ''
        }`,
      }).show()
    }
  } catch (error) {
    console.error('[weekly-brief] failed', error)
    weeklyCooldownUntil = Date.now() + 10 * 60_000
  } finally {
    weeklyBriefRunning = false
  }
}

async function maybeRunAutoBackup(): Promise<void> {
  const stored = readSettings()
  if (!stored.autoBackupEnabled || backupRunning) return
  if (Date.now() < backupCooldownUntil) return
  if (
    stored.lastAutoBackupAt &&
    Date.now() - stored.lastAutoBackupAt < 7 * 24 * 60 * 60 * 1000
  ) {
    return
  }

  backupRunning = true
  try {
    const dir = stored.autoBackupDir || defaultBackupDir()
    const result = await createScheduledBackup(db, kgHome(), dir)
    await pruneBackups(dir, 4)
    patchSettings({ lastAutoBackupAt: Date.now() })
    new ElectronNotification({
      title: '自动备份完成',
      body: `${result.manifest.sources} 篇资料 · ${result.path}`,
    }).show()
  } catch (error) {
    console.error('[auto-backup] failed', error)
    backupCooldownUntil = Date.now() + 30 * 60_000
  } finally {
    backupRunning = false
  }
}

function startBackupScheduler(): void {
  void maybeRunAutoBackup()
  const timer = setInterval(() => {
    void maybeRunAutoBackup()
  }, 60 * 60 * 1000)
  timer.unref()
  backgroundTimers.push(timer)
}

function startWeeklyScheduler(): void {
  void maybeRunWeeklyBrief()
  const timer = setInterval(() => {
    void maybeRunWeeklyBrief()
  }, 60_000)
  timer.unref()
  backgroundTimers.push(timer)
}

/** 重启必须串行，否则连点两次「允许手机访问」会泄漏一个仍占端口的 server */
let captureRestartTail: Promise<void> = Promise.resolve()

function restartCaptureServer(): Promise<void> {
  captureRestartTail = captureRestartTail.then(doRestartCaptureServer)
  return captureRestartTail
}

async function doRestartCaptureServer(): Promise<void> {
  try {
    await captureServer?.close()
  } catch {
    /* ignore */
  }
  captureServer = null
  const stored = readSettings()
  let token = stored.captureToken
  if (!token) {
    token = createHash('sha256').update(`${Date.now()}-${Math.random()}`).digest('hex').slice(0, 32)
    patchSettings({ captureToken: token })
  }
  try {
    captureServer = await startCaptureServer({
      port: CAPTURE_PORT,
      host: stored.lanCapture ? (lanAddress() ?? '127.0.0.1') : '127.0.0.1',
      token,
      recent: () =>
        listInbox(db, { limit: 5 }).map((item) => ({
          id: item.id,
          title: item.title || item.uri,
          status: item.status,
          uri: item.uri,
          summary: item.digest?.tldr?.split(/[。！？]/)[0]?.slice(0, 80),
          digest: item.digest
            ? {
                tldr: item.digest.tldr,
                learnings: item.digest.learnings.slice(0, 3).map((entry) => entry.text),
                worthReading: item.digest.worthReading,
              }
            : undefined,
        })),
      onCapture: (request) => {
        if (request.kind === 'url') {
          enqueueIngest({ kind: 'url', url: request.url }, request.title || request.url)
          new ElectronNotification({
            title: '已存入收件箱',
            body: request.title || request.url,
          }).show()
        } else {
          enqueueIngest(
            { kind: 'text', text: request.text, title: request.title || '手机保存' },
            request.title || '手机保存',
          )
          new ElectronNotification({
            title: '已存入收件箱',
            body: request.title || request.text.slice(0, 80),
          }).show()
        }
      },
    })
  } catch (error) {
    console.error('[capture-server] failed to start', error)
  }
}

function recoverStuckSources(): void {
  const stuck = db.all<{ id: string; meta: string }>(
    `SELECT id, meta FROM source
     WHERE status = 'processing'
       AND json_extract(COALESCE(meta, '{}'), '$.reingestUri') IS NOT NULL`,
  )
  for (const row of stuck) {
    try {
      const parsed = JSON.parse(row.meta || '{}') as { reingestUri?: string }
      if (parsed.reingestUri) {
        db.run(
          `UPDATE source
           SET uri = ?,
               status = 'raw',
               status_error = '上次重新抽取被中断，可以重试',
               processed_at = ?,
               meta = json_remove(COALESCE(meta, '{}'), '$.reingestUri')
           WHERE id = ?`,
          parsed.reingestUri,
          Date.now(),
          row.id,
        )
      }
    } catch {
      /* 忽略坏 meta */
    }
  }
  db.run(
    `UPDATE source
     SET status = 'raw', status_error = '上次处理被中断，可以重试', processed_at = ?
     WHERE status = 'processing'`,
    Date.now(),
  )
}

async function startLegacyUpgrade(): Promise<void> {
  const stored = readSettings()

  const pending = listLegacySources(db)
  if (pending.length === 0) {
    patchSettings({ legacyUpgradedAt: Date.now() })
    return
  }

  const runtime = getRuntime()
  const connection = findConnection(runtime, stored.fastModel.split(':')[0] ?? '')
  const canModel = !stored.demoMode && Boolean(connection && isConnectionUsable(connection))
  // 没有可用模型时也生成「降级导读」：直接取原文要点，至少不是空白。
  const noModel = async () => {
    throw new Error('未配置可用模型')
  }

  let ok = 0
  for (const [index, source] of pending.entries()) {
    emitProgress({
      stage: 'persist',
      message: `升级旧数据（${index + 1}/${pending.length}）：${source.title ?? source.id}`,
      done: index,
      total: pending.length,
    })
    const done = await upgradeLegacySource(db, source.id, {
      runtime,
      modelRef: stored.fastModel,
      ...(canModel ? {} : { generateJson: noModel }),
    })
    if (done) ok++
  }

  if (ok === pending.length) {
    patchSettings({ legacyUpgradedAt: Date.now() })
  }
  emitProgress({
    stage: 'done',
    message: `旧数据升级完成：${ok}/${pending.length}`,
    done: 1,
    total: 1,
  })
}

function registerCaptureShortcut(): void {
  try {
    globalShortcut.register('CommandOrControl+Shift+K', async () => {
      const value = (await electronClipboard.readText()).trim()
      const match = value.match(/https?:\/\/[^\s]+/i)
      if (!match) {
        new ElectronNotification({
          title: '没有找到链接',
          body: '剪贴板里不是网页链接。',
        }).show()
        return
      }
      const url = match[0]
      enqueueIngest({ kind: 'url', url })
      new ElectronNotification({
        title: '已存入收件箱',
        body: url.slice(0, 120),
      }).show()
    })
  } catch {
    /* 快捷键被占用时静默失败，不影响主流程 */
  }
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 880,
    minWidth: 980,
    minHeight: 640,
    show: false,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0e0f13',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  const indexFile = path.join(__dirname, '..', 'renderer', 'index.html')
  void window.loadFile(indexFile)
  window.once('ready-to-show', () => {
    // 开发模式下的自动重启不应该把窗口抢到最前面
    if (process.env.KG_NO_FOCUS === '1') window.showInactive()
    else window.show()
  })
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })
  return window
}

let researchSequence = 0

function knownSourceUrls(): Set<string> {
  return new Set(
    [
      ...db.all<{ uri: string }>('SELECT uri FROM source').map((row) => row.uri),
      ...db
        .all<{ url: string }>('SELECT url FROM discovery_candidate WHERE ignored = 1')
        .map((row) => row.url),
    ].map((uri) => canonicalizeUrl(uri)),
  )
}

async function searchResearchCandidates(
  query: string,
  limit: number,
): Promise<ResearchCandidate[]> {
  const web = webSearchConfig()
  const healthQuery =
    /(健康|睡眠|运动|力量训练|营养|饮食|心理|压力|焦虑|疾病|医疗|临床|health|sleep|exercise|nutrition|diet|mental|stress|clinical|medical)/i.test(
      query,
    )
  const [hackerNews, arxiv, lobsters, general, medical] = await Promise.all([
    searchHackerNews(query, limit),
    searchArxiv(query, limit),
    searchLobstersForQuery(query, 12),
    web
      ? searchWeb(query, limit, web.provider, web.apiKey)
      : Promise.resolve([] as ResearchCandidate[]),
    healthQuery ? searchEuropePmc(query, limit) : Promise.resolve([] as ResearchCandidate[]),
  ])
  return [...hackerNews, ...arxiv, ...lobsters, ...general, ...medical]
}

/** 知乎会拦截未登录抓取，这里只负责搜到候选；正文抓不到时会自动跳过并回退到网页搜索。 */
async function searchZhihuCandidates(
  query: string,
  limit: number,
): Promise<ResearchCandidate[]> {
  const web = webSearchConfig()
  if (!web) return []
  const results = await searchWeb(
    web.provider === 'tavily' ? query : `site:zhihu.com ${query}`,
    Math.min(3, limit),
    web.provider,
    web.apiKey,
    fetch,
    { includeRawContent: true, includeDomains: ['zhihu.com'] },
  )
  return results
    .filter((candidate) => /(^|\.)zhihu\.com$/i.test(candidateHostName(candidate.url)))
    .map((candidate) => ({
      ...candidate,
      source: '知乎',
      quality: Math.max(candidate.quality ?? 0.55, 0.62),
    }))
}

function candidateHostName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

/** 自动发现：优先掘金 / 知乎，再用网页搜索兜底；不收论文。 */
async function searchDiscoveryCandidates(
  query: string,
  limit: number,
): Promise<ResearchCandidate[]> {
  const web = webSearchConfig()
  const [juejin, zhihu, hackerNews, lobsters, general] = await Promise.all([
    searchJuejin(query, limit),
    searchZhihuCandidates(query, limit),
    searchHackerNews(query, limit),
    searchLobstersForQuery(query, 12),
    web
      ? searchWeb(query, limit, web.provider, web.apiKey)
      : Promise.resolve([] as ResearchCandidate[]),
  ])
  return [
    ...juejin,
    ...zhihu,
    ...general,
    ...hackerNews,
    ...lobsters,
  ].filter((candidate) => !isPaperCandidate(candidate))
}

function recentDiscoveryUrls(days = 7): Set<string> {
  return new Set(
    db
      .all<{ url: string }>(
        `SELECT url FROM discovery_candidate
         WHERE created_at >= ? AND status <> 'failed'`,
        Date.now() - days * 24 * 60 * 60 * 1000,
      )
      .map((row) => canonicalizeUrl(row.url)),
  )
}

function feedPrefetch(): Promise<ResearchCandidate[]> {
  const stored = readSettings()
  const feeds = Array.from(
    new Set([...stored.discoveryFeeds, ...LONG_FORM_FEEDS]),
  )
  if (feeds.length === 0) return Promise.resolve([])
  return fetchFeedCandidates(feeds, 5)
}

/** 每日发现不再默认抓固定 RSS，只用用户自己添加的订阅。 */
function customFeedPrefetch(): Promise<ResearchCandidate[]> {
  const feeds = readSettings().discoveryFeeds
  if (feeds.length === 0) return Promise.resolve([])
  return fetchFeedCandidates(feeds, 5)
}

async function rankResearchCandidates(
  candidates: ResearchCandidate[],
  question: string,
  missing: string | undefined,
  runtime: ReturnType<typeof getRuntime>,
  negative?: NegativeSignals,
): Promise<ResearchCandidate[]> {
  const queryVector = await embedQuery(
    runtime,
    `${question}${missing ? ` ${missing}` : ''}`.trim(),
  )
  const candidateVectors = queryVector
    ? await embedTexts(
        runtime,
        candidates.map((candidate) =>
          `${candidate.title}\n${candidate.summary}`.slice(0, 4000),
        ),
      )
    : null
  return scoreCandidates(
    candidates,
    question,
    queryVector,
    candidateVectors,
    negative,
    readSettings().preferChinese,
  )
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function rollbackIngestedSource(sourceId: string): Promise<void> {
  const raw = sourceRawPath(db, sourceId)
  deleteSource(db, sourceId)
  if (raw) await fs.promises.unlink(raw).catch(() => {})
}

async function ingestResearchCandidate(
  candidate: ResearchCandidate,
  options: { longForm?: boolean; maxPassages?: number } = {},
): Promise<ResearchAddedSource> {
  // 研究场景先快速入库：抽取 + 向量 + 抽取式导读，不等完整的模型导读。
  // 个别超长网页可能抽很久，超过 90 秒就跳过，避免整轮研究被一篇拖住。
  const rawContent = candidate.rawContent
    ? cleanRawArticle(candidate.rawContent)
    : ''
  const useRawContent = Boolean(rawContent && rawContent.length >= 1000)
  const batch = await withTimeout(
    executeIngest(
      useRawContent
        ? { kind: 'text', text: rawContent!, title: candidate.title }
        : { kind: 'url', url: candidate.url },
      () => {},
      {
        quickDigest: true,
        maxPassages:
          options.maxPassages ?? (options.longForm ? 30 : 12),
      },
    ),
    240_000,
    '消化超时，已跳过这篇',
  )
  const receipt = batch.receipts[0]
  if (!receipt) throw new Error(batch.failures[0]?.message ?? '没有导入成功')

  // Tavily 直接返回了正文时，用 text 入库；把来源 URL 补回去，保证能打开原网页。
  if (useRawContent && !receipt.duplicate) {
    db.run('UPDATE source SET uri = ? WHERE id = ?', candidate.url, receipt.sourceId)
  }

  // 自动发现的资料质量门槛：太短、抽不出足够 claim 的文章直接回滚，
  // 不把垃圾内容留在库里，也不让它进入后续检索。
  if (!receipt.duplicate && receipt.claimsKept < 2) {
    await rollbackIngestedSource(receipt.sourceId)
    throw new Error('内容质量不足，已跳过')
  }

  // 自动发现只收长文：中文 2 万字或英文 2 万词。
  // 阈值看全文长度，不受 maxPassages 截断影响。
  if (options.longForm && !receipt.duplicate) {
    let stats = {
      chars: receipt.contentChars ?? 0,
      han: receipt.contentHan ?? 0,
      words: receipt.contentWords ?? 0,
    }
    if (stats.chars === 0 && stats.han === 0 && stats.words === 0) {
      const text = db
        .all<{ text: string }>('SELECT text FROM passage WHERE source_id = ?', receipt.sourceId)
        .map((row) => row.text)
        .join('\n')
      stats = longFormLength(text)
    }
    if (!isLongFormStats(stats) || receipt.passages < 5 || receipt.claimsKept < 4) {
      await rollbackIngestedSource(receipt.sourceId)
      throw new Error(
        `不是长文（中文 ${stats.chars} 字 / 英文 ${stats.words} 词 / ${receipt.passages} 段），已跳过`,
      )
    }
  }

  if (!receipt.duplicate) queueDigest(receipt.sourceId)

  // 外文资料用中文标题展示；原始标题保留在 source.meta 里，方便回溯。
  if (!receipt.duplicate && (candidate.titleZh || candidate.summaryZh)) {
    const row = db.get<{ title: string | null; meta: string | null }>(
      'SELECT title, meta FROM source WHERE id = ?',
      receipt.sourceId,
    )
    let meta: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(row?.meta ?? '{}') as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        meta = parsed as Record<string, unknown>
      }
    } catch {
      /* ignore */
    }
    meta.originalTitle = row?.title ?? receipt.title
    meta.titleZh = candidate.titleZh
    db.run(
      `UPDATE source
       SET title = ?, title_zh = ?, summary_zh = ?, translated_at = ?,
           translate_model = ?, meta = ?
       WHERE id = ?`,
      row?.title ?? receipt.title,
      candidate.titleZh ?? null,
      candidate.summaryZh ?? null,
      Date.now(),
      'research',
      JSON.stringify(meta),
      receipt.sourceId,
    )
  }

  return {
    sourceId: receipt.sourceId,
    title: candidate.titleZh || receipt.title || candidate.title,
    url: candidate.url,
    duplicate: receipt.duplicate,
  }
}

/** 关键词结果打底，再用问句向量补上同义表达；没有向量时自动退回关键词。 */
async function searchInboxWithSemantic(query: string, limit = 100): Promise<InboxItem[]> {
  const keyword = searchInbox(db, query, limit)
  // 纯关键词已经够用时不再花一次 embedding 调用。
  if (keyword.length >= 6 || query.trim().length < 2) return keyword
  try {
    const context = modelContext()
    const vector = await embedQuery(context.runtime, query)
    if (!vector) return keyword
    const semantic = semanticSourceMatches(db, vector, Math.min(limit, 8))
    return mergeSemanticSources(db, keyword, semantic, limit)
  } catch {
    return keyword
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC.health, () => ({
    ok: true,
    dbPath: dbPath(),
    fts: db.ftsAvailable,
    buildTime: (() => {
      try {
        return fs.statSync(__filename).mtime.toISOString()
      } catch {
        return ''
      }
    })(),
    settings: publicSettings(),
    providers: providerStatuses(),
    stats: graphStats(db),
    capturePort: captureServer?.port ?? CAPTURE_PORT,
    captureUrl: captureUrl(captureServer?.port ?? CAPTURE_PORT, readSettings().lanCapture),
    lanCapture: readSettings().lanCapture,
    embeddingModel: pickEmbeddingProvider(getRuntime())?.modelRef ?? null,
  }))

  ipcMain.handle(IPC.saveSettings, (_event, patch: SettingsPatch) => {
    const next = patchSettings(patch)
    if (typeof patch.lanCapture === 'boolean') {
      void restartCaptureServer()
    }
    if (patch.autoBackupEnabled === true) {
      void maybeRunAutoBackup()
    }
    return next
  })
  ipcMain.handle(IPC.saveConnection, (_event, input) => saveConnection(input))
  ipcMain.handle(IPC.deleteConnection, (_event, id: string) => deleteConnection(id))

  ipcMain.handle(IPC.ingest, (_event, input: IngestInput) => enqueueIngest(input))

  function inputFromSource(row: { uri: string; kind: string; raw_path: string }): IngestInput {
    if (row.kind === 'web') return { kind: 'url', url: row.uri }
    if (row.uri.startsWith('paste://')) {
      return { kind: 'text', text: fs.readFileSync(row.raw_path, 'utf8') }
    }
    return { kind: 'file', path: fs.existsSync(row.uri) ? row.uri : row.raw_path }
  }

  function reingestById(id: string): { jobId: string } {
    const row = db.get<{
      uri: string
      kind: string
      raw_path: string
      title: string | null
      status: string
      status_error: string | null
    }>(
      'SELECT uri, kind, raw_path, title, status, status_error FROM source WHERE id = ?',
      id,
    )
    if (!row) throw new Error('这条资源已经不存在了')

    const label = row.title || row.uri
    const previousStatus = row.status === 'processing' ? 'raw' : row.status
    // 先不删旧资源：把 URI 挪到 retry:，让新资源可以正常插入。
    // 成功后再删旧资源；失败则恢复旧资源，避免重新抽取失败就直接丢内容。
    db.run(
      `UPDATE source
       SET status = 'processing',
           status_error = '重新抽取中',
           uri = ?,
           meta = json_set(COALESCE(meta, '{}'), '$.reingestUri', ?)
       WHERE id = ?`,
      `retry:${id}`,
      row.uri,
      id,
    )

    return enqueueIngest(inputFromSource(row), label, undefined, {
      onSuccess: () => {
        deleteSource(db, id)
      },
      onFailure: () => {
        const failedNew = db.get<{ id: string }>(
          'SELECT id FROM source WHERE uri = ? AND id <> ? ORDER BY fetched_at DESC LIMIT 1',
          row.uri,
          id,
        )
        if (failedNew) deleteSource(db, failedNew.id)
        db.run(
          `UPDATE source
           SET uri = ?,
               status = ?,
               status_error = ?,
               meta = json_remove(COALESCE(meta, '{}'), '$.reingestUri')
           WHERE id = ?`,
          row.uri,
          previousStatus,
          row.status_error,
          id,
        )
      },
    })
  }

  ipcMain.handle(IPC.retrySource, (_event, id: string) => reingestById(id))

  let askSequence = 0
  ipcMain.handle(IPC.ask, (event, question: string) => {
    const seq = ++askSequence
    const sender = event.sender
    const context = modelContext()

    // 先让 invoke 返回 seq，再开始推流，避免事件早于 seq 到达被丢弃
    setImmediate(() => {
      void streamAnswer(
        question,
        {
          db,
          runtime: context.runtime,
          fastModel: context.fastModel,
          strongModel: context.strongModel,
          demoMode: context.demoMode,
        },
        (streamEvent) => {
          if (!sender.isDestroyed()) sender.send(IPC.askEvent, { seq, ...streamEvent })
        },
      ).catch((error: unknown) => {
        if (!sender.isDestroyed()) {
          sender.send(IPC.askEvent, {
            seq,
            type: 'error',
            message: error instanceof Error ? error.message : String(error),
          })
        }
      })
    })

    return seq
  })

  ipcMain.handle(
    IPC.startResearch,
    (event, question: string, _scope?: AskScope, missing?: string) => {
      const seq = ++researchSequence
      const sender = event.sender
      setImmediate(() => {
        void (async () => {
          const context = modelContext()
          const useModel =
            hasUsableConnection(context.runtime) && !context.demoMode
          try {
            await runResearch({
              question,
              missing,
              knownUrls: knownSourceUrls(),
              plan: () =>
                planResearchQueries({
                  db,
                  runtime: context.runtime,
                  modelRef: context.fastModel,
                  question,
                  missing,
                  useModel,
                }),
              search: searchResearchCandidates,
              prefetch: feedPrefetch,
              rank: (candidates) =>
                rankResearchCandidates(
                  candidates,
                  question,
                  missing,
                  context.runtime,
                  ignoreSignals(db),
                ),
              translate: (candidates) =>
                translateResearchCandidates({
                  db,
                  runtime: context.runtime,
                  modelRef: context.fastModel,
                  candidates,
                  useModel,
                }),
              select: (candidates) =>
                selectResearchCandidates({
                  db,
                  runtime: context.runtime,
                  modelRef: context.fastModel,
                  question,
                  missing,
                  candidates,
                  useModel,
                }),
              ingest: ingestResearchCandidate,
              onEvent: (payload) => {
                if (!sender.isDestroyed()) {
                  sender.send(IPC.researchEvent, { seq, ...payload })
                }
              },
            })
          } catch (error) {
            if (!sender.isDestroyed()) {
              sender.send(IPC.researchEvent, {
                seq,
                type: 'error',
                message: error instanceof Error ? error.message : String(error),
              })
            }
          }
        })()
      })
      return seq
    },
  )

  /**
   * 流式回答的共用入口：先让 invoke 返回 seq，再在下一帧开始推流，
   * 避免 ask 事件早于 seq 到达渲染进程被丢弃。
   * 只有 done 才会写入问答历史；error / 中断不会留下半条记录。
   */
  function startAnswerStream(
    sender: WebContents,
    question: string,
    scope: AskScope | undefined,
    run: (onEvent: (event: StreamEvent) => void) => Promise<void>,
  ): number {
    const seq = ++askSequence
    const emit = (event: AskEvent) => {
      if (!sender.isDestroyed()) sender.send(IPC.askEvent, event)
    }

    setImmediate(() => {
      let streamed = ''
      let claims: ClaimEvidence[] = []
      void run((streamEvent) => {
        if (streamEvent.type === 'evidence') claims = streamEvent.claims
        else if (streamEvent.type === 'delta') streamed += streamEvent.text
        else if (streamEvent.type === 'done') {
          const answer = streamEvent.answer || streamed
          const threadId = persistAnswerThread(
            question,
            scope,
            answer,
            claims,
            streamEvent.model,
          )
          emit(threadId ? { seq, ...streamEvent, threadId } : { seq, ...streamEvent })
          return
        }
        emit({ seq, ...streamEvent })
      }).catch((error: unknown) => {
        console.error('[answer-stream] failed', error)
        emit({
          seq,
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
      })
    })
    return seq
  }

  ipcMain.handle(IPC.askInScope, (event, question: string, scope?: AskScope) => {
    const sender = event.sender
    const context = askContext()
    return startAnswerStream(sender, question, scope, (onEvent) =>
      streamAnswer(question, context, onEvent, scope),
    )
  })

  ipcMain.handle(IPC.compareSources, (event, sourceIds: string[]) => {
    const sender = event.sender
    const context = askContext()
    const ids = Array.from(new Set(sourceIds.filter(Boolean)))
    if (ids.length < 2) throw new Error('至少选择 2 条资料才能对比')
    return startAnswerStream(sender, COMPARE_QUESTION, { sourceIds: ids }, (onEvent) =>
      streamAnswer(COMPARE_QUESTION, context, onEvent, { sourceIds: ids }),
    )
  })

  ipcMain.handle(IPC.dailyReadings, (_event, options?: { offset?: number }) =>
    dailyReadings(db, 3, options?.offset ?? 0),
  )
  ipcMain.handle(IPC.todayOverview, (_event, options?: { offset?: number }) =>
    todayOverview(db, options?.offset ?? 0),
  )
  ipcMain.handle(
    IPC.inbox,
    (_event, options?: { query?: string; status?: string; limit?: number }) =>
      listInbox(db, {
        query: options?.query,
        status: options?.status as SourceStatus | undefined,
        limit: options?.limit,
      }),
  )
  ipcMain.handle(IPC.searchInbox, (_event, query: string) =>
    searchInboxWithSemantic(query),
  )
  ipcMain.handle(IPC.globalSearch, async (_event, query: string) => {
    const q = query.trim()
    if (!q) return { sources: [], notes: [], threads: [] }
    return {
      sources: await searchInboxWithSemantic(q, 20),
      notes: searchNotes(db, q, 10),
      threads: searchThreads(db, q, 10),
    }
  })
  ipcMain.handle(IPC.itemDetail, (_event, id: string) => itemDetail(db, id))

  ipcMain.handle(IPC.threads, () => listThreads(db))
  ipcMain.handle(IPC.thread, (_event, id: string) => getThread(db, id))
  ipcMain.handle(IPC.deleteThread, (_event, id: string) => deleteThread(db, id))

  ipcMain.handle(
    IPC.outlineArticle,
    (
      _event,
      sourceIds: string[],
      topic: string,
      template?: import('../shared/models.js').ArticleTemplate,
    ) => {
      const context = modelContext()
      return outlineArticle(db, sourceIds, topic, {
        runtime: context.runtime,
        modelRef: context.strongModel,
        template,
      })
    },
  )

  ipcMain.handle(
    IPC.draftArticle,
    (_event, sourceIds: string[], outline: import('../shared/models.js').ArticleOutline) => {
      const context = modelContext()
      return draftArticle(db, sourceIds, outline, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
    },
  )

  ipcMain.handle(IPC.auditArticle, (_event, sourceIds: string[], markdown: string) => {
    const context = modelContext()
    return auditArticle(db, sourceIds, markdown, {
      runtime: context.runtime,
      modelRef: context.strongModel,
    })
  })

  ipcMain.handle(
    IPC.suggestTransitions,
    (
      _event,
      sourceIds: string[],
      outline: import('../shared/models.js').ArticleOutline,
      markdown: string,
    ) => {
      const context = modelContext()
      return suggestTransitions(db, sourceIds, outline, markdown, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
    },
  )

  ipcMain.handle(
    IPC.suggestHeadings,
    (
      _event,
      sourceIds: string[],
      outline: import('../shared/models.js').ArticleOutline,
      markdown: string,
    ) => {
      const context = modelContext()
      return suggestHeadings(db, sourceIds, outline, markdown, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
    },
  )

  ipcMain.handle(
    IPC.rewriteSection,
    (
      _event,
      sourceIds: string[],
      section: import('../shared/models.js').OutlineSection,
      current: string,
      mode?: import('../shared/models.js').RewriteMode,
    ) => {
      const context = modelContext()
      return rewriteSection(
        db,
        sourceIds,
        section,
        current,
        {
          runtime: context.runtime,
          modelRef: context.strongModel,
        },
        mode,
      )
    },
  )

  ipcMain.handle(
    IPC.exportDocument,
    async (
      _event,
      format: 'markdown' | 'docx' | 'pdf',
      title: string,
      markdown: string,
    ) => {
      const extension = format === 'markdown' ? 'md' : format
      const options = {
        defaultPath: title.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80) + `.${extension}`,
        filters: [
          {
            name: format === 'markdown' ? 'Markdown' : format === 'docx' ? 'Word' : 'PDF',
            extensions: [extension],
          },
        ],
      }
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return { ok: false }

      if (format === 'markdown') {
        await fs.promises.writeFile(result.filePath, markdown, 'utf8')
      } else if (format === 'docx') {
        await fs.promises.writeFile(result.filePath, await buildDocx(title, markdown))
      } else {
        const pdf = await buildPdf(title, markdown)
        await fs.promises.writeFile(result.filePath, pdf)
      }
      return { ok: true, path: result.filePath }
    },
  )
  ipcMain.handle(
    IPC.saveNote,
    (
      _event,
      input: { title: string; body: string; sourceIds?: string[]; threadId?: string },
    ) => saveNote(db, input),
  )
  ipcMain.handle(IPC.notes, () => listNotes(db))
  ipcMain.handle(
    IPC.updateNote,
    (_event, id: string, input: { title?: string; body?: string }) => updateNote(db, id, input),
  )
  ipcMain.handle(IPC.deleteNote, (_event, id: string) => deleteNote(db, id))
  ipcMain.handle(IPC.searchNotes, (_event, query: string) => searchNotes(db, query))
  ipcMain.handle(IPC.searchMaterials, (_event, query: string) =>
    searchMaterials(db, query),
  )
  ipcMain.handle(
    IPC.saveFeedback,
    (
      _event,
      targetType: 'source' | 'thread' | 'candidate',
      targetId: string,
      value: -1 | 1,
      note?: string,
    ) => {
      saveFeedback(db, targetType, targetId, value, note)
      return true
    },
  )
  ipcMain.handle(
    IPC.feedback,
    (_event, targetType: 'source' | 'thread' | 'candidate', targetId: string) =>
      getFeedback(db, targetType, targetId),
  )
  ipcMain.handle(IPC.saveJudgment, (_event, sourceId: string, text: string) =>
    saveJudgment(db, sourceId, text),
  )
  ipcMain.handle(IPC.judgments, (_event, sourceId: string) => judgmentHistory(db, sourceId))
  ipcMain.handle(IPC.sourceLinks, (_event, sourceId: string) => sourceLinks(db, sourceId))
  ipcMain.handle(
    IPC.saveReadingState,
    (
      _event,
      sourceId: string,
      passageId: string | null,
      mode: 'original' | 'zh' | 'bilingual',
    ) => {
      saveReadingState(db, sourceId, passageId, mode)
      return true
    },
  )
  ipcMain.handle(IPC.translatePassages, (_event, passageIds: string[]) => {
    const context = modelContext()
    return translatePassages({
      db,
      runtime: context.runtime,
      modelRef: context.fastModel,
      passageIds,
    })
  })
  ipcMain.handle(IPC.previewCollectionImport, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? mainWindow
    const options = {
      title: '选择书签 / Pocket / URL 列表',
      properties: ['openFile'] as Array<'openFile'>,
      filters: [
        { name: '收藏文件', extensions: ['html', 'htm', 'csv', 'txt'] },
      ],
    }
    const selected = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    const file = selected.filePaths[0]
    if (selected.canceled || !file) return null
    const stat = await fs.promises.stat(file)
    if (stat.size > 10 * 1024 * 1024) {
      throw new Error('文件太大，请拆分后再导入')
    }
    const text = await fs.promises.readFile(file, 'utf8')
    const parsed = detectAndParse(path.basename(file), text)
    return buildImportPreview(parsed.kind, parsed.items, knownSourceUrls())
  })
  ipcMain.handle(
    IPC.runCollectionImport,
    (
      _event,
      items: import('../shared/models.js').CollectionImportItem[],
      onlyUnread = false,
    ) => {
      const known = knownSourceUrls()
      const seen = new Set<string>()
      let queued = 0
      for (const item of items.slice(0, 2000)) {
        if (onlyUnread && item.status !== 'unread') continue
        const url = canonicalizeUrl(item.url)
        if (!/^https?:/i.test(url) || known.has(url) || seen.has(url)) continue
        seen.add(url)
        enqueueIngest({ kind: 'url', url }, (item.title || url).slice(0, 100))
        queued++
      }
      return { queued }
    },
  )
  ipcMain.handle(IPC.exportLibrary, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? mainWindow
    const options = {
      title: '选择 Markdown 导出位置',
      properties: ['openDirectory', 'createDirectory'] as Array<
        'openDirectory' | 'createDirectory'
      >,
    }
    const selected = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (selected.canceled || !selected.filePaths[0]) {
      return { ok: false, message: '已取消' }
    }
    try {
      const result = await exportLibraryMarkdown(db, selected.filePaths[0])
      shell.showItemInFolder(path.join(result.dir, 'index.md'))
      return {
        ok: true,
        path: result.dir,
        sources: result.sources,
        notes: result.notes,
        topics: result.topics,
      }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  })
  async function manualBackupToFile(): Promise<{ ok: boolean; path?: string; manifest?: { sources: number; rawFiles: number; dbBytes: number } }> {
    const stored = readSettings()
    const dir = stored.autoBackupDir || defaultBackupDir()
    const now = new Date()
    const stamp = `${now.toISOString().slice(0, 10)}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
    const result = await createBackup(db, kgHome(), path.join(dir, `second-brain-manual-${stamp}.zip`))
    return { ok: true, path: result.path, manifest: result.manifest }
  }

  ipcMain.handle(IPC.backupLibrary, async () => manualBackupToFile())

  ipcMain.handle(IPC.backupToAutoDir, async () => {
    const stored = readSettings()
    const dir = stored.autoBackupDir || defaultBackupDir()
    const result = await createScheduledBackup(db, kgHome(), dir)
    await pruneBackups(dir, 4)
    patchSettings({ lastAutoBackupAt: Date.now() })
    return { ok: true, path: result.path, manifest: result.manifest }
  })

  ipcMain.handle(IPC.chooseBackupDir, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? mainWindow
    const selected = window
      ? await dialog.showOpenDialog(window, { title: '选择备份目录', properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ title: '选择备份目录', properties: ['openDirectory', 'createDirectory'] })
    const dir = selected.filePaths[0]
    if (selected.canceled || !dir) return { ok: false }
    return { ok: true, path: dir }
  })

  ipcMain.handle(IPC.restoreLibrary, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? mainWindow
    const selected = window
      ? await dialog.showOpenDialog(window, {
          title: '选择备份文件',
          properties: ['openFile'] as Array<'openFile'>,
          filters: [{ name: '备份文件', extensions: ['zip'] }],
        })
      : await dialog.showOpenDialog({
          title: '选择备份文件',
          properties: ['openFile'] as Array<'openFile'>,
          filters: [{ name: '备份文件', extensions: ['zip'] }],
        })
    const file = selected.filePaths[0]
    if (selected.canceled || !file) return { ok: false }

    queuePaused = true
    try {
      await waitForJobsIdle()
      const result = await restoreBackup(db, kgHome(), file)
      db = result.db
      recoverStuckSources()
      runningJob = null
      pendingJobs = []
      lastBatch = null
      broadcastJobs()
      broadcastDiscovery()
      return { ok: true, manifest: result.manifest }
    } finally {
      queuePaused = false
      void pumpJobs()
    }
  })

  ipcMain.handle(IPC.similarSources, async () => {
    const sources = similarSourceRows(db)
    let vectors: Float32Array[] | null = null
    if (sources.length >= 2) {
      const context = modelContext()
      vectors = await embedTexts(
        context.runtime,
        sources.map((source) =>
          `${source.titleZh || source.title || ''}\n${source.summaryZh || source.summary || ''}`.slice(
            0,
            1600,
          ),
        ),
      )
    }
    return pairSimilarSources(sources, vectors)
  })
  ipcMain.handle(IPC.mergeSources, async (_event, intoId: string, fromId: string) => {
    const result = mergeSources(db, intoId, fromId)
    if (result.rawPath) await fs.promises.unlink(result.rawPath).catch(() => {})
    return { moved: result.moved }
  })
  ipcMain.handle(IPC.discoveryOverview, () =>
    discoveryOverview(db, discoveryRunning),
  )
  ipcMain.handle(IPC.runDiscovery, () => startDiscovery('manual'))
  ipcMain.handle(IPC.discoveryFeedSuggestions, () =>
    discoverFeedsFromLibrary(db, readSettings().discoveryFeeds),
  )
  ipcMain.handle(IPC.translationStatus, () => translationStats())
  ipcMain.handle(IPC.translateNow, async () => {
    const processed = await translateSources(20, true)
    return { ...translationStats(), processed }
  })
  ipcMain.handle(
    IPC.ignoreDiscoveryCandidate,
    (_event, id: string, ignored: boolean) => {
      setDiscoveryCandidateIgnored(db, id, ignored)
      broadcastDiscovery()
      return { ok: true }
    },
  )
  ipcMain.handle(
    IPC.researchTopicGap,
    (_event, conceptId: string, slot: import('../shared/models.js').CoverageSlot) => {
      if (discoveryRunning) return { started: false, message: 'AI 正在找资料，稍等' }
      const seed = gapSeedForConcept(db, conceptId, slot)
      if (!seed) return { started: false, message: '这个缺口已经被补上或主题不存在' }
      setImmediate(() => {
        void executeDiscovery('manual', seed)
      })
      return { started: true }
    },
  )
  ipcMain.handle(IPC.ingestDiscoveryCandidate, async (_event, id: string) => {
    const candidate = discoveryCandidateById(db, id)
    if (!candidate) return { ok: false, message: '这条候选已经不存在了' }
    if (candidate.status === 'ingested' && candidate.sourceId) {
      return { ok: true, sourceId: candidate.sourceId }
    }
    try {
      const added = await ingestResearchCandidate({
        id: candidate.id,
        title: candidate.title,
        url: candidate.url,
        summary: candidate.summary,
        source: candidate.source,
      })
      markDiscoveryCandidate(db, id, 'ingested', added.sourceId)
      broadcastDiscovery()
      return { ok: true, sourceId: added.sourceId }
    } catch (error) {
      markDiscoveryCandidate(db, id, 'failed')
      broadcastDiscovery()
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  })
  ipcMain.handle(IPC.topicOverview, () => topicOverview(db))
  ipcMain.handle(IPC.topicGraph, () => topicGraph(db))
  ipcMain.handle(IPC.topicMergeSuggestions, () => suggestTopicMerges(db))
  ipcMain.handle(IPC.mergeTopics, (_event, targetId: string, memberIds: string[]) =>
    mergeTopics(db, targetId, memberIds),
  )
  ipcMain.handle(IPC.conceptDetail, (_event, conceptId: string) =>
    conceptDetail(db, conceptId),
  )
  ipcMain.handle(IPC.claim, (_event, id: string) => claimById(db, id))

  ipcMain.handle(IPC.deleteResource, async (_event, id: string) => {
    return { ok: softDeleteResource(db, id) }
  })
  ipcMain.handle(IPC.deletedList, () => listDeleted(db))
  ipcMain.handle(IPC.restoreDeleted, async (_event, id: string) => {
    return { ok: restoreSource(db, id) }
  })
  ipcMain.handle(IPC.purgeDeleted, async (_event, id: string) => {
    await deleteResource(db, id)
    return { ok: true }
  })

  ipcMain.handle(IPC.regenerateDigest, async (_event, id: string) => {
    const context = modelContext()
    const ok = await upgradeLegacySource(db, id, {
      runtime: context.runtime,
      modelRef: context.fastModel,
    })
    return { ok }
  })

  ipcMain.handle(IPC.jobState, () => jobSnapshotWithBatch())

  ipcMain.handle(IPC.revealSource, (_event, id: string) => {
    const file = sourceRawPath(db, id)
    if (file) shell.showItemInFolder(file)
  })

  ipcMain.handle(IPC.openExternal, (_event, url: string) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
  })

  ipcMain.handle(
    IPC.testConnection,
    (_event, id: string, apiKey?: string, model?: string) => {
      const connection = connectionRuntime(id)
      if (!connection) {
        return { ok: false, provider: '', model: '', latencyMs: 0, message: '连接不存在' }
      }
      return testConnection(
        { ...connection, apiKey: apiKey?.trim() || connection.apiKey },
        model,
      )
    },
  )

  ipcMain.handle(IPC.listConnectionModels, (_event, id: string) => {
    const connection = connectionRuntime(id)
    if (!connection) {
      return { provider: '', models: [], source: 'catalog', note: '连接不存在' }
    }
    return listConnectionModels(connection)
  })

  ipcMain.handle(IPC.pickFile, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? mainWindow
    const result = window
      ? await dialog.showOpenDialog(window, {
          properties: ['openFile'],
          filters: [
            { name: '支持的文件', extensions: ['txt', 'md', 'markdown', 'pdf'] },
            { name: '全部文件', extensions: ['*'] },
          ],
        })
      : await dialog.showOpenDialog({ properties: ['openFile'] })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(IPC.pickFiles, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? mainWindow
    const options = {
      properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
      filters: [
        {
          name: '支持的资料',
          extensions: [
            'txt', 'md', 'markdown', 'pdf', 'docx', 'pptx', 'xlsx', 'xls', 'csv', 'tsv',
            'epub', 'html', 'htm', 'rtf', 'tex', 'srt', 'vtt', 'ass', 'ipynb', 'eml', 'zip',
            'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tiff', 'gif', 'heic',
            'mp3', 'wav', 'flac', 'm4a', 'ogg', 'mp4', 'mov', 'mkv', 'webm', 'avi',
            'js', 'ts', 'tsx', 'py', 'go', 'rs', 'java', 'sql', 'json', 'yaml', 'yml',
          ],
        },
        { name: '全部文件', extensions: ['*'] },
      ],
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  })

  ipcMain.handle(IPC.pickFolder, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? mainWindow
    const options = { properties: ['openDirectory'] as Array<'openDirectory'> }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(IPC.readClipboard, () => electronClipboard.readText())
}

async function runUiSmoke(): Promise<void> {
  await ingest(
    {
      kind: 'text',
      title: 'ui-smoke',
      text: '自注意力机制允许模型关注序列中的所有位置。因为自注意力不依赖循环结构，所以可以并行处理整个序列。位置编码用于补充顺序信息。',
    },
    { db, runtime: { connections: [] }, fastModel: 'mock', strongModel: 'mock', demoMode: true },
  )

  const inboxBatch = await ingest(
    {
      kind: 'text',
      title: 'ui-smoke-2',
      text: 'Transformer 由编码器和解码器组成，完全基于注意力机制，不使用循环结构。编码器由多层自注意力和前馈网络堆叠而成。',
    },
    { db, runtime: { connections: [] }, fastModel: 'mock', strongModel: 'mock', demoMode: true },
  )

  // 收件箱第一行需要有导读，才能验证摘要和单篇入口。
  const inboxSourceId = inboxBatch.receipts[0]?.sourceId
  const inboxHead = inboxSourceId
    ? { id: inboxSourceId }
    : db.get<{ id: string }>('SELECT id FROM source ORDER BY fetched_at DESC LIMIT 1')
  let seedClaimId = ''
  if (inboxHead) {
    const digestClaim = db.get<{ id: string }>(
      `SELECT c.id FROM claim c JOIN passage p ON p.id = c.passage_id
       WHERE p.source_id = ? ORDER BY c.salience DESC LIMIT 1`,
      inboxHead.id,
    )
    seedClaimId = digestClaim?.id ?? ''
    const digest = {
      tldr:
        '这篇资料解释了自注意力机制的核心：它让模型在处理某个位置时能关注序列中的所有其他位置，因此不依赖循环结构、可以并行计算；但也正因为没有顺序概念，必须额外注入位置编码。',
      learnings: [
        {
          text: '自注意力可以并行处理整个序列，训练效率高于循环结构。',
          claimIds: seedClaimId ? [seedClaimId] : [],
        },
      ],
      facts: [],
      opinions: [],
      limitations: ['演示数据只覆盖很短的一段原文。'],
      worthReading: 'summary_only',
      readingMinutes: 3,
      suggestedQuestions: [
        '这篇的核心结论是什么？',
        '哪些说法有原文依据？',
        '这篇和我存过的内容有什么冲突？',
      ],
    }
    db.run(
      `UPDATE source SET status = 'ready', digest = ?, digest_model = 'demo:mock',
         processed_at = ?, fetched_at = ?
       WHERE id = ?`,
      JSON.stringify(digest),
      Date.now(),
      Date.now(),
      inboxHead.id,
    )
  }

  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 880,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  const consoleErrors: string[] = []
  window.webContents.on('console-message', (...args: unknown[]) => {
    const level = args.find((arg) => typeof arg === 'number')
    const message = args.find((arg) => typeof arg === 'string' && arg.length > 0)
    if (level === 2 || level === 3) consoleErrors.push(String(message ?? ''))
  })

  await window.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
  await new Promise((resolve) => setTimeout(resolve, 1200))

  const state = (await window.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const waitFor = async (check, timeout = 20000) => {
      const started = Date.now()
      while (Date.now() - started < timeout) {
        const value = check()
        if (value) return value
        await sleep(150)
      }
      return null
    }
    const libraryNav = [...document.querySelectorAll('.nav-item')].find((el) => el.textContent?.includes('资料'))
    const settingsNav = [...document.querySelectorAll('.nav-item')].find((el) => el.textContent?.includes('设置'))
    const todayNav = [...document.querySelectorAll('.nav-item')].find((el) => el.textContent?.includes('今天'))
    todayNav?.click()
    await sleep(700)
    const todayView = Boolean(document.querySelector('.today-view'))
    const todayMode = Boolean(document.querySelector('.today-mode-switch'))
    const researchTabButton = [...document.querySelectorAll('.today-mode-switch button')].find(
      (button) => button.textContent?.trim() === '研究',
    )
    researchTabButton?.click()
    await sleep(400)
    const todayResearch = Boolean(document.querySelector('.today-research'))
    const readTabButton = [...document.querySelectorAll('.today-mode-switch button')].find(
      (button) => button.textContent?.trim() === '阅读',
    )
    readTabButton?.click()
    await sleep(500)
    const todayReadCards = document.querySelectorAll('.today-read-card').length
    document.querySelector('.today-read-card .btn-primary')?.click()
    await sleep(1000)
    const readerOpened = Boolean(document.querySelector('.item-view-reading'))
    const readerPassages = document.querySelectorAll(
      '.item-passages-reader .item-passage-text',
    ).length
    const readerChars = (
      document.querySelector('.item-passages-reader')?.textContent ?? ''
    ).trim().length
    const readerModeSwitch = Boolean(document.querySelector('.item-view-mode'))
    document.querySelector('.item-back')?.click()
    await sleep(600)
    const openLibraryTab = async (label, timeout = 5000) => {
      libraryNav?.click()
      await sleep(300)
      const tab = [...document.querySelectorAll('.library-switch button')].find(
        (button) => button.textContent?.trim().includes(label),
      )
      tab?.click()
      await sleep(400)
      await waitFor(() => Boolean(document.querySelector('.main-inner')), timeout)
    }
    const openTodayMode = async (label) => {
      todayNav?.click()
      await sleep(400)
      const button = [...document.querySelectorAll('.today-mode-switch button')].find(
        (item) => item.textContent?.trim() === label,
      )
      button?.click()
      await sleep(400)
    }
    const openThreads = async () => {
      await openTodayMode('研究')
      const card = document.querySelectorAll('.today-grid .today-card')[0]
      const link = [...(card?.querySelectorAll('.today-link') ?? [])].find(
        (item) => item.textContent?.trim() === '全部',
      )
      link?.click()
      await sleep(700)
    }
    const openNotes = async () => {
      await openTodayMode('研究')
      const card = document.querySelectorAll('.today-grid .today-card')[1]
      card?.querySelector('.today-row')?.click()
      await sleep(700)
    }
    await openLibraryTab('列表', 9000)
    await sleep(500)
    const inboxComposer = Boolean(document.querySelector('.inbox-composer'))
    const inboxSearch = Boolean(document.querySelector('.inbox-search'))
    const inboxRows = document.querySelectorAll('.inbox-row').length
    const navItems = document.querySelectorAll('.nav-item').length
    const checks = [...document.querySelectorAll('.inbox-check')]
    checks[0]?.click()
    checks[1]?.click()
    await sleep(250)
    const compareBar = Boolean(document.querySelector('.compare-bar'))
    checks[0]?.click()
    checks[1]?.click()

    // 单篇导读：打开第一行，验证导读、引用和预设问题。
    document.querySelector('.inbox-row')?.click()
    await sleep(900)
    const itemView = Boolean(document.querySelector('.item-view'))
    const digestTldr = (document.querySelector('.digest-tldr')?.textContent ?? '').trim()
    const readerModeControls = Boolean(document.querySelector('.reader-mode'))
    const itemFeedback = Boolean(document.querySelector('.item-feedback'))
    const digestLearnings = document.querySelectorAll('.digest-learning').length
    const suggestedQuestions = document.querySelectorAll('.suggested-question').length
    const firstSuggestedQuestion = (
      document.querySelector('.suggested-question')?.textContent ?? ''
    ).trim()
    document.querySelector('.suggested-question')?.click()
    await waitFor(() => Boolean(document.querySelector('.answer-done')))
    const answerQuestionShown =
      firstSuggestedQuestion.length > 0 &&
      (document.querySelector('.answer-question')?.textContent ?? '').includes(
        firstSuggestedQuestion,
      )
    const answerBody = Boolean(document.querySelector('.answer-body'))
    const answerEvidence = document.querySelectorAll('.answer-evidence').length
    const evidenceLabels = [...document.querySelectorAll('.answer-evidence-badge')]
      .map((el) => el.textContent?.trim() ?? '')
      .join(' ')
    const hasScopeLabel = /\\[本篇\\]|\\[相关\\]|\\[来源\\]|\\[对比\\]/.test(evidenceLabels)
    const answerFeedback = Boolean(document.querySelector('.answer-feedback'))
    const saveNoteExists = Boolean(document.querySelector('.save-note'))
    document.querySelector('.save-note')?.click()
    await sleep(500)
    const saveNoteSaved = (document.querySelector('.save-note')?.textContent ?? '').includes('已保存')
    const researchButtonExists = [...document.querySelectorAll('button')].some(
      (button) => button.textContent?.trim() === '深度研究',
    )

    // 从资料页直接提问：走资料页输入框的「用这段提问」。
    await openLibraryTab('列表')
    await sleep(500)
    const composerInput = document.querySelector('.inbox-input')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(composerInput, '位置编码解决了什么问题？')
    composerInput.dispatchEvent(new Event('input', { bubbles: true }))
    await sleep(250)
    const askButton = [...document.querySelectorAll('.inbox-composer-actions button')].find(
      (button) => button.textContent?.trim() === '用这段提问',
    )
    askButton?.click()
    await waitFor(() => Boolean(document.querySelector('.answer-done')))
    const inboxAnswerBody = Boolean(document.querySelector('.answer-body'))
    const inboxAnswerEvidence = document.querySelectorAll('.answer-evidence').length
    const inboxAnswerQuestion = (document.querySelector('.answer-question')?.textContent ?? '').includes(
      '位置编码解决了什么问题',
    )

    // 问答历史：每次成功的问答都应留下记录，并且能打开只读答案。
    await openThreads()
    const threadRows = document.querySelectorAll('.thread-row').length
    document.querySelector('.thread-row')?.click()
    await sleep(600)
    const threadDetail = Boolean(document.querySelector('.thread-detail'))
    const threadMessages = document.querySelectorAll('.thread-message').length
    const threadCitations = document.querySelectorAll('.thread-citation').length

    // 笔记：保存过的答案会出现在笔记列表里，展开能看到正文与引用。
    await openNotes()
    const noteRows = document.querySelectorAll('.note-row').length
    const cancelNoteEdit = [...document.querySelectorAll('.note-actions button')].find(
      (button) => button.textContent?.trim() === '取消',
    )
    cancelNoteEdit?.click()
    await sleep(300)
    const noteBody = Boolean(document.querySelector('.note-body'))
    const noteSources = Boolean(document.querySelector('.note-sources'))

    // 原文选中后新建笔记：新建的笔记应直接带着引用打开编辑。
    await openLibraryTab('列表')
    await sleep(500)
    document.querySelector('.inbox-row')?.click()
    await sleep(800)
    const expandOriginal = [...document.querySelectorAll('.item-original-actions button')].find(
      (button) => button.textContent?.includes('展开原文'),
    )
    expandOriginal?.click()
    await sleep(350)
    const firstPassage = document.querySelector('.item-passage-text')
    let quoteSelected = false
    if (firstPassage) {
      const range = document.createRange()
      range.selectNodeContents(firstPassage)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      firstPassage.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      await sleep(200)
      quoteSelected = Boolean(
        [...document.querySelectorAll('.item-original-actions button')].find(
          (button) => button.textContent?.trim() === '新建笔记',
        ),
      )
    }
    const createNoteButton = [...document.querySelectorAll('.item-original-actions button')].find(
      (button) => button.textContent?.trim() === '新建笔记',
    )
    createNoteButton?.click()
    await waitFor(() => Boolean(document.querySelector('.note-edit')))
    const newNoteEditing = Boolean(document.querySelector('.note-edit'))
    const titleInput = document.querySelector('.note-edit .ui-input')
    const newNoteTitle =
      titleInput && 'value' in titleInput ? String(titleInput.value) : ''
    const bodyInput = document.querySelector('.note-edit textarea')
    const newNoteBody =
      bodyInput && 'value' in bodyInput ? String(bodyInput.value) : ''
    const newNoteMerged =
      newNoteEditing && newNoteTitle.length > 0 && newNoteBody.includes('>') && newNoteBody.includes('——')

    await openLibraryTab('列表')
    await sleep(400)
    const health = await window.kg.health()
    await window.kg.ingest({ kind: 'text', text: '后台队列验证一：这段文字用来检查任务面板。' })
    await window.kg.ingest({ kind: 'text', text: '后台队列验证二：处理期间仍然可以继续导入。' })
    await sleep(2600)
    const jobRows = document.querySelectorAll('.job-row').length

    // 写作页：正文可直接编辑，并且修改会自动存到本机草稿。
    localStorage.setItem('kg.writePreview', '1')
    const smokeChecks = [...document.querySelectorAll('.inbox-check')]
    smokeChecks[0]?.click()
    smokeChecks[1]?.click()
    await sleep(300)
    const writeButton = [...document.querySelectorAll('.compare-bar button')].find(
      (button) => button.textContent?.trim() === '写成文章',
    )
    writeButton?.click()
    await sleep(700)
    const writeEditorExists = Boolean(document.querySelector('.write-markdown'))
    const materialsButton = [...document.querySelectorAll('.write-draft-actions button')].some(
      (button) => button.textContent?.trim() === '素材',
    )
    const editButton = [...document.querySelectorAll('.write-draft-actions button')].find(
      (button) => button.textContent?.trim() === '编辑正文',
    )
    editButton?.click()
    await sleep(300)
    const editorInput = document.querySelector('.write-editor-input')
    let writeEditorSaved = false
    if (editorInput && 'value' in editorInput) {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value',
      )?.set
      if (setter) {
        setter.call(editorInput, String(editorInput.value) + '\\n\\nUI 编辑验证')
        editorInput.dispatchEvent(new Event('input', { bubbles: true }))
        await sleep(700)
        const savedKeys = Object.keys(localStorage).filter((key) =>
          key.startsWith('kg.writeDraft:'),
        )
        writeEditorSaved = savedKeys.some((key) => {
          try {
            const saved = JSON.parse(localStorage.getItem(key) ?? '')
            return String(saved?.draft?.markdown ?? '').includes('UI 编辑验证')
          } catch {
            return false
          }
        })
      }
    }
    const finishButton = [...document.querySelectorAll('.write-draft-actions button')].find(
      (button) => button.textContent?.trim() === '完成编辑',
    )
    finishButton?.click()
    await sleep(250)
    const writeEditorPreviewBack = Boolean(document.querySelector('.write-markdown'))
    localStorage.removeItem('kg.writePreview')

    // 主题总览：自动归纳的主题、覆盖度和详情。
    await openLibraryTab('主题')
    await waitFor(() => document.querySelectorAll('.topic-card').length > 0, 8000)
    const topicCards = document.querySelectorAll('.topic-card').length
    const graphButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '关系图',
    )
    graphButton?.click()
    await waitFor(() => Boolean(document.querySelector('.topic-graph')), 5000)
    const topicGraphVisible = Boolean(document.querySelector('.topic-graph'))
    const listButton = [...document.querySelectorAll('.topics-view .page-head button')]
      .filter((button) => button.textContent?.trim() === '列表')
      .pop()
    listButton?.click()
    await sleep(300)
    document.querySelector('.topic-card')?.click()
    await waitFor(() => Boolean(document.querySelector('.topic-detail')), 5000)
    const topicDetail = Boolean(document.querySelector('.topic-detail'))
    const topicSources = document.querySelectorAll('.topic-source').length
    const topicClaims = document.querySelectorAll('.topic-claim').length
    const topicGapActions = document.querySelectorAll('.topic-slot-action').length

    // 相似主题：先返回列表，再走一遍「合并 → 确认合并」。
    const backTopics = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '返回主题',
    )
    backTopics?.click()
    await sleep(300)
    const mergeButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '合并相似主题',
    )
    mergeButton?.click()
    await waitFor(() => Boolean(document.querySelector('.topic-merge-panel')))
    const mergePanel = Boolean(document.querySelector('.topic-merge-panel'))
    const mergeRows = document.querySelectorAll('.topic-merge-row').length
    const firstMergeRow = document.querySelector('.topic-merge-row')
    const startMerge = firstMergeRow
      ? [...firstMergeRow.querySelectorAll('button')].find(
          (button) => button.textContent?.trim() === '合并',
        )
      : null
    startMerge?.click()
    await sleep(250)
    const confirmMerge = firstMergeRow
      ? [...firstMergeRow.querySelectorAll('button')].find(
          (button) => button.textContent?.trim() === '确认合并',
        )
      : null
    confirmMerge?.click()
    await waitFor(() =>
      (document.querySelector('.inbox-notice')?.textContent ?? '').includes('并入'),
    )
    const mergeDone = (document.querySelector('.inbox-notice')?.textContent ?? '').includes(
      '并入',
    )
    const topicsAfterMerge = document.querySelectorAll('.topic-card').length

    // 从主题详情直接带着资料进写作页，主题名应预填。
    const firstTopicName =
      document.querySelector('.topic-card-name')?.textContent?.trim() ?? ''
    localStorage.setItem('kg.writePreview', '1')
    document.querySelector('.topic-card')?.click()
    await waitFor(() => Boolean(document.querySelector('.topic-detail')))
    const writeFromTopic = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '用这些资料写文章',
    )
    writeFromTopic?.click()
    await waitFor(() => Boolean(document.querySelector('.write-view')))
    const topicWriteLaunched = Boolean(document.querySelector('.write-view'))
    const topicInput = document.querySelector('.write-topic .ui-input')
    const topicWritePrefilled =
      topicWriteLaunched &&
      firstTopicName.length > 0 &&
      Boolean(topicInput && 'value' in topicInput && String(topicInput.value).includes(firstTopicName))
    localStorage.removeItem('kg.writePreview')

    // 发现页：即使还没运行过，也应能打开并显示空状态。
    await openLibraryTab('发现')
    await sleep(600)
    const discoveryView = Boolean(document.querySelector('.discovery-view'))
    const discoveryStatus = Boolean(document.querySelector('.discovery-status'))
    const discoveryEmpty = (document.querySelector('.discovery-view')?.textContent ?? '').includes(
      '还没有发现记录',
    )
    settingsNav?.click()
    await sleep(700)
    const feedDiscoveryButton = [...document.querySelectorAll('button')].some(
      (button) => button.textContent?.trim() === '从已存网站自动发现',
    )
    const translateToggle = (document.body.textContent ?? '').includes('外文自动翻译')
    const exportMarkdownButton = [...document.querySelectorAll('button')].some(
      (button) => button.textContent?.trim() === '导出全部为 Markdown',
    )
    const similarSourcesButton = [...document.querySelectorAll('button')].some(
      (button) => button.textContent?.trim() === '检查相似来源',
    )
    const importButton = [...document.querySelectorAll('button')].some(
      (button) => button.textContent?.trim() === '导入已有收藏',
    )
    const autoResearchToggle = (document.body.textContent ?? '').includes(
      '证据不足自动补资料',
    )

    return {
      rootChildren: document.getElementById('root')?.childElementCount ?? 0,
      navItems,
      todayView,
      todayMode,
      todayResearch,
      todayReadCards,
      readerOpened,
      readerPassages,
      readerChars,
      readerModeSwitch,
      hasApi: typeof window.kg.ingest === 'function',
      fts: health.fts,
      sources: health.stats.sources,
      inboxComposer,
      inboxSearch,
      inboxRows,
      compareBar,
      itemView,
      digestTldr,
      readerModeControls,
      itemFeedback,
      digestLearnings,
      suggestedQuestions,
      answerQuestionShown,
      answerBody,
      answerEvidence,
      evidenceLabels,
      hasScopeLabel,
      answerFeedback,
      saveNoteExists,
      saveNoteSaved,
      researchButtonExists,
      inboxAnswerBody,
      inboxAnswerEvidence,
      inboxAnswerQuestion,
      threadRows,
      threadDetail,
      threadMessages,
      threadCitations,
      noteRows,
      noteBody,
      noteSources,
      quoteSelected,
      newNoteEditing,
      newNoteMerged,
      jobRows,
      writeEditorExists,
      materialsButton,
      writeEditorSaved,
      writeEditorPreviewBack,
      topicCards,
      topicGraphVisible,
      topicDetail,
      topicSources,
      topicClaims,
      topicGapActions,
      mergePanel,
      mergeRows,
      mergeDone,
      topicsAfterMerge,
      topicWriteLaunched,
      topicWritePrefilled,
      discoveryView,
      discoveryStatus,
      discoveryEmpty,
      feedDiscoveryButton,
      translateToggle,
      similarSourcesButton,
      exportMarkdownButton,
      importButton,
      autoResearchToggle,
    }
  })()`).catch((error: unknown) => {
    process.stdout.write(
      `UI_SMOKE_DEBUG ${String(error)}\nCONSOLE ${consoleErrors.join(' | ')}\n`,
    )
    throw error
  })) as {
    rootChildren: number
    navItems: number
    todayView: boolean
    todayMode: boolean
    todayResearch: boolean
    todayReadCards: number
    readerOpened: boolean
    readerPassages: number
    readerChars: number
    readerModeSwitch: boolean
    hasApi: boolean
    fts: boolean
    sources: number
    inboxComposer: boolean
    inboxSearch: boolean
    inboxRows: number
    compareBar: boolean
    itemView: boolean
    digestTldr: string
    readerModeControls: boolean
    itemFeedback: boolean
    digestLearnings: number
    suggestedQuestions: number
    answerQuestionShown: boolean
    answerBody: boolean
    answerEvidence: number
    evidenceLabels: string
    hasScopeLabel: boolean
    answerFeedback: boolean
    saveNoteExists: boolean
    saveNoteSaved: boolean
    researchButtonExists: boolean
    inboxAnswerBody: boolean
    inboxAnswerEvidence: number
    inboxAnswerQuestion: boolean
    threadRows: number
    threadDetail: boolean
    threadMessages: number
    threadCitations: number
    noteRows: number
    noteBody: boolean
    noteSources: boolean
    quoteSelected: boolean
    newNoteEditing: boolean
    newNoteMerged: boolean
    jobRows: number
    writeEditorExists: boolean
    materialsButton: boolean
    writeEditorSaved: boolean
    writeEditorPreviewBack: boolean
    topicCards: number
    topicGraphVisible: boolean
    topicDetail: boolean
    topicSources: number
    topicClaims: number
    topicGapActions: number
    mergePanel: boolean
    mergeRows: number
    mergeDone: boolean
    topicsAfterMerge: number
    topicWriteLaunched: boolean
    topicWritePrefilled: boolean
    discoveryView: boolean
    discoveryStatus: boolean
    discoveryEmpty: boolean
    feedDiscoveryButton: boolean
    translateToggle: boolean
    similarSourcesButton: boolean
    exportMarkdownButton: boolean
    importButton: boolean
    autoResearchToggle: boolean
  }

  const report = {
    ok:
      state.rootChildren > 0 &&
      state.navItems === 3 &&
      state.todayView &&
      state.todayMode &&
      state.todayResearch &&
      state.todayReadCards > 0 &&
      state.readerOpened &&
      state.readerPassages > 0 &&
      state.readerChars > 40 &&
      state.readerModeSwitch &&
      state.inboxComposer &&
      state.inboxSearch &&
      state.inboxRows > 0 &&
      state.compareBar &&
      state.itemView &&
      state.digestTldr.length > 0 &&
      state.readerModeControls &&
      state.itemFeedback &&
      state.digestLearnings >= 1 &&
      state.suggestedQuestions >= 1 &&
      state.answerQuestionShown &&
      state.answerBody &&
      state.answerEvidence >= 1 &&
      state.hasScopeLabel &&
      state.answerFeedback &&
      state.saveNoteExists &&
      state.saveNoteSaved &&
      state.researchButtonExists &&
      state.inboxAnswerBody &&
      state.inboxAnswerEvidence >= 1 &&
      state.inboxAnswerQuestion &&
      state.threadRows >= 1 &&
      state.threadDetail &&
      state.threadMessages >= 2 &&
      state.threadCitations >= 1 &&
      state.noteRows >= 1 &&
      state.noteBody &&
      state.noteSources &&
      state.quoteSelected &&
      state.newNoteEditing &&
      state.newNoteMerged &&
      state.jobRows > 0 &&
      state.writeEditorExists &&
      state.materialsButton &&
      state.writeEditorSaved &&
      state.writeEditorPreviewBack &&
      state.topicCards > 0 &&
      state.topicGraphVisible &&
      state.topicDetail &&
      state.topicSources > 0 &&
      state.topicClaims > 0 &&
      state.topicGapActions > 0 &&
      state.mergePanel &&
      state.mergeRows > 0 &&
      state.mergeDone &&
      state.topicsAfterMerge < state.topicCards &&
      state.topicWriteLaunched &&
      state.topicWritePrefilled &&
      state.discoveryView &&
      state.discoveryStatus &&
      state.discoveryEmpty &&
      state.feedDiscoveryButton &&
      state.translateToggle &&
      state.similarSourcesButton &&
      state.exportMarkdownButton &&
      state.importButton &&
      state.autoResearchToggle,
    consoleErrors,
    state,
  }
  process.stdout.write(`UI_SMOKE_RESULT ${JSON.stringify(report)}\n`)
  window.destroy()
}

async function runWeeklySmoke(): Promise<void> {
  if (!process.env.KG_HOME?.trim()) {
    throw new Error('weekly-smoke 必须在 KG_HOME 指向临时目录时运行')
  }
  const context = modelContext()
  const result = await runWeeklyBrief(db, {
    runtime: context.runtime,
    modelRef: context.strongModel,
  })
  process.stdout.write(
    `WEEKLY_SMOKE_RESULT ${JSON.stringify({
      ok: Boolean(result && result.markdown.length > 200),
      noteId: result?.noteId ?? null,
      title: result?.title ?? null,
      sources: result?.sources ?? 0,
      chars: result?.markdown.length ?? 0,
    })}\n`,
  )
}

async function runCleanZhihuSources(): Promise<void> {
  const rows = db.all<{
    id: string
    title: string | null
    uri: string
    raw_path: string | null
  }>(
    `SELECT id, title, uri, raw_path FROM source
     WHERE uri LIKE '%zhihu.com%' AND raw_path IS NOT NULL
     ORDER BY fetched_at DESC`,
  )
  for (const row of rows) {
    if (!row.raw_path) continue
    const original = await fs.promises.readFile(row.raw_path, 'utf8').catch(() => '')
    const cleaned = cleanRawArticle(original)
    if (!cleaned || cleaned === original || cleaned.length < 1000) {
      process.stdout.write(`CLEAN_ZHIHU_SKIP ${row.title ?? row.id}\n`)
      continue
    }
    const batch = await executeIngest(
      { kind: 'text', text: cleaned, title: row.title ?? '知乎文章' },
      () => {},
      { quickDigest: true, maxPassages: 40 },
    )
    const receipt = batch.receipts[0]
    if (!receipt) {
      process.stdout.write(`CLEAN_ZHIHU_FAIL ${row.title ?? row.id}\n`)
      continue
    }
    db.run('UPDATE source SET uri = ? WHERE id = ?', row.uri, receipt.sourceId)
    deleteSource(db, row.id)
    await fs.promises.unlink(row.raw_path).catch(() => {})
    queueDigest(receipt.sourceId)
    process.stdout.write(
      `CLEAN_ZHIHU_OK ${JSON.stringify({
        title: row.title,
        before: original.length,
        after: cleaned.length,
        sourceId: receipt.sourceId,
      })}\n`,
    )
  }
}

async function runDiscoverySmoke(): Promise<void> {
  if (!process.env.KG_HOME?.trim()) {
    throw new Error('discovery-smoke 必须在 KG_HOME 指向临时目录时运行')
  }
  const forcedQuestion = process.env.KG_DISCOVERY_SEED?.trim()
  const forcedSeed = forcedQuestion
    ? {
        key: `manual:${Date.now()}`,
        kind: 'interest' as const,
        question: forcedQuestion,
        reason: '手动测试',
      }
    : undefined
  const seed = forcedSeed ?? discoverySeeds(db)[0] ?? null
  await executeDiscovery('manual', forcedSeed)
  const overview = discoveryOverview(db, false)
  const latest = overview.runs[0] ?? null
  process.stdout.write(
    `DISCOVERY_SMOKE_RESULT ${JSON.stringify({
      ok: Boolean(seed && latest),
      seed: seed?.reason ?? null,
      runId: latest?.id ?? null,
      queries: latest?.queries ?? [],
      candidates: latest?.candidateCount ?? 0,
      ingested: latest?.ingestedCount ?? 0,
      failed: latest?.failedCount ?? 0,
      pool: overview.candidates.filter((item) => item.status === 'candidate').length,
      elapsedMs: latest?.elapsedMs ?? 0,
    })}\n`,
  )
}

async function runResearchSmoke(): Promise<void> {
  if (!process.env.KG_HOME?.trim()) {
    throw new Error('research-smoke 必须在 KG_HOME 指向临时目录时运行')
  }
  const context = modelContext()
  const useModel = hasUsableConnection(context.runtime) && !context.demoMode
  const events: Array<{ type: string; message?: string }> = []
  const observedQueries: string[] = []
  const observedCandidates: Array<{ title: string; source: string; reason?: string }> = []
  const question =
    process.env.KG_RESEARCH_QUESTION?.trim() || '自注意力为什么可以并行训练？'
  const result = await runResearch({
    question,
    knownUrls: knownSourceUrls(),
    plan: () =>
      planResearchQueries({
        db,
        runtime: context.runtime,
        modelRef: context.fastModel,
        question,
        useModel,
      }),
    search: searchResearchCandidates,
    rank: (candidates) =>
      rankResearchCandidates(
        candidates,
        question,
        undefined,
        context.runtime,
        ignoreSignals(db),
      ),
    translate: (candidates) =>
      translateResearchCandidates({
        db,
        runtime: context.runtime,
        modelRef: context.fastModel,
        candidates,
        useModel,
      }),
    select: (candidates) =>
      selectResearchCandidates({
        db,
        runtime: context.runtime,
        modelRef: context.fastModel,
        question,
        candidates,
        useModel,
      }),
    ingest: async (candidate) => {
      const batch = await executeIngest(
        { kind: 'url', url: candidate.url },
        (event) => {
          if (event.message) events.push({ type: 'ingest-progress', message: event.message })
        },
        { quickDigest: true, maxPassages: 12 },
      )
      const receipt = batch.receipts[0]
      if (!receipt) throw new Error(batch.failures[0]?.message ?? '没有导入成功')
      return {
        sourceId: receipt.sourceId,
        title: receipt.title || candidate.title,
        url: candidate.url,
        duplicate: receipt.duplicate,
      }
    },
    onEvent: (event) => {
      events.push({ type: event.type, message: event.message })
      if (event.type === 'queries') observedQueries.push(...(event.queries ?? []))
      if (event.type === 'selected') {
        observedCandidates.push(
          ...(event.candidates ?? []).map((candidate) => ({
            title: candidate.title,
            source: candidate.source,
            reason: candidate.reason,
          })),
        )
      }
      if (event.message) console.log('[research]', event.message)
    },
  })

  process.stdout.write(
    `RESEARCH_SMOKE_RESULT ${JSON.stringify({
      ok: result.added.length > 0,
      question,
      queries: observedQueries,
      candidates: observedCandidates,
      added: result.added.map((item) => ({
        title: item.title,
        url: item.url,
        duplicate: item.duplicate ?? false,
      })),
      skipped: result.skipped,
      failed: result.failed,
      elapsedMs: result.elapsedMs,
      useModel,
    })}\n`,
  )
}

async function runExportSmoke(): Promise<void> {
  const markdown = '# 导出测试\n\n这是一段正文。\n\n## 小节\n\n- 要点一\n- 要点二\n\n更多内容。'
  const docx = await buildDocx('导出测试', markdown)
  const html = await buildExportHtml('导出测试', markdown)
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    const pdf = await window.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 },
    })
    process.stdout.write(
      `EXPORT_SMOKE_RESULT ${JSON.stringify({
        ok: docx.byteLength > 500 && pdf.byteLength > 1000,
        docxBytes: docx.byteLength,
        pdfBytes: pdf.byteLength,
        htmlChars: html.length,
      })}\n`,
    )
  } finally {
    window.destroy()
  }
}

async function runWritingSmoke(): Promise<void> {
  const rows = db.all<{ id: string; title: string | null }>(
    `SELECT id, title FROM source WHERE status = 'ready' ORDER BY fetched_at DESC LIMIT 2`,
  )
  if (rows.length < 2) throw new Error('至少需要 2 条已消化资料')
  const ids = rows.map((row) => row.id)
  const context = modelContext()
  const options = { runtime: context.runtime, modelRef: context.strongModel }
  const outline = await outlineArticle(db, ids, '这些资料共同说明了什么', options).catch(
    (error) => {
      throw new Error(`大纲生成失败：${error instanceof Error ? error.message : String(error)}`)
    },
  )
  const draft = await draftArticle(db, ids, outline, options).catch((error) => {
    throw new Error(`正文生成失败：${error instanceof Error ? error.message : String(error)}`)
  })
  const audit = await auditArticle(db, ids, draft.markdown, options)
  process.stdout.write(
    `WRITING_SMOKE_RESULT ${JSON.stringify({
      ok: outline.sections.length > 0 && draft.markdown.length > 200 && draft.claims.length > 0,
      title: outline.title,
      sections: outline.sections.length,
      points: outline.sections.reduce((total, section) => total + section.points.length, 0),
      markdownChars: draft.markdown.length,
      citations: (draft.markdown.match(/\[claim:[^\]]+\]/g) ?? []).length,
      evidence: draft.claims.length,
      auditIssues: audit.issues.length,
      auditSummary: audit.summary.slice(0, 120),
    })}\n`,
  )
}

async function runVideoSmoke(): Promise<void> {
  const url = process.env.KG_VIDEO_URL?.trim() || 'https://www.bilibili.com/video/BV1GJ411x7h7'
  const doc = await parseVideoUrl(url, {
    fetchHtml: renderPage,
    fetchMedia,
    asr: asrConfig(),
  })
  const chars = doc.blocks.reduce((total, block) => total + block.text.length, 0)
  process.stdout.write(
    `VIDEO_SMOKE_RESULT ${JSON.stringify({
      ok: doc.blocks.length > 0 && chars > 50,
      title: doc.title,
      blocks: doc.blocks.length,
      chars,
      meta: doc.meta,
    })}\n`,
  )
}

async function runExtractSmoke(): Promise<void> {
  const context = modelContext()
  const row = db.get<{ text: string; source_id: string }>(
    `SELECT text, source_id FROM passage ORDER BY length(text) DESC LIMIT 1`,
  )
  if (!row) throw new Error('数据库里还没有可测试的片段')
  const source = db.get<{ title: string | null }>(
    'SELECT title FROM source WHERE id = ?',
    row.source_id,
  )
  const result = await extractPassage({
    db,
    runtime: context.runtime,
    modelRef: context.fastModel,
    mock: context.demoMode,
    title: source?.title ?? '',
    passage: {
      seq: 0,
      text: row.text,
      searchText: '',
      charStart: 0,
      charEnd: row.text.length,
      startMs: null,
      endMs: null,
      page: null,
      modality: 'text',
      sectionPath: [],
      tokenCount: 0,
    },
  })
  process.stdout.write(
    `EXTRACT_SMOKE_RESULT ${JSON.stringify({
      ok: result.claims.length > 0,
      claims: result.claims.length,
      dropped: result.dropped,
      chars: row.text.length,
      sample: result.claims[0]?.text.slice(0, 100) ?? '',
    })}\n`,
  )
}

async function runEmbeddingSmoke(): Promise<void> {
  const runtime = getRuntime()
  const provider = pickEmbeddingProvider(runtime)
  const vector = await embedQuery(runtime, '自注意力机制需要位置编码')
  process.stdout.write(
    `EMBEDDING_SMOKE_RESULT ${JSON.stringify({
      ok: Boolean(vector),
      dimension: vector?.length ?? 0,
      provider: provider?.modelRef ?? null,
    })}\n`,
  )
}

async function runCaptureSmoke(): Promise<void> {
  if (!process.env.KG_HOME?.trim()) {
    throw new Error('capture-smoke 必须在 KG_HOME 指向临时目录时运行')
  }

  const article = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(
      [
        '<!doctype html><html><head><title>采集测试文章</title></head><body><article>',
        '<h1>采集测试文章</h1>',
        '<p>这是一段用于验证浏览器扩展采集链路的正文内容。浏览器扩展把当前页面的链接发给本机服务，应用在后台抓取正文、切分片段、建立索引。</p>',
        '<p>第二段：采集后应当进入收件箱，并且原文可以被检索到。即使模型暂时不可用，原文和标题也必须保留下来，不能因为处理失败就丢掉。</p>',
        '<p>第三段：这段文字刻意写长一些，避免正文提取器把页面判定为内容过短。采集链路需要验证 HTTP 服务、后台队列、网页渲染、正文提取和数据库写入。</p>',
        '</article></body></html>',
      ].join(''),
    )
  })
  await new Promise<void>((resolve) => article.listen(0, '127.0.0.1', () => resolve()))
  const articlePort = (article.address() as { port: number }).port
  const url = `http://127.0.0.1:${articlePort}/article`

  const server = await startCaptureServer({
    port: 0,
    onCapture: (request) => {
      if (request.kind === 'url') {
        enqueueIngest({ kind: 'url', url: request.url }, request.title || request.url)
      }
    },
  })

  const response = await fetch(`http://127.0.0.1:${server.port}/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, title: '采集测试文章' }),
  })

  const deadUntil = Date.now() + 30_000
  let row: { id: string; status: string; passages: number; claims: number } | null = null
  while (Date.now() < deadUntil) {
    row = db.get<{ id: string; status: string; passages: number; claims: number }>(
      `SELECT s.id, s.status,
         (SELECT COUNT(*) FROM passage p WHERE p.source_id = s.id) AS passages,
         (SELECT COUNT(*) FROM claim c JOIN passage p ON p.id = c.passage_id WHERE p.source_id = s.id) AS claims
       FROM source s WHERE s.uri = ?`,
      url,
    ) ?? null
    if (row && row.passages > 0) break
    await new Promise((resolve) => setTimeout(resolve, 300))
  }

  process.stdout.write(
    `CAPTURE_SMOKE_RESULT ${JSON.stringify({
      ok: response.ok && Boolean(row && row.passages > 0),
      httpStatus: response.status,
      source: row,
      jobs: jobSnapshot().finished.map((job) => ({
        label: job.label,
        status: job.status,
        error: job.error,
      })),
    })}\n`,
  )
  await server.close()
  article.close()
}

async function runLiveSmoke(): Promise<void> {
  if (!process.env.KG_HOME?.trim()) {
    throw new Error('live-smoke 必须在 KG_HOME 指向临时目录时运行，避免写入真实数据库')
  }
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 880,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  const consoleErrors: string[] = []
  window.webContents.on('console-message', (...args: unknown[]) => {
    const level = args.find((arg) => typeof arg === 'number')
    const message = args.find((arg) => typeof arg === 'string' && arg.length > 0)
    if (level === 2 || level === 3) consoleErrors.push(String(message ?? ''))
  })

  await window.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
  await new Promise((resolve) => setTimeout(resolve, 1500))

  const state = (await window.webContents.executeJavaScript(`(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const waitFor = async (check, timeout = 120000) => {
      const started = Date.now()
      while (Date.now() - started < timeout) {
        const value = check()
        if (value) return value
        await sleep(250)
      }
      return null
    }

    const libraryNav = [...document.querySelectorAll('.nav-item')].find((el) => el.textContent?.includes('资料'))
    libraryNav?.click()
    await sleep(500)
    const listTab = [...document.querySelectorAll('.library-switch button')].find(
      (button) => button.textContent?.trim() === '列表',
    )
    listTab?.click()
    await sleep(1000)
    const inboxRows = document.querySelectorAll('.inbox-row').length
    const readyRows = [...document.querySelectorAll('.inbox-status')].filter((el) =>
      el.textContent?.includes('可读'),
    ).length

    document.querySelector('.inbox-row')?.click()
    await sleep(1200)
    const itemView = Boolean(document.querySelector('.item-view'))
    const itemTitle = (document.querySelector('.item-title')?.textContent ?? '').trim()
    const digestTldr = (document.querySelector('.digest-tldr')?.textContent ?? '').trim()
    const readerModeControls = Boolean(document.querySelector('.reader-mode'))
    const itemFeedback = Boolean(document.querySelector('.item-feedback'))
    const digestLearnings = document.querySelectorAll('.digest-learning').length
    const digestFacts = document.querySelectorAll('.digest-fact').length

    const suggestedQuestion = (document.querySelector('.suggested-question')?.textContent ?? '').trim()
    document.querySelector('.suggested-question')?.click()
    const streamingDone = await waitFor(() => document.querySelector('.answer-done'))
    const answerQuestion = (document.querySelector('.answer-question')?.textContent ?? '').trim()
    const answerBody = (document.querySelector('.answer-body')?.textContent ?? '').trim()
    const answerEvidence = document.querySelectorAll('.answer-evidence').length
    const evidenceLabels = [...document.querySelectorAll('.answer-evidence-badge')]
      .map((el) => el.textContent?.trim() ?? '')
      .join(' ')
    const hasScopeLabel = /\\[本篇\\]|\\[相关\\]|\\[来源\\]|\\[对比\\]/.test(evidenceLabels)

    document.querySelector('.save-note')?.click()
    await sleep(1200)
    const saveNoteSaved = (document.querySelector('.save-note')?.textContent ?? '').includes('已保存')
    const researchButtonExists = [...document.querySelectorAll('button')].some(
      (button) => button.textContent?.trim() === '深度研究',
    )

    // 返回单篇，再回收件箱搜索
    document.querySelector('.answer-back')?.click()
    await sleep(800)
    document.querySelector('.item-back')?.click()
    await sleep(800)
    const search = document.querySelector('.inbox-search')
    if (search) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(search, '免税')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await sleep(1200)
    const searchRows = document.querySelectorAll('.inbox-row').length

    // 清空搜索后多选对比
    if (search) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(search, '')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await sleep(1200)
    const checks = [...document.querySelectorAll('.inbox-check')]
    checks[0]?.click()
    checks[1]?.click()
    await sleep(300)
    const compareBar = Boolean(document.querySelector('.compare-bar'))
    const compareButton = [...document.querySelectorAll('.compare-bar button')].find((b) =>
      b.textContent?.includes('对比'),
    )
    compareButton?.click()
    const compareDone = await waitFor(() => document.querySelector('.answer-done'))
    const compareEvidence = document.querySelectorAll('.answer-evidence').length
    const compareBody = (document.querySelector('.answer-body')?.textContent ?? '').trim()

    // 问答历史
    const todayNav2 = [...document.querySelectorAll('.nav-item')].find((el) => el.textContent?.includes('今天'))
    todayNav2?.click()
    await sleep(400)
    const researchButton = [...document.querySelectorAll('.today-mode-switch button')].find(
      (item) => item.textContent?.trim() === '研究',
    )
    researchButton?.click()
    await sleep(500)
    document.querySelectorAll('.today-grid .today-card')[0]
      ?.querySelector('.today-link')
      ?.click()
    await sleep(900)
    const threadRows = document.querySelectorAll('.thread-row').length

    todayNav2?.click()
    await sleep(400)
    const researchButton2 = [...document.querySelectorAll('.today-mode-switch button')].find(
      (item) => item.textContent?.trim() === '研究',
    )
    researchButton2?.click()
    await sleep(500)
    document.querySelectorAll('.today-grid .today-card')[1]
      ?.querySelector('.today-row')
      ?.click()
    await sleep(900)
    const noteRows = document.querySelectorAll('.note-row').length
    const cancelNoteEdit = [...document.querySelectorAll('.note-actions button')].find(
      (button) => button.textContent?.trim() === '取消',
    )
    cancelNoteEdit?.click()
    await sleep(300)
    const noteBody = Boolean(document.querySelector('.note-body'))

    return {
      inboxRows,
      readyRows,
      itemView,
      itemTitle,
      digestTldr,
      readerModeControls,
      itemFeedback,
      digestLearnings,
      digestFacts,
      streamingDone: Boolean(streamingDone),
      answerQuestion,
      answerBodyLength: answerBody.length,
      answerBody,
      answerEvidence,
      hasScopeLabel,
      saveNoteSaved,
      searchRows,
      compareBar,
      compareDone: Boolean(compareDone),
      compareEvidence,
      compareBody: compareBody.slice(0, 200),
      threadRows,
      noteRows,
      noteBody,
    }
  })()`))

  const report = {
    ok:
      consoleErrors.length === 0 &&
      state.inboxRows > 0 &&
      state.readyRows > 0 &&
      state.itemView &&
      state.digestTldr.length > 20 &&
      state.digestLearnings > 0 &&
      state.streamingDone &&
      state.answerBodyLength > 20 &&
      state.answerEvidence > 0 &&
      state.hasScopeLabel &&
      state.saveNoteSaved &&
      state.compareBar &&
      state.compareDone &&
      state.compareEvidence > 0 &&
      state.threadRows > 0 &&
      state.noteRows > 0,
    consoleErrors,
    state,
  }
  process.stdout.write(`LIVE_SMOKE_RESULT ${JSON.stringify(report)}\n`)
  window.destroy()
}

async function runScreenshots(): Promise<void> {
  patchSettings({ demoMode: true })
  saveConnection({
    name: 'opencode-go',
    provider: 'opencode-go',
    apiKey: 'sk-demo',
    models: ['deepseek-v4.1-flash'],
  })
  saveConnection({
    name: 'backup',
    provider: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-demo',
    models: ['deepseek-v4.1-flash', 'custom-model'],
  })
  const outDir = path.join(process.cwd(), 'shots')
  fs.mkdirSync(outDir, { recursive: true })

  const samples = [
    {
      title: '自注意力机制入门',
      text: `# 自注意力机制

自注意力机制允许模型在处理序列中每个位置时关注序列中的所有其他位置。

因为自注意力不依赖循环结构，所以它可以并行处理整个序列，这让训练速度显著提升。

位置编码用于向模型提供序列中元素顺序的信息，因为自注意力本身没有顺序概念。

多头注意力通过并行的多个注意力头，从不同表示子空间捕捉信息，最后拼接后再做一次线性变换。`,
    },
    {
      title: 'Transformer 架构笔记',
      text: `# Transformer 架构

Transformer 由编码器和解码器两部分组成，完全基于注意力机制，不使用循环结构。

编码器由多层自注意力和前馈网络堆叠而成，每一层都配有残差连接和层归一化。

解码器在自注意力之外还有一层交叉注意力，用于关注编码器的输出。

核心组件：

- **编码器**：由多层自注意力和前馈网络堆叠而成，配有残差连接。
- **解码器**：在自注意力之外还有一层交叉注意力。
- **位置编码**：向模型提供序列中元素顺序的信息。

~~~python
for layer in encoder_layers:
    x = self_attention(x)
~~~

残差连接缓解了深层网络的梯度消失问题，使训练更深的模型成为可能。`,
    },
  ]

  let shotSourceId = ''
  for (const sample of samples) {
    const batch = await ingest(
      { kind: 'text', text: sample.text, title: sample.title },
      { db, runtime: { connections: [] }, fastModel: 'mock', strongModel: 'mock', demoMode: true },
    )
    shotSourceId = batch.receipts[0]?.sourceId ?? shotSourceId
  }

  const shotSource = shotSourceId
    ? { id: shotSourceId }
    : db.get<{ id: string }>('SELECT id FROM source ORDER BY fetched_at DESC LIMIT 1')
  let shotClaimId = ''
  if (shotSource) {
    db.run(
      `UPDATE source SET summary = ?, takeaways = ?, summary_model = ?, fetched_at = ?
       WHERE id = ?`,
      '这份资料解释了自注意力机制的核心：它让模型在处理某个位置时能关注序列中的所有其他位置，因此不依赖循环结构、可以并行计算；但也正因为没有顺序概念，必须额外注入位置编码。',
      JSON.stringify(['自注意力可以并行处理整个序列', '位置编码用于补充顺序信息', '多头注意力从不同子空间捕捉信息']),
      'demo:mock',
      Date.now(),
      shotSource.id,
    )

    const shotClaim = db.get<{ id: string }>(
      `SELECT c.id FROM claim c JOIN passage p ON p.id = c.passage_id
       WHERE p.source_id = ? ORDER BY c.salience DESC LIMIT 1`,
      shotSource.id,
    )
    shotClaimId = shotClaim?.id ?? ''
    const shotDigest = {
      tldr:
        'Transformer 完全基于注意力机制，用编码器和解码器替换了循环结构。自注意力让每个位置都能看到整个序列，因此可以并行训练；代价是必须额外注入位置编码。',
      learnings: [
        {
          text: '编码器和解码器都由多层自注意力和前馈网络堆叠而成。',
          claimIds: shotClaim ? [shotClaim.id] : [],
        },
        {
          text: '残差连接和层归一化让更深的网络更容易训练。',
          claimIds: shotClaim ? [shotClaim.id] : [],
        },
      ],
      facts: [],
      opinions: [],
      limitations: ['演示数据只覆盖笔记里的几段内容。'],
      worthReading: 'summary_only',
      readingMinutes: 4,
      suggestedQuestions: [
        'Transformer 为什么可以并行训练？',
        '位置编码解决了什么问题？',
        '残差连接在这里起什么作用？',
      ],
    }
    db.run(
      `UPDATE source SET status = 'ready', digest = ?, digest_model = 'demo:mock', processed_at = ?
       WHERE id = ?`,
      JSON.stringify(shotDigest),
      Date.now(),
      shotSource.id,
    )

    // 截图需要至少一条问答历史和一条笔记，否则「问答 / 笔记」页是空的。
    const citation = shotClaimId ? claimById(db, shotClaimId) : null
    const threadId = createThread(db, {
      title: 'Transformer 为什么可以并行训练？',
      sourceId: shotSource.id,
    })
    appendMessage(db, threadId, {
      role: 'user',
      content: 'Transformer 为什么可以并行训练？',
    })
    appendMessage(db, threadId, {
      role: 'assistant',
      content:
        '因为自注意力不依赖循环结构，序列里每个位置都能同时看到其他位置，所以训练时可以并行处理整个序列。代价是模型本身没有顺序概念，必须额外注入位置编码才能区分先后。',
      citations: citation ? [citation] : [],
      model: 'demo:mock',
    })
    appendMessage(db, threadId, {
      role: 'user',
      content: '位置编码解决了什么问题？',
    })
    appendMessage(db, threadId, {
      role: 'assistant',
      content:
        '它把元素在序列中的位置信息写进表示里，让自注意力在并行计算时仍然知道谁在前、谁在后。',
      citations: citation ? [citation] : [],
      model: 'demo:mock',
    })
    saveNote(db, {
      title: 'Transformer 与位置编码',
      body:
        'Transformer 用注意力替换循环结构，因此可以并行训练。自注意力本身没有顺序概念，位置编码负责补上先后信息；残差连接和层归一化让深层网络更容易训练。',
      sourceIds: [shotSource.id],
      threadId,
    })
  }

  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0b0c10',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  await window.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
  await new Promise((resolve) => setTimeout(resolve, 1500))

  const capture = async (name: string) => {
    const image = await window.webContents.capturePage()
    fs.writeFileSync(path.join(outDir, name), image.toPNG())
  }

  const clickNav = async (label: string) => {
    await window.webContents.executeJavaScript(
      `(() => {
        const items = [...document.querySelectorAll('.nav-item')]
        const target = items.find((item) => item.textContent?.includes(${JSON.stringify(label)}))
        if (target) target.click()
        return Boolean(target)
      })()`,
    )
    await new Promise((resolve) => setTimeout(resolve, 700))
  }

  const clickLibraryTab = async (label: string) => {
    await clickNav('资料')
    await window.webContents.executeJavaScript(
      `(() => {
        const tab = [...document.querySelectorAll('.library-switch button')].find(
          (button) => button.textContent?.trim() === ${JSON.stringify(label)},
        )
        tab?.click()
        return Boolean(tab)
      })()`,
    )
    await new Promise((resolve) => setTimeout(resolve, 700))
  }

  await window.webContents.executeJavaScript(
    `(() => {
      localStorage.setItem('kg.theme', 'dark')
      localStorage.setItem('kg.tab', 'today')
      localStorage.setItem('kg.todayMode', 'read')
      localStorage.setItem('kg.readerMode', 'original')
      document.documentElement.dataset.theme = 'dark'
      document.documentElement.style.colorScheme = 'dark'
      return true
    })()`,
  )
  await clickNav('今天')
  await capture('00-today.png')
  await window.webContents.executeJavaScript(
    `(() => {
      document.querySelector('.today-read-card .btn-primary')?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 900))
  await capture('00b-reading.png')
  const passagePoint = await window.webContents.executeJavaScript(
    `(() => {
      const el = document.querySelector('.item-passages-reader .item-passage')
      if (!el) return null
      const rect = el.getBoundingClientRect()
      return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + 24) }
    })()`,
  )
  if (passagePoint) {
    window.webContents.sendInputEvent({
      type: 'mouseMove',
      x: passagePoint.x,
      y: passagePoint.y,
    })
    await new Promise((resolve) => setTimeout(resolve, 400))
    await capture('00d-reading-hover.png')
  }
  await window.webContents.executeJavaScript(
    `(() => {
      document.querySelector('.item-mode-switch, .item-view-mode button:last-child')?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))
  await capture('00c-reading-digest.png')
  await window.webContents.executeJavaScript(
    `(() => {
      document.querySelector('.item-back')?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 600))
  await clickLibraryTab('列表')
  await capture('01-inbox.png')

  await window.webContents.executeJavaScript(
    `(async () => {
      localStorage.setItem('kg.writePreview', '1')
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const checks = [...document.querySelectorAll('.inbox-check')]
      checks[0]?.click()
      checks[1]?.click()
      await sleep(300)
      const write = [...document.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('写成文章'),
      )
      write?.click()
      await sleep(800)
      return true
    })()`,
  )
  await capture('09-write.png')
  await window.webContents.executeJavaScript(
    `(() => {
      const edit = [...document.querySelectorAll('.write-draft-actions button')].find(
        (button) => button.textContent?.trim() === '编辑正文',
      )
      edit?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 350))
  await capture('09c-write-edit.png')
  await window.webContents.executeJavaScript(
    `(() => {
      const done = [...document.querySelectorAll('.write-draft-actions button')].find(
        (button) => button.textContent?.trim() === '完成编辑',
      )
      done?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 300))
  await window.webContents.executeJavaScript(
    `(() => {
      document.documentElement.dataset.theme = 'light'
      document.documentElement.style.colorScheme = 'light'
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))
  await capture('09b-write-light.png')
  await window.webContents.executeJavaScript(
    `(() => {
      document.documentElement.dataset.theme = 'dark'
      document.documentElement.style.colorScheme = 'dark'
      localStorage.removeItem('kg.writePreview')
      document.querySelector('.write-view .item-head-actions button')?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 700))

  await window.webContents.executeJavaScript(
    `(() => { document.querySelector('.inbox-row')?.click(); return true })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 900))
  await capture('02-item.png')

  await window.webContents.executeJavaScript(
    `(() => { document.querySelector('.item-back')?.click(); return true })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 700))
  await window.webContents.executeJavaScript(
    `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      const input = document.querySelector('.inbox-input')
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(input, '自注意力为什么需要位置编码？')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await sleep(300)
      const button = [...document.querySelectorAll('.inbox-composer-actions button')].find(
        (item) => item.textContent?.trim() === '用这段提问',
      )
      button?.click()
      const started = Date.now()
      while (Date.now() - started < 20000) {
        if (document.querySelector('.answer-done')) return true
        await sleep(150)
      }
      return false
    })()`,
  )
  await capture('03-answer.png')

  await clickNav('设置')
  await capture('04-settings.png')

  await window.webContents.executeJavaScript(
    `(() => { const main = document.querySelector('.main'); if (main) main.scrollTop = 9999; return true })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))
  await capture('05-settings-models.png')

  await window.webContents.executeJavaScript(
    `(() => {
      const advanced = [...document.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '高级设置',
      )
      advanced?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))
  await window.webContents.executeJavaScript(
    `(() => {
      const target = document.querySelector('.discovery-interest')
      const main = document.querySelector('.main')
      if (target) {
        const top = target.getBoundingClientRect().top
        if (main) main.scrollTop += top - 120
      }
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))
  await capture('05b-settings-discovery.png')

  await window.webContents.executeJavaScript(
    `(() => {
      const main = document.querySelector('.main')
      if (main) main.scrollTop = 0
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('补充模型'))
      btn?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 600))
  await capture('06-chips.png')

  const openTodayResearch = async () => {
    await clickNav('今天')
    await window.webContents.executeJavaScript(
      `(() => {
        const button = [...document.querySelectorAll('.today-mode-switch button')].find(
          (item) => item.textContent?.trim() === '研究',
        )
        button?.click()
        return true
      })()`,
    )
    await new Promise((resolve) => setTimeout(resolve, 500))
  }

  await openTodayResearch()
  await window.webContents.executeJavaScript(
    `(() => {
      document.querySelectorAll('.today-grid .today-card')[0]
        ?.querySelector('.today-link')
        ?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 800))
  await capture('07-threads.png')
  await window.webContents.executeJavaScript(
    `(() => {
      const back = [...document.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '返回今天',
      )
      back?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))

  await openTodayResearch()
  await window.webContents.executeJavaScript(
    `(() => {
      document.querySelectorAll('.today-grid .today-card')[1]
        ?.querySelector('.today-row')
        ?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 800))
  await capture('08-notes.png')
  await window.webContents.executeJavaScript(
    `(() => {
      const back = [...document.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '返回今天',
      )
      back?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))

  await clickNav('今天')
  await window.webContents.executeJavaScript(
    `(() => {
      const weekly = [...document.querySelectorAll('.today-head .head-actions button')].find(
        (button) => button.textContent?.trim() === '本周',
      )
      weekly?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 800))
  await capture('12-weekly.png')
  await window.webContents.executeJavaScript(
    `(() => {
      const back = [...document.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '返回今天',
      )
      back?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))

  await clickLibraryTab('主题')
  await capture('10-topics.png')
  await window.webContents.executeJavaScript(
    `(() => {
      const graph = [...document.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '关系图',
      )
      graph?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 700))
  await capture('10d-topics-graph.png')
  await window.webContents.executeJavaScript(
    `(() => {
      const list = [...document.querySelectorAll('.topics-view .page-head button')]
        .filter((button) => button.textContent?.trim() === '列表')
        .pop()
      list?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 400))
  await window.webContents.executeJavaScript(
    `(() => { document.querySelector('.topic-card')?.click(); return true })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 700))
  await capture('10b-topic-detail.png')
  await window.webContents.executeJavaScript(
    `(() => {
      const back = [...document.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '返回主题',
      )
      back?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 400))
  await window.webContents.executeJavaScript(
    `(() => {
      const merge = [...document.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '合并相似主题',
      )
      merge?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))
  await capture('10c-topics-merge.png')

  await clickLibraryTab('发现')
  await capture('11-discovery.png')

  process.stdout.write(`SHOTS ${outDir}\n`)
  window.destroy()
}

async function runSmokeTest(): Promise<void> {
  const window = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  await window.loadURL(
    'data:text/html;charset=utf-8,' + encodeURIComponent('<html><body>smoke</body></html>'),
  )

  const sample = `# 自注意力机制

自注意力机制允许模型在处理序列中每个位置时关注序列中的所有其他位置。

因为自注意力机制不依赖循环结构，所以它可以并行处理整个序列。

位置编码用于向模型提供序列中元素顺序的信息。因为自注意力本身没有顺序概念，所以需要额外注入位置信息。

多头注意力通过并行的多个注意力头，从不同表示子空间捕捉信息。`

  const receipt = await ingest(
    { kind: 'text', text: sample, title: 'smoke-test' },
    { db, runtime: { connections: [] }, fastModel: 'mock', strongModel: 'mock', demoMode: true },
  )
  const answer = await ask('自注意力机制为什么需要位置编码', {
    db,
    runtime: { connections: [] },
    fastModel: 'mock',
    strongModel: 'mock',
    demoMode: true,
  })

  const receipt0 = receipt.receipts[0]
  const report = {
    ok: (receipt0?.claimsKept ?? 0) > 0 && answer.claims.length > 0,
    fts: db.ftsAvailable,
    dbPath: dbPath(),
    home: kgHome(),
    receipt: receipt0,
    answer: { mode: answer.mode, claims: answer.claims.length, preview: answer.answer.slice(0, 160) },
    stats: graphStats(db),
  }
  process.stdout.write(`SMOKE_RESULT ${JSON.stringify(report)}\n`)
  window.destroy()
}

app.whenReady().then(async () => {
  registerIpc()

  if (process.argv.includes('--smoke-test')) {
    try {
      await runSmokeTest()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--weekly-smoke')) {
    try {
      await runWeeklySmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`WEEKLY_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--clean-zhihu-sources')) {
    try {
      await runCleanZhihuSources()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`CLEAN_ZHIHU_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--discovery-smoke')) {
    try {
      await runDiscoverySmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`DISCOVERY_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--research-smoke')) {
    try {
      await runResearchSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`RESEARCH_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--export-smoke')) {
    try {
      await runExportSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`EXPORT_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--writing-smoke')) {
    try {
      await runWritingSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`WRITING_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--video-smoke')) {
    try {
      await runVideoSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`VIDEO_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--extract-smoke')) {
    try {
      await runExtractSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`EXTRACT_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--embedding-smoke')) {
    try {
      await runEmbeddingSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`EMBEDDING_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--capture-smoke')) {
    try {
      await runCaptureSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`CAPTURE_SMOKE_FAIL ${String(error)}
`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--live-smoke')) {
    try {
      await runLiveSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`LIVE_SMOKE_FAIL ${String(error)}
`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--ui-smoke')) {
    try {
      await runUiSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`UI_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  if (process.argv.includes('--screenshot')) {
    try {
      await runScreenshots()
      app.exit(0)
    } catch (error) {
      process.stdout.write(
        `SHOTS_FAIL ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
      )
      app.exit(1)
    }
    return
  }

  mainWindow = createWindow()
  registerCaptureShortcut()
  recoverStuckSources()
  purgeExpiredDeleted(db)
  startWeeklyScheduler()
  startBackupScheduler()
  startDiscoveryScheduler()
  startTranslationScheduler()
  void embedMissingClaims(db, getRuntime()).catch(() => {})
  void restartCaptureServer()
  void startLegacyUpgrade()
  void startExtractiveRepair()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})

let quitPrepared = false
app.on('before-quit', (event) => {
  if (quitPrepared) return
  // 先拦住退出：停队列 → 等在跑的任务收尾 → 关服务器 → 关库
  event.preventDefault()
  quitPrepared = true
  queuePaused = true
  const finish = async () => {
    await waitForJobsIdle(15_000)
    for (const timer of backgroundTimers) clearInterval(timer)
    try {
      await captureServer?.close()
    } catch {
      /* ignore */
    }
    try {
      db.close()
    } catch {
      /* ignore */
    }
  }
  void finish().finally(() => app.quit())
})
