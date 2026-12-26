import { failureHint, type Phase } from '../shared/operations.js'
import { CaptureCheckpoint } from '../core/ingest/checkpoint.js'
import { storeTask, readTasks, failTask, failureKind, validateCapture } from '../core/tasks.js'
import type { Work } from '../shared/desk.js'
// 主进程运行时：采集队列、模型上下文、发现/研究、后台调度等可变状态与服务。
import path from 'node:path'
import fs from 'node:fs'
import http from 'node:http'
import { randomBytes } from 'node:crypto'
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
import { deleteSource, removeUnusedRaw } from '../core/db/delete-source.js'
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
import type { CollectionImportItem } from '../shared/models.js'
import { buildImportPreview } from '../core/import/collections.js'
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
  lanAddress,
  type CapturePhase,
  type CaptureRequest,
  startCaptureEndpoints,
  type CaptureServer,
} from './capture-server.js'
export const backgroundTimers: NodeJS.Timeout[] = []
// 关库后到进程真正退出之间，unref 的定时器可能仍触发一次；用它统一拦截。
export let isShuttingDown = false
export function markShuttingDown(): void {
  isShuttingDown = true
}
let mainWindow: BrowserWindow | null = null
let captureServer: CaptureServer | null = null

/** 备份恢复期间暂停队列，避免旧库连接上的任务与换库冲突 */
export let queuePaused = false

export async function waitForJobsIdle(timeoutMs = 30_000): Promise<void> {
  const until = Date.now() + timeoutMs
  while ((runningJob || (!queuePaused && pendingJobs.length > 0)) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** UI smoke 需要一个确定性的答案流：不依赖本机是否配置了可用模型。 */
export const UI_SMOKE = process.argv.includes('--ui-smoke')

/** 与 src/core/query/ask.ts 的 compareSources 保持一致。 */
export const COMPARE_QUESTION = '请对比这些资料：共同点、关键分歧、各自结论、哪篇更值得读。'

/** 只有作用域里恰好一条资料时，才把问答历史挂到该资料上。 */
export function singleScopeSourceId(scope?: AskScope): string | undefined {
  if (!scope) return undefined
  if (scope.sourceId) return scope.sourceId
  const ids = (scope.sourceIds ?? []).filter((id) => Boolean(id))
  return ids.length === 1 ? ids[0] : undefined
}

/**
 * 追问内容属于「问答 / 笔记」层：只写 qa_thread / qa_message，
 * 绝不写入 passage / claim 等证据表。写入失败不能影响已经生成好的答案。
 */
export function persistAnswerThread(
  question: string,
  scope: AskScope | undefined,
  answer: string,
  claims: ClaimEvidence[],
  model?: string,
): string | undefined {
  try {
    return db.tx(() => {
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
    })
  } catch {
    return undefined
  }
}

export async function executeIngest(
  input: IngestInput,
  onProgress: (event: ProgressEvent) => void,
  options: { quickDigest?: boolean; maxPassages?: number; replacementFor?: string; taskId?: string } = {},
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
    fetchVideo: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
    fetchMedia,
    asr: asrConfig(),
    digest: options.quickDigest
      ? (target, sourceId) => Promise.resolve(quickDigest(target, sourceId))
      : undefined,
    maxPassages: options.maxPassages,
    replacementFor: options.replacementFor,
    taskId: options.taskId,
    concurrency: {
      docs: context.concurrency.docs,
      extracts: context.concurrency.extracts,
    },
    visual: !context.demoMode && visionRef
      ? {
          runtime: context.runtime,
          modelRef: visionRef,
          onProgress: (message: string) => onProgress({ stage: 'resolve', message }),
        }
      : undefined,
    onProgress,
  })
}

let linking = 0
/** 关联失败不影响采集回执，单独报告已处理篇数。 */
export async function linkSources(batch: IngestBatchResult): Promise<void> {
  const stored = readSettings()
  if (!stored.autoLink || stored.demoMode || restoring || isShuttingDown) return
  const context = modelContext()
  const items = batch.receipts.filter(item => !item.duplicate && item.claimsKept > 0)
  if (!items.length || !hasUsableConnection(context.runtime)) return
  const update = backgroundTask('关联资料')
  linking++
  let failed = 0
  try {
    for (const receipt of items) {
      try {
        await detectContradictions(db, receipt.sourceId, {
          runtime: context.runtime,
          modelRef: context.strongModel,
        })
      } catch { failed++ }
    }
    update(failed ? failed === items.length ? 'failed' : 'partial' : 'done',
      `已检查 ${items.length - failed} 篇，失败 ${failed} 篇`)
    broadcastDiscovery()
  } finally { linking-- }
}

interface InternalJob extends QueueJob {
  input: IngestInput
  replacementFor?: string
}

