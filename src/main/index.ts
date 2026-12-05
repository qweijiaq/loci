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
  renderPage,
  restartCaptureServer,
  searchResearchCandidates,
  setMainWindow,
  setQueuePaused,
  startBackupScheduler,
  startDiscoveryScheduler,
  startExtractiveRepair,
  startLegacyUpgrade,
  startTranslationScheduler,
  startWeeklyScheduler,
  waitForJobsIdle,
} from './runtime.js'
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
    if (getMainWindow() === window) setMainWindow(null)
  })
  return window
}



app.whenReady().then(async () => {
  registerMainIpc()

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

  setMainWindow(createWindow())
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
    if (BrowserWindow.getAllWindows().length === 0) setMainWindow(createWindow())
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
  markShuttingDown()
  setQueuePaused(true)
  for (const timer of backgroundTimers) {
    clearInterval(timer)
    clearTimeout(timer)
  }
  const finish = async () => {
    await waitForJobsIdle(15_000)
    try {
      await getCaptureServer()?.close()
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
