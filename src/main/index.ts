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
  nativeTheme,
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
import { db, initDb } from './state.js'
import {
  asrConfig,
  backgroundTimers,
  enqueueIngest,
  executeDiscovery,
  executeIngest,
  fetchMedia,
  getCaptureServer,
  getMainWindow,
  jobSnapshot,
  markShuttingDown,
  knownSourceUrls,
  modelContext,
  queueDigest,
  rankResearchCandidates,
  recoverStuckSources,
  resumeTasks,
  renderPage,
  restartCaptureServer,
  searchResearchCandidates,
  setMainWindow,
  setQueuePaused,
  startBackupScheduler,
  startExtractiveRepair,
  startLegacyUpgrade,
  startTranslationScheduler,
  startWeeklyScheduler,
  waitForJobsIdle,
} from './runtime.js'
import { buildTranscriptDigest } from '../core/pipeline/transcript-digest.js'
import { generateReport } from '../core/report/report.js'
import { correctTranscriptTerms } from '../core/pipeline/transcript-correct.js'
import { cleanTranscript } from '../core/pipeline/transcript-clean.js'
import { registerMainIpc } from './ipc.js'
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
  maintainLibrary,
  pendingRepair,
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

app.setName('Loci')
loadDotEnv()
initDb()


process.on('uncaughtException', (error) => {
  console.error('[main] uncaughtException', error)
})
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection', reason)
})

/** 主进程后台定时器统一登记，退出时清理 */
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
        title: '已存入资料库',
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
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111111' : '#f5f5f3',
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
    if (getMainWindow() === window) setMainWindow(null)
  })
  return window
}