let runningJob: InternalJob | null = null
let pendingJobs: InternalJob[] = []
let finishedJobs: InternalJob[] = []
let currentProgress: ProgressEvent | null = null
let lastBatch: IngestBatchResult | null = null

export function publicJob(job: InternalJob): QueueJob {
  const {
    input: _input,
    replacementFor: _replacementFor,
    batch: _batch,
    ...rest
  } = job
  return rest
}

export function jobSnapshot(): IngestJobState {
  const terminal =
    currentProgress?.stage === 'done' || currentProgress?.stage === 'error'
  return {
    paused: userPaused,
    running: runningJob ? publicJob(runningJob) : null,
    pending: pendingJobs.map(publicJob),
    finished: [...finishedJobs].reverse().filter((job,i)=>i<8 || job.status==='failed').map(publicJob),
    // 终态不留在快照里，否则进度条会一直挂在页面上；结果看 finished 列表
    progress: terminal ? null : currentProgress,
    lastBatch: null,
  }
}

export function jobSnapshotWithBatch(): IngestJobState {
  return { ...jobSnapshot(), lastBatch }
}

// 后台任务没有等待它的 invoke。只推送阶段与计数，避免把 URL、原文和底层报错写进活动列表。
function backgroundTask(title: string) {
  const id = 'background:' + ulid()
  const update = (phase: Phase, detail?: string) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(IPC.activity, { id, title, phase, detail, time: Date.now() })
      }
    }
  }
  update('running')
  return update
}

export function broadcastDiscovery(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IPC.discoveryChanged)
  }
}

export function broadcastJobs(): void {
  const snapshot = jobSnapshot()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(IPC.jobs, snapshot)
  }
}

export function emitProgress(event: ProgressEvent): void {
  // 进度统一走 jobs 快照推送（IngestJobState.progress）
  currentProgress = event
}

export function clearProgress(): void {
  currentProgress = null
}

export function jobLabel(input: IngestInput): string {
  if (input.kind === 'text') return input.title || '粘贴的文字'
  if (input.kind === 'url') return input.url
  if (input.kind === 'file') return path.basename(input.path)
  if (input.kind === 'folder') return path.basename(input.path)
  return input.paths.map((item) => path.basename(item)).join('、')
}

export function enqueueIngest(
  input: IngestInput,
  label?: string,
  replacementFor?: string,
): { jobId: string } {
  validateCapture(input)
  if (replacementFor && [runningJob, ...pendingJobs].some(job => job?.replacementFor === replacementFor))
    throw new Error('这份资料已在整理队列中')
  const job: InternalJob = {
    id: ulid(),
    label: label || jobLabel(input),
    status: 'queued',
    input,
    replacementFor,
  }
  if (restoring) throw new Error('正在恢复资料库，请稍后重试')
  if (!replacementFor) {
    storeTask(db,job)
    job.persistent = true
  }
  pendingJobs.push(job)
  broadcastJobs()
  setImmediate(() => void pumpJobs())
  return { jobId: job.id }
}

export function collectionUrls() {
  const known = new Set(db.all<{uri:string}>("SELECT uri FROM source WHERE uri LIKE 'http%'")
    .map(row => canonicalizeUrl(row.uri)))
  for (const job of [runningJob, ...pendingJobs]) {
    if (job?.input.kind === 'url') known.add(canonicalizeUrl(job.input.url))
  }
  return known
}

export function enqueueCollection(items: CollectionImportItem[], onlyUnread: boolean) {
  if (restoring || isShuttingDown) throw new Error('资料库暂不可用，请稍后再试')
  const selected = onlyUnread ? items.filter(item => item.status === 'unread') : items
  const preview = buildImportPreview('urls', selected, collectionUrls())
  if (preview.omitted) throw new Error('每次最多导入一万条，请分批导入')
  const jobs: InternalJob[] = preview.items.map(item => ({
    id:ulid(), persistent:true, status:'queued', label:(item.title || item.url).slice(0,100),
    input:{kind:'url',url:item.url},
  }))
  if (jobs.length) {
    // 先保证整批持久化，再更新内存和发一次快照，避免半批入队和重复广播。
    db.tx(() => { for (const job of jobs) storeTask(db,job) })
    pendingJobs.push(...jobs)
    broadcastJobs()
    setImmediate(() => void pumpJobs())
  }
  return { queued:jobs.length, skipped:preview.invalid + preview.duplicates,
    duplicates:preview.duplicates, invalid:preview.invalid }
}

