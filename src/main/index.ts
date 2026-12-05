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
import { runSmokeBranch } from './smoke.js'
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


app.whenReady().then(async () => {
  registerIpc()

  if (
    await runSmokeBranch({
      db,
      enqueueIngest,
      executeIngest,
      modelContext,
      renderPage,
      fetchMedia,
      asrConfig,
      executeDiscovery,
      jobSnapshot,
      knownSourceUrls,
      queueDigest,
      searchResearchCandidates,
      rankResearchCandidates,
    })
  )
    return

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