app.whenReady().then(async () => {
  // 先处理已有库中的异常。队列、清退和后台整理都不能抢在快照之前写入。
  const command = process.argv.some(arg =>
    ['--ingest', '--report', '--digest', '--clean-zhihu-sources', '--screenshot', '--smoke-test'].includes(arg)
    || arg.endsWith('-smoke'))
  let started = false
  function startServices() {
    if (started) return
    started = true
    registerCaptureShortcut()
    recoverStuckSources()
    resumeTasks()
    purgeExpiredDeleted(db)
    startWeeklyScheduler()
    startBackupScheduler()
    startTranslationScheduler()
    if (!readSettings().demoMode) void embedMissingClaims(db, getRuntime()).catch(() => {})
    void restartCaptureServer()
    void startLegacyUpgrade()
    void startExtractiveRepair()
  }
  registerMainIpc(startServices)
  const opening = maintainLibrary(db, kgHome())
  // 大库首次快照可能耗时数秒。此时先展示进度，等事务结束后再进入工作区。
  const showProgress = setTimeout(() => {
    if (!command && !quitPrepared) setMainWindow(createWindow())
  }, 500)
  const maintenance = await opening
  clearTimeout(showProgress)
  if (quitPrepared) return
  const blocked = maintenance.status === 'blocked'
  if (blocked && command) {
    console.error(maintenance.error)
    app.exit(1)
    return
  }

  // 一次性入库（在 Electron 内运行，具备 FTS5）：npx electron dist/main/index.cjs --ingest '<url>'
  const ingestFlag = process.argv.indexOf('--ingest')
  if (ingestFlag >= 0 && process.argv[ingestFlag + 1]) {
    const target = process.argv[ingestFlag + 1]!
    try {
      const result = await executeIngest(
        /^https?:\/\//i.test(target) ? { kind: 'url', url: target } : { kind: 'file', path: target },
        (event) => process.stdout.write(`[${event.stage}] ${event.message}\n`),
      )
      const receipt = result.receipts[0]
      process.stdout.write(
        `INGEST_RESULT ${JSON.stringify({
          ok: !!receipt,
          sourceId: receipt?.sourceId,
          title: receipt?.title,
          kind: receipt?.kind,
          passages: receipt?.passages,
          claims: receipt?.claimsKept,
          digest: receipt?.digest,
          failures: result.failures,
        })}\n`,
      )
      app.exit(receipt ? 0 : 1)
    } catch (error) {
      process.stdout.write(`INGEST_FAIL ${error instanceof Error ? error.message : String(error)}\n`)
      app.exit(1)
    }
    return
  }

  // 一次性生成精读报告：npx electron dist/main/index.cjs --report <sourceId>
  const reportFlag = process.argv.indexOf('--report')
  if (reportFlag >= 0 && process.argv[reportFlag + 1]) {
    const context = modelContext()
    try {
      const reportId = process.argv[reportFlag + 1]!
      await correctTranscriptTerms(db, reportId, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
      await cleanTranscript(db, reportId, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
      const doc = await generateReport(db, reportId, {
        runtime: context.runtime,
        modelRef: context.strongModel,
        onProgress: (message) => process.stdout.write(`[report] ${message}\n`),
      })
      process.stdout.write(
        `REPORT_RESULT ${JSON.stringify({
          ok: !!doc,
          sections: doc?.sections.length ?? 0,
          missingEntities: doc?.coverage.missingEntities.length ?? 0,
        })}\n`,
      )
      app.exit(doc ? 0 : 1)
    } catch (error) {
      process.stdout.write(`REPORT_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return
  }

  // 一次性重生成导读（不重跑 ASR）：npx electron dist/main/index.cjs --digest <sourceId>
  const digestFlag = process.argv.indexOf('--digest')
  if (digestFlag >= 0 && process.argv[digestFlag + 1]) {
    const sourceId = process.argv[digestFlag + 1]!
    const context = modelContext()
    try {
      await correctTranscriptTerms(db, sourceId, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
      await cleanTranscript(db, sourceId, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
      const digest = await buildTranscriptDigest(db, sourceId, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
      const source = db.get<{ title: string | null; status: string; meta: string | null; digest: string | null }>(
        'SELECT title, status, meta, digest FROM source WHERE id = ?',
        sourceId,
      )
      process.stdout.write(
        `DIGEST_RESULT ${JSON.stringify({
          ok: !!digest,
          title: source?.title,
          status: source?.status,
          learnings: digest?.learnings.length ?? 0,
          facts: digest?.facts.length ?? 0,
          termCorrections: source?.meta ? (JSON.parse(source.meta).termCorrections?.length ?? 0) : 0,
        })}\n`,
      )
      app.exit(digest ? 0 : 1)
    } catch (error) {
      process.stdout.write(`DIGEST_FAIL ${error instanceof Error ? error.message : String(error)}\n`)
      app.exit(1)
    }
    return
  }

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

  if (!getMainWindow()) setMainWindow(createWindow())
  if (!blocked) startServices()

  app.on('activate', () => {
    if (quitPrepared) return
    // 后台采集也会创建隐藏窗口，不能用窗口总数判断主窗口是否存在。
    const main = getMainWindow()
    if (!main || main.isDestroyed()) {
      setMainWindow(createWindow())
      return
    }
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// before-quit 后窗口仍可以取消关闭。仅在全部窗口同意退出后停止服务，
// 最后在不可取消的 quit 事件中同步释放连接，避免唤起窗口时拿到已关闭的库。
let quitPrepared = false
let drained = false
app.on('will-quit', (event) => {
  if (drained) return
  event.preventDefault()
  if (quitPrepared) return
  quitPrepared = true
  globalShortcut.unregisterAll()
  markShuttingDown()
  setQueuePaused(true)
  for (const timer of backgroundTimers) {
    clearInterval(timer)
    clearTimeout(timer)
  }
  const finish = async () => {
    await waitForJobsIdle(15_000)
    await pendingRepair(db)
    try {
      await getCaptureServer()?.close()
    } catch {
      /* ignore */
    }
  }
  void finish().catch(error => console.error('[shutdown]', error)).finally(() => {
    drained = true
    setImmediate(() => app.quit())
  })
})

app.on('quit', () => {
  if (db.raw.isOpen) db.close()
})