let userPaused=false
let restoring = false
export function isRestoring() { return restoring }
export function setRestoring(value: boolean) { restoring = value }
export function resumeTasks() {
  userPaused=db.get<{value:string}>("SELECT value FROM workspace_pref WHERE key='paused'")?.value==='1'
  const loaded = new Set([...pendingJobs,...finishedJobs,runningJob].map(job=>job?.id))
  for (const row of readTasks(db)) {
    if (loaded.has(row.id)) continue
    const job:InternalJob={...row,persistent:true,status:row.error?'failed':'queued'}
    if(row.error){job.error=failureKind(row.error)+' · '+row.error;finishedJobs.push(job)}
    else pendingJobs.push(job)
  }
  broadcastJobs()
  void pumpJobs()
}
export function manageTasks({ action, id }: Work['tasks'][0]): Work['tasks'][1] {
  if (restoring) throw new Error('正在恢复资料库，请稍后重试')
  let affected = 0
  let skipped = 0
  if (action === 'pause' || action === 'resume') {
    const paused = action === 'pause'
    if (paused === userPaused) return { affected: 0, skipped: 0 }
    db.run("INSERT OR REPLACE INTO workspace_pref VALUES('paused',?)", paused ? '1' : '0')
    affected = 1
    userPaused = paused
  } else if (action === 'cancel' || action === 'cancelPending') {
    const remove = new Set([...pendingJobs, ...finishedJobs].filter(job =>
      (job.status === 'queued' || (job.persistent && job.status === 'failed')) &&
      (action === 'cancelPending' ? job.status === 'queued' : job.id === id),
    ))
    if (!remove.size) throw new Error('任务已开始或已结束，无法取消')
    db.tx(() => {
      for (const job of remove) {
        if (job.persistent) db.run('DELETE FROM capture_task WHERE id=?', job.id)
      }
    })
    // 仅处理已落盘的缓存，避免取消大批收藏时同时发起数千次文件操作。
    void (async () => {
      for (const job of remove) if (job.persistent) await new CaptureCheckpoint(job.id).clear()
    })()
    pendingJobs = pendingJobs.filter(job => !remove.has(job))
    finishedJobs = finishedJobs.filter(job => !remove.has(job))
    affected = remove.size
  } else if (action === 'retry' || action === 'retryAll') {
    const failed = finishedJobs.filter(job =>
      job.persistent && job.status === 'failed' && (action === 'retryAll' || job.id === id),
    )
    if (!failed.length) throw new Error('没有可重试的失败任务')
    const retry = new Set(failed.filter(job => job.input.kind !== 'paths' || job.input.paths.length))
    if (!retry.size) throw new Error('任务记录损坏，请移除后重新导入原件')
    db.tx(() => {
      for (const job of retry) {
        if (!db.run("UPDATE capture_task SET error=NULL,state='queued',attempts=0 WHERE id=?", job.id).changes)
          throw new Error('任务记录已变化，请重新导入')
      }
    })
    finishedJobs = finishedJobs.filter(job => !retry.has(job))
    for (const job of retry) {
      pendingJobs.push({ id: job.id, label: job.label, input: job.input, status: 'queued', persistent: true })
    }
    affected = retry.size
    skipped = failed.length - affected
  } else {
    throw new Error('无法识别的队列操作')
  }
  broadcastJobs()
  void pumpJobs()
  return { affected, skipped }
}

export async function pumpJobs(): Promise<void> {
  if (queuePaused || userPaused || runningJob || pendingJobs.length === 0) return
  const job = pendingJobs.shift()!
  runningJob = job
  job.status = 'running'
  job.startedAt = Date.now()
  job.finishedAt = undefined
  job.message = undefined
  currentProgress = { stage: 'resolve', message: `准备处理「${job.label}」…` }
  broadcastJobs()

  try {
    if (job.replacementFor && !db.get(
      "SELECT 1 FROM source WHERE id=? AND removed_at IS NULL AND status<>'processing'", job.replacementFor,
    )) throw new Error('资料状态已变化，请刷新后重试')
    const batch = await executeIngest(job.input, (event) => {
      if (runningJob?.id !== job.id) return
      job.message = event.message
      emitProgress(event)
      // 文件下载和模型进度可能一秒更新多次。队列结构没变时仅推送当前任务的增量。
      if (event.stage === 'done' || event.stage === 'error') return
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed())
          win.webContents.send(IPC.jobProgress, { id: job.id, progress: event })
      }
    }, { replacementFor: job.replacementFor, taskId: job.persistent ? job.id : undefined })
    if (!batch.receipts.length) throw new Error(batch.failures[0]?.message || '未找到可导入的内容')
    job.duplicates = batch.receipts.filter(receipt => receipt.duplicate).length
    job.saved = batch.receipts.length - job.duplicates
    job.failed = batch.failures.length
    job.batch = batch
    job.resultSourceId = batch.receipts[0]?.sourceId
    job.claims = batch.receipts.reduce((total, receipt) => total + receipt.claimsKept, 0)
    job.units = batch.receipts.reduce((total, receipt) => total + (receipt.units ?? 0), 0)
    if (job.persistent && batch.failures.length) {
      job.input={kind:'paths', paths:batch.failures.map(f=>f.uri)}
      db.run('UPDATE capture_task SET payload=? WHERE id=?',JSON.stringify(job.input),job.id)
      throw new Error(`已保存 ${job.saved} 份，已有 ${job.duplicates} 份，${batch.failures.length} 份失败。${batch.failures[0]?.message}`)
    }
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
    // 写入队列表失败也必须释放 runningJob，实际已经入库的资料不能再次提示采集失败。
    try {
      if (job.persistent && job.status === 'failed') {
        const error = job.error || '处理失败'
        if (failTask(db, job.id, error, job.attempts ?? 0)) {
          job.status = 'queued'
          job.attempts = (job.attempts ?? 0) + 1
          job.error = undefined
          pendingJobs.push(job)
        } else job.error = failureKind(error) + ' · ' + error
      } else if (job.persistent) {
        db.run('DELETE FROM capture_task WHERE id=?', job.id)
        await new CaptureCheckpoint(job.id).clear()
      }
    } catch {
      job.error = [job.error, '队列状态未写入，重启后可能再次处理，请检查磁盘空间'].filter(Boolean).join('。')
    }
    if(job.status!=='queued') finishedJobs.push(job)
    if (finishedJobs.length > 50) {
      const i=finishedJobs.findIndex(j=>j.status==='done')
      if(i>=0) finishedJobs.splice(i,1)
    }
    runningJob = null
    clearProgress()
    broadcastJobs()
    if(job.status==='queued') setTimeout(()=>void pumpJobs(),1000*(job.attempts??1))
    else void pumpJobs()
  }
}


/** 用隐藏窗口渲染网页，能拿到 JS 渲染结果和已登录的会话。 */
export async function renderPage(url: string): Promise<string> {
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
    // 内容条件等待：轮询到正文有实质内容或稳定为止，最多 6s，替代固定 1200ms
    await waitForRenderedContent(window)
    return String(await window.webContents.executeJavaScript('document.documentElement.outerHTML'))
  } finally {
    window.destroy()
  }
}

/** 轮询渲染页：正文够长就早停；连续两次长度不变视为稳定。 */
async function waitForRenderedContent(window: BrowserWindow): Promise<void> {
  const deadline = Date.now() + 6_000
  let previous = -1
  let stable = 0
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300))
    let length = 0
    try {
      length = Number(
        await window.webContents.executeJavaScript(
          '(document.body ? (document.body.innerText || "").length : 0)',
        ),
      )
    } catch {
      break
    }
    if (length >= 800) break
    if (length === previous && length > 0) {
      stable += 1
      if (stable >= 2) break
    } else {
      stable = 0
    }
    previous = length
  }
}


export const MEDIA_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36'

/** 用 Electron 的 net.fetch 下载媒体，自动带上默认会话的 Cookie。 */
export async function fetchMedia(url: string, referer?: string): Promise<Buffer> {
  const response = await net.fetch(url, {
    signal: AbortSignal.timeout(180_000),
    headers: {
      'user-agent': MEDIA_UA,
      ...(referer ? { referer } : {}),
    },
  })
  if (!response.ok) throw new Error(`媒体下载失败：HTTP ${response.status}`)
  if (/text\/html|application\/json/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error('媒体地址返回了网页，请检查登录状态或重新复制分享链接')
  }
  return Buffer.from(await response.arrayBuffer())
}

export function asrConfig(): { apiKey: string; baseUrl?: string; model?: string } | undefined {
  if (readSettings().demoMode) return undefined
  const model = readSettings().asrModel || 'qwen3-asr-flash'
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
    return { apiKey: connection.apiKey || process.env.ALIBABA_API_KEY || '', baseUrl, model }
  }
  if (process.env.ALIBABA_API_KEY) return { apiKey: process.env.ALIBABA_API_KEY, model }
  return undefined
}

export function modelContext() {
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
export function askContext(): AskContext {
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

export let weeklyBriefRunning = false
export let weeklyCooldownUntil = 0
export let discoveryRunning = false
export let discoveryCooldownUntil = 0
export let translationRunning = false
export let backupRunning = false
export let backupCooldownUntil = 0

export function translationStats(): {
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
     WHERE status <> 'processing' AND removed_at IS NULL`,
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

export async function translateSources(limit = 4, force = false) {
  const empty = { processed: 0, attempted: 0 }
  if (isShuttingDown || restoring) return empty
  if (translationRunning) {
    if (force) throw new Error('翻译尚未结束，请等待当前任务完成')
    return empty
  }
  const stored = readSettings()
  if (!force && !stored.autoTranslate) return empty
  const context = modelContext()
  if (context.demoMode || !hasUsableConnection(context.runtime)) {
    if (force) throw new Error('请先退出演示模式并配置可用的翻译模型')
    return empty
  }
  translationRunning = true
  let update: ReturnType<typeof backgroundTask> | undefined
  let attempted = 0
  let failure: string | undefined
  try {
    if (force) db.run('UPDATE source SET translate_attempts=0 WHERE translated_at IS NULL AND removed_at IS NULL')
    const processed = await translatePendingSources({
      db, runtime: context.runtime, modelRef: context.fastModel, limit,
      onAttempt: count => {
        attempted = count
        if (!force) update = backgroundTask('自动翻译')
      },
      onFailure: error => { failure = failureHint(error) },
    })
    if (failure) throw new Error('翻译未完成。' + failure)
    update?.(processed === attempted ? 'done' : processed ? 'partial' : 'failed',
      `已翻译 ${processed} / ${attempted} 篇`)
    return { processed, attempted }
  } catch (error) {
    if (force) throw error
    ;(update ?? backgroundTask('自动翻译'))('failed', failureHint(error))
    return empty
  } finally {
    translationRunning = false
  }
}

export function startTranslationScheduler(): void {
  const timer = setInterval(() => {
    if (isShuttingDown) return
    void translateSources(4)
  }, 15 * 60_000)
  timer.unref?.()
  backgroundTimers.push(timer)
  const first = setTimeout(() => {
    if (isShuttingDown) return
    void translateSources(8)
  }, 10_000)
  first.unref?.()
  backgroundTimers.push(first)
}

export function discoveryDue(stored: ReturnType<typeof readSettings>, now = Date.now()): boolean {
  if (!stored.discoveryEnabled) return false
  const due = new Date(now)
  due.setHours(stored.discoveryHour, 0, 0, 0)
  if (due.getTime() > now) due.setDate(due.getDate() - 1)
  return !stored.lastDiscoveryAt || stored.lastDiscoveryAt < due.getTime()
}

export async function executeDiscovery(
  trigger: 'scheduled' | 'manual',
  forcedSeed?: import('../shared/models.js').DiscoverySeed,
): Promise<{ started: boolean; added?: number; failed?: number; message?: string }> {
  if (discoveryRunning) return { started: false, message: '正在查找资料，请稍候' }
  if (restoring || isShuttingDown) return { started: false, message: '资料库暂不可用，请稍后重试' }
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
    return { started: false, message: '暂无需要补充的主题' }
  }

  const activity = backgroundTask(forcedSeed ? '补充主题资料' : '寻找资料')
  discoveryRunning = true
  try {
    broadcastDiscovery()
    const started = Date.now()
    const context = modelContext()
    const useModel = hasUsableConnection(context.runtime) && !context.demoMode
    const queries: string[] = []
    let ranked: ResearchCandidate[] = []
    let selected: ResearchCandidate[] = []
    const attempted = new Set<string>()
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
          activity('running', `正在整理第 ${attempted.size} 份资料`)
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
    db.tx(() => {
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
      recordDiscoveryCandidates(db, runId, inserts)
    })
    patchSettings({ lastDiscoveryAt: Date.now() })

    const fresh = result.added.filter((item) => !item.duplicate)
    activity(result.failed ? fresh.length ? 'partial' : 'failed' : 'done',
      `新增 ${fresh.length} 份，跳过 ${result.skipped} 份，失败 ${result.failed} 份`)
    if (trigger === 'scheduled') {
      try {
        new ElectronNotification({
          title: fresh.length ? '发现新资料' : result.failed ? '寻找资料未完成' : '今天没有合适的新资料',
          body: fresh.length ? `新增 ${fresh.length} 篇资料`
            : result.failed ? '请在操作记录中查看结果' : seed.reason,
        }).show()
      } catch { /* 系统通知不可用不改变入库结果 */ }
    }
    return { started: true, added: fresh.length, failed: result.failed }
  } catch (error) {
    activity('failed', failureHint(error))
    console.error('[discovery] failed', error)
    discoveryCooldownUntil = Date.now() + 10 * 60_000
    return { started: true, failed: 1, message: '查找资料未完成。' + failureHint(error) }
  } finally {
    discoveryRunning = false
    broadcastDiscovery()
  }
}

export function startDiscovery(trigger: 'scheduled' | 'manual'): { started: boolean; message?: string } {
  if (discoveryRunning) return { started: false, message: 'AI 正在找资料，稍等一下' }
  if (trigger === 'scheduled' && Date.now() < discoveryCooldownUntil) {
    return { started: false, message: '上次失败，稍后再试' }
  }
  // executeDiscovery 在第一个 await 前占用执行状态，防止同一帧连续点击获得两个成功回执。
  void executeDiscovery(trigger).catch(error => {
    discoveryRunning = false
    backgroundTask('寻找资料')('failed', failureHint(error))
  })
  return { started: true }
}

/**
 * 修复旧版本留下的降级导读：之前模型把输出预算全花在 reasoning 上，
 * 正文为空，导读被写成了「直接摘自原文」。这里用修好的调用方式补一遍。
 */
const digestJobs = new Set<string>()
let digestBatches = 0
export function libraryJobsRunning() {
  return Boolean(digestJobs.size || digestBatches || linking || translationRunning || weeklyBriefRunning || backupRunning)
}

export async function runDigestForSource<T>(id: string, run: () => Promise<T>): Promise<T> {
  if (restoring) throw new Error('正在恢复资料库，请稍后重试')
  if (digestJobs.has(id)) throw new Error('这份资料正在生成导读，请稍后再试')
  digestJobs.add(id)
  try { return await run() } finally { digestJobs.delete(id) }
}

async function digestBatch(
  title: string, sources: { id: string }[], generate: (id: string) => Promise<boolean>, interval = 0,
) {
  const update = backgroundTask(title)
  digestBatches++
  let done = 0, failed = 0
  try {
    for (const [i, source] of sources.entries()) {
      if (isShuttingDown || restoring) break
      update('running', `正在处理第 ${i + 1} / ${sources.length} 篇`)
      try {
        if (await runDigestForSource(source.id, () => generate(source.id))) done++
        else failed++
      } catch { failed++ }
      if (interval && i + 1 < sources.length) await new Promise(resolve => setTimeout(resolve, interval))
    }
    update(done + failed < sources.length ? 'cancelled' : failed ? done ? 'partial' : 'failed' : 'done',
      `已生成 ${done} 篇，未更新 ${failed} 篇`)
    return done
  } finally {
    digestBatches--
    broadcastJobs()
  }
}

export async function startExtractiveRepair(): Promise<void> {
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
       AND digest_edited_at IS NULL AND removed_at IS NULL
     ORDER BY fetched_at ASC LIMIT 20`,
  )
  if (pending.length === 0) {
    patchSettings({ digestRepairedAt: Date.now() })
    return
  }

  await digestBatch('补全导读', pending, id => completeDigest(id, context), 800)
  patchSettings({ digestRepairedAt: Date.now() })
}

async function completeDigest(id: string, context: ReturnType<typeof modelContext>) {
  // 排队期间也可能发生手改，模型调用之前再确认一次。
  if (!db.get(`SELECT 1 FROM source WHERE id=? AND removed_at IS NULL AND digest_edited_at IS NULL
    AND (digest IS NULL OR digest_model IN ('extractive','extractive-quick'))`, id)) return false
  return Boolean(await generateDigest(db, id, { runtime: context.runtime, modelRef: context.fastModel }))
}

let digestQueue: Promise<void> = Promise.resolve()

/** 快速入库后，后台补完整导读；不阻塞发现和阅读。 */
export function queueDigest(sourceId: string): void {
  const context = modelContext()
  if (context.demoMode || !hasUsableConnection(context.runtime)) return
  const update = backgroundTask('补充导读')
  update('waiting', '等待整理')
  digestBatches++
  digestQueue = digestQueue.then(async () => {
    if (isShuttingDown) { update('cancelled'); return }
    update('running')
    const ok = await runDigestForSource(sourceId, () => completeDigest(sourceId, context))
    update(ok ? 'done' : 'skipped', ok ? '已补充完整导读' : '未更新，保留原有内容')
    if (ok) broadcastJobs()
  }).catch(error => update('failed', failureHint(error))).finally(() => { digestBatches-- })
}

export function startDiscoveryScheduler(): void {
  const tick = () => {
    if (isShuttingDown) return
    const stored = readSettings()
    if (!discoveryDue(stored)) return
    if (discoveryRunning) return
    startDiscovery('scheduled')
  }
  const timer = setInterval(tick, 30 * 60_000)
  timer.unref?.()
  backgroundTimers.push(timer)
  const first = setTimeout(tick, 8_000)
  first.unref?.()
  backgroundTimers.push(first)
}

export async function exportWeeklyBrief(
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

export async function maybeRunWeeklyBrief(): Promise<void> {
  const stored = readSettings()
  if (restoring || stored.demoMode || !stored.weeklyBriefEnabled || weeklyBriefRunning) return
  if (Date.now() < weeklyCooldownUntil) return

  const due = mostRecentWeeklyRun(Date.now(), stored.weeklyBriefDay, stored.weeklyBriefHour)
  if (stored.lastWeeklyBriefAt && stored.lastWeeklyBriefAt >= due) return

  const runtime = getRuntime()
  if (!runtime.connections.some(isConnectionUsable)) return

  weeklyBriefRunning = true
  const update = backgroundTask('自动周报')
  try {
    const result = await runWeeklyBrief(db, {
      runtime,
      modelRef: stored.strongModel,
    })
    patchSettings({ lastWeeklyBriefAt: Date.now() })
    if (result) {
      const dir = stored.autoBackupDir || defaultBackupDir()
      let exported: string[] = []
      let exportFailed = false
      try {
        exported = await exportWeeklyBrief(
          result.title,
          result.markdown,
          stored.weeklyBriefExport,
          dir,
        )
      } catch (error) {
        exportFailed = true
        console.error('[weekly-brief] export failed', error)
      }
      if (exported.length > 0) {
        try {
          shell.showItemInFolder(exported[0]!)
        } catch (error) {
          console.error('[weekly-brief] reveal failed', error)
        }
      }
      update(exportFailed ? 'partial' : 'done', exportFailed ? '已存入笔记，但未能导出文件' : '已存入笔记')
      new ElectronNotification({
        title: '本周简报已生成',
        body: `${result.sources} 篇资料 · 已保存到笔记${
          exported.length > 0 ? ` · 已导出 ${exported.length} 个文件` : ''
        }`,
      }).show()
    } else update('skipped', '近期没有可回顾的内容')
  } catch (error) {
    update('failed', failureHint(error))
    console.error('[weekly-brief] failed', error)
    weeklyCooldownUntil = Date.now() + 10 * 60_000
  } finally {
    weeklyBriefRunning = false
  }
}

export async function maybeRunAutoBackup(): Promise<void> {
  const stored = readSettings()
  if (restoring || !stored.autoBackupEnabled || backupRunning) return
  if (Date.now() < backupCooldownUntil) return
  if (
    stored.lastAutoBackupAt &&
    Date.now() - stored.lastAutoBackupAt < 7 * 24 * 60 * 60 * 1000
  ) {
    return
  }

  backupRunning = true
  const update = backgroundTask('自动备份')
  try {
    const dir = stored.autoBackupDir || defaultBackupDir()
    const result = await createScheduledBackup(db, kgHome(), dir)
    await pruneBackups(dir, 4)
    patchSettings({ lastAutoBackupAt: Date.now() })
    update('done', `已备份 ${result.manifest.sources} 篇资料`)
    new ElectronNotification({
      title: '自动备份完成',
      body: `${result.manifest.sources} 篇资料 · ${result.path}`,
    }).show()
  } catch (error) {
    update('failed', failureHint(error))
    console.error('[auto-backup] failed', error)
    backupCooldownUntil = Date.now() + 30 * 60_000
  } finally {
    backupRunning = false
  }
}

export function startBackupScheduler(): void {
  void maybeRunAutoBackup()
  const timer = setInterval(() => {
    void maybeRunAutoBackup()
  }, 60 * 60 * 1000)
  timer.unref()
  backgroundTimers.push(timer)
}

export function startWeeklyScheduler(): void {
  void maybeRunWeeklyBrief()
  const timer = setInterval(() => {
    void maybeRunWeeklyBrief()
  }, 60_000)
  timer.unref()
  backgroundTimers.push(timer)
}

/** 重启必须串行，否则连点两次「允许手机访问」会泄漏一个仍占端口的 server */
let captureRestartTail: Promise<void> = Promise.resolve()

export function restartCaptureServer(): Promise<void> {
  captureRestartTail = captureRestartTail.then(doRestartCaptureServer, doRestartCaptureServer)
  return captureRestartTail
}

export function captureStatus(id: string): CapturePhase | undefined {
  if (runningJob?.id === id) return 'running'
  if (pendingJobs.some(job => job.id === id)) return userPaused ? 'paused' : 'queued'
  const job = finishedJobs.find(item => item.id === id)
  if (!job) return undefined
  if (job.status === 'failed') return 'failed'
  return job.duplicates && !job.saved ? 'duplicate' : 'done'
}

export function enqueueCaptureRequest(request: CaptureRequest) {
  return request.kind === 'url'
    ? enqueueIngest({ kind: 'url', url: request.url }, request.title || request.url)
    : enqueueIngest({ kind: 'text', text: request.text, title: request.title || '手机保存' }, request.title || '手机保存')
}

export async function doRestartCaptureServer(): Promise<void> {
  try {
    await captureServer?.close()
  } catch {
    /* ignore */
  }
  captureServer = null
  try {
    const stored = readSettings()
    let token = stored.captureToken
    if (!token) {
      token = randomBytes(16).toString('hex')
      patchSettings({ captureToken: token })
    }
    captureServer = await startCaptureEndpoints({
      port: CAPTURE_PORT,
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
      status: captureStatus,
      onCapture: request => {
        const receipt = enqueueCaptureRequest(request)
        try {
          new ElectronNotification({
            title: '已加入采集队列',
            body: request.title || (request.kind === 'url' ? '网页链接' : '文字笔记'),
          }).show()
        } catch { /* 通知不可用不影响成功排队的回执 */ }
        return receipt
      },
    }, stored.lanCapture ? lanAddress() : null)
    if (stored.lanCapture && !captureServer.lanUrl)
      backgroundTask('启动手机采集')('failed', '本机可用，请检查局域网连接和端口')
  } catch (error) {
    backgroundTask('启动采集服务')('failed', '服务未启动，请检查端口和网络')
    console.error('[capture-server] failed to start', error)
  }
}

export function recoverStuckSources(): void {
  // 上次中断的暂存副本从未替换原资料，进入已有的回收流程，原始来源保持可见。
  db.run(`UPDATE source SET removed_at=? WHERE uri='retry:staged:' || id AND removed_at IS NULL`, Date.now())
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

export async function startLegacyUpgrade(): Promise<void> {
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

  const ok = await digestBatch('整理旧资料', pending, async id => {
    if (!db.get('SELECT 1 FROM source WHERE id=? AND removed_at IS NULL AND digest IS NULL', id)) return false
    return upgradeLegacySource(db, id, {
      runtime,
      modelRef: stored.fastModel,
      ...(canModel ? {} : { generateJson: noModel }),
    })
  })
  if (ok === pending.length) patchSettings({ legacyUpgradedAt: Date.now() })
}

export let researchSequence = 0

export function knownSourceUrls(): Set<string> {
  return new Set(
    [
      ...db.all<{ uri: string }>('SELECT uri FROM source').map((row) => row.uri),
      ...db
        .all<{ url: string }>('SELECT url FROM discovery_candidate WHERE ignored = 1')
        .map((row) => row.url),
    ].map((uri) => canonicalizeUrl(uri)),
  )
}

export async function searchResearchCandidates(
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
export async function searchZhihuCandidates(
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

export function candidateHostName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

/** 自动发现：优先掘金 / 知乎，再用网页搜索兜底；不收论文。 */
export async function searchDiscoveryCandidates(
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

export function recentDiscoveryUrls(days = 7): Set<string> {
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

export function feedPrefetch(): Promise<ResearchCandidate[]> {
  const stored = readSettings()
  const feeds = Array.from(
    new Set([...stored.discoveryFeeds, ...LONG_FORM_FEEDS]),
  )
  if (feeds.length === 0) return Promise.resolve([])
  return fetchFeedCandidates(feeds, 5)
}

/** 每日发现不再默认抓固定 RSS，只用用户自己添加的订阅。 */
export function customFeedPrefetch(): Promise<ResearchCandidate[]> {
  const feeds = readSettings().discoveryFeeds
  if (feeds.length === 0) return Promise.resolve([])
  return fetchFeedCandidates(feeds, 5)
}

export async function rankResearchCandidates(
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

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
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

export async function rollbackIngestedSource(sourceId: string): Promise<void> {
  const raw = sourceRawPath(db, sourceId)
  deleteSource(db, sourceId)
  await removeUnusedRaw(db, raw)
}

export async function ingestResearchCandidate(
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
// 查询向量缓存：来回改关键字时避免重复 embedding 调用（上限 200 条）
const queryVectorCache = new Map<string, Float32Array | null>()
function cacheQueryVector(key: string, value: Float32Array | null): void {
  if (queryVectorCache.size >= 200) {
    const oldest = queryVectorCache.keys().next().value
    if (oldest !== undefined) queryVectorCache.delete(oldest)
  }
  queryVectorCache.set(key, value)
}

export async function searchInboxWithSemantic(query: string, limit = 100): Promise<InboxItem[]> {
  const keyword = searchInbox(db, query, limit)
  // 纯关键词已经够用时不再花一次 embedding 调用。
  if (keyword.length >= 6 || query.trim().length < 2) return keyword
  try {
    const cacheKey = query.trim().toLowerCase()
    let vector = queryVectorCache.get(cacheKey)
    if (vector === undefined) {
      const context = modelContext()
      vector = await embedQuery(context.runtime, query)
      cacheQueryVector(cacheKey, vector)
    }
    if (!vector) return keyword
    const semantic = semanticSourceMatches(db, vector, Math.min(limit, 8))
    return mergeSemanticSources(db, keyword, semantic, limit)
  } catch {
    return keyword
  }
}


export function getMainWindow(): BrowserWindow | null {
  return mainWindow
}
export function setMainWindow(window: BrowserWindow | null): void {
  mainWindow = window
}
export function getCaptureServer(): CaptureServer | null {
  return captureServer
}
export function setCaptureServer(server: CaptureServer | null): void {
  captureServer = server
}
export function setQueuePaused(paused: boolean): void {
  queuePaused = paused
}
export function clearQueueState(): void {
  runningJob = null
  pendingJobs = []
  finishedJobs = []
  currentProgress=null
  lastBatch = null
}


export function nextResearchSequence(): number {
  researchSequence += 1
  return researchSequence
}

import { db } from './state.js'

export function isDiscoveryRunning(): boolean {
  return discoveryRunning
}
