// 从 index.ts 拆分出的 smoke / 截图运行器：仅在 process.argv 带对应 flag 时执行。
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
import { removeUnusedRaw } from '../core/db/delete-source.js'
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


import type { Db } from '../core/db/db.js'
import type { AiRuntime } from '../core/ai/models.js'
import type { ConcurrencySettings } from '../shared/protocol.js'
import type { DiscoverySeed } from '../shared/models.js'

export interface SmokeDeps {
  db: Db
  enqueueIngest: (input: IngestInput, label?: string) => { jobId: string }
  executeIngest: (
    input: IngestInput,
    onProgress: (event: ProgressEvent) => void,
    options?: { quickDigest?: boolean; maxPassages?: number; replacementFor?: string },
  ) => Promise<IngestBatchResult>
  modelContext: () => {
    runtime: AiRuntime
    fastModel: string
    strongModel: string
    demoMode: boolean
    concurrency: ConcurrencySettings
  }
  renderPage: (url: string) => Promise<string>
  fetchMedia: (url: string, referer?: string) => Promise<Buffer>
  asrConfig: () => { apiKey: string; baseUrl?: string } | undefined
  executeDiscovery: typeof import('./runtime.js').executeDiscovery
  jobSnapshot: () => IngestJobState
  knownSourceUrls: () => Set<string>
  queueDigest: (sourceId: string) => void
  searchResearchCandidates: (query: string, limit: number) => Promise<ResearchCandidate[]>
  rankResearchCandidates: (
    candidates: ResearchCandidate[],
    question: string,
    missing: string | undefined,
    runtime: AiRuntime,
    negative?: NegativeSignals,
  ) => Promise<ResearchCandidate[]>
}

let db!: Db
let enqueueIngest!: SmokeDeps['enqueueIngest']
let executeIngest!: SmokeDeps['executeIngest']
let modelContext!: SmokeDeps['modelContext']
let renderPage!: SmokeDeps['renderPage']
let fetchMedia!: SmokeDeps['fetchMedia']
let asrConfig!: SmokeDeps['asrConfig']
let executeDiscovery!: SmokeDeps['executeDiscovery']
let jobSnapshot!: SmokeDeps['jobSnapshot']
let knownSourceUrls!: SmokeDeps['knownSourceUrls']
let queueDigest!: SmokeDeps['queueDigest']
let searchResearchCandidates!: SmokeDeps['searchResearchCandidates']
let rankResearchCandidates!: SmokeDeps['rankResearchCandidates']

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

  // 必须实际启动，单纯检查 ffmpeg 文件存在无法发现打包路径错误。
  const { checkFfmpeg } = await import('../core/ingest/media.js')
  await checkFfmpeg()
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
    document.querySelector('.reader-tools button, .item-back')?.click()
    await sleep(600)
    const openLibraryTab = async (label, timeout = 5000) => {
      const tab = label === '列表' ? libraryNav :
        [...document.querySelectorAll('.nav-shortcut')].find(el => el.textContent?.trim() === label)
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
    const addButton = document.querySelector('.library-desk .head-actions .btn-primary')
    if (addButton?.getAttribute('aria-expanded') === 'false') addButton.click()
    await sleep(100)
    const inboxComposer = Boolean(document.querySelector('.inbox-composer:not([hidden])'))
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
    const noteBody = Boolean(document.querySelector('.note-detail .article-markdown')?.textContent?.trim())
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

    // 保存状态必须放在当前笔记内。展开导入区后，输入焦点和列表留白都应保留。
    document.querySelector('.note-edit .btn-primary')?.click()
    const noteStatus = await waitFor(() => document.querySelector('.note-saved'))
    document.querySelector('.notes-toolbar [aria-expanded]')?.click()
    await waitFor(() => document.activeElement?.matches('.note-import textarea'))
    const importPanel = document.querySelector('.note-import')
    const importBottom = importPanel?.getBoundingClientRect().bottom
    const firstNoteTop = document.querySelector('.note-row')?.getBoundingClientRect().top
    const savedBounds = noteStatus?.getBoundingClientRect()
    const headBounds = noteStatus?.closest('.note-row-head')?.getBoundingClientRect()
    const noteSaveLayout = Boolean(savedBounds && headBounds && savedBounds.height > 0 &&
      savedBounds.top >= headBounds.top && savedBounds.bottom <= headBounds.bottom &&
      savedBounds.right <= headBounds.right && savedBounds.left >= headBounds.left &&
      firstNoteTop - importBottom >= 16 && importPanel?.querySelector('.btn-primary:disabled') &&
      document.activeElement?.matches('.note-import textarea'))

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
    const saveDraftNote = [...document.querySelectorAll('.write-primary-actions button')].find(
      (button) => button.textContent?.trim() === '保存为笔记',
    )
    saveDraftNote?.click()
    await waitFor(() => document.querySelector('.write-autosave')?.textContent?.includes('已保存为笔记'))
    const writeStatus = document.querySelector('.write-autosave')
    const statusRect = writeStatus?.getBoundingClientRect()
    const stepsRect = document.querySelector('.write-stage')?.getBoundingClientRect()
    const actionsRect = document.querySelector('.write-draft-actions')?.getBoundingClientRect()
    const writeSaveLayout = Boolean(writeStatus?.textContent?.includes('已保存为笔记') &&
      statusRect.height > 0 && statusRect.top > stepsRect?.bottom && statusRect.bottom < actionsRect?.top)
    localStorage.removeItem('kg.writePreview')

    // 主题总览：自动归纳的主题、覆盖度和详情。
    await openLibraryTab('主题')
    await waitFor(() => document.querySelectorAll('.topic-card').length > 0, 8000)
    const topicCards = document.querySelectorAll('.topic-card').length
    const graphButton = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '看关系图',
    )
    graphButton?.click()
    await waitFor(() => Boolean(document.querySelector('.topic-graph')), 5000)
    document.querySelector('.topic-graph-node')?.dispatchEvent(new MouseEvent('click', {bubbles:true}))
    await waitFor(() => document.querySelector('.atlas-info .peek-text'), 3000)
    const topicGraphVisible = Boolean(document.querySelector('.topic-graph') && document.querySelector('.atlas-info .peek-text'))
    const listButton = [...document.querySelectorAll('.topics-view .page-head button')]
      .filter((button) => button.textContent?.trim() === '看列表')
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
      (document.querySelector('.view-feedback')?.textContent ?? '').includes('并入'),
    )
    const mergeDone = (document.querySelector('.view-feedback')?.textContent ?? '').includes(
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

    settingsNav?.click()
    await sleep(700)
    const showSettings = async (label) => {
      const button = [...document.querySelectorAll('.settings-index button')].find(el => el.textContent?.trim() === label)
      button?.click()
      await sleep(120)
      return document.querySelector('.settings-block:not([hidden])')
    }
    const includesButton = (block, label) => [...(block?.querySelectorAll('button') ?? [])].some(
      b => b.textContent?.trim() === label && b.getClientRects().length > 0)
    const translateToggle = Boolean((await showSettings('阅读与外观'))?.textContent?.includes('外文自动翻译'))
    const research = await showSettings('研究与订阅')
    const feedDiscoveryButton = includesButton(research, '扫描已存网站的订阅')
    const autoResearchToggle = Boolean(research?.textContent?.includes('证据不足自动补资料'))
    const transfers = await showSettings('导入与导出')
    const exportMarkdownButton = includesButton(transfers, '导出全部为 Markdown')
    const importButton = includesButton(transfers, '导入已有收藏')
    const similarSourcesButton = includesButton(await showSettings('资料与存储'), '检查相似来源')
    await showSettings('用量与预算')
    const budgetVisible=Boolean(await waitFor(()=>includesButton(document.querySelector('.settings-block:not([hidden])'),'保存预算'),2000))
    await showSettings('备份与恢复')
    const checkButton = document.querySelector('.library-check button')
    checkButton?.focus()
    const focused = document.activeElement === checkButton
    checkButton?.click()
    await sleep(0)
    const checking = checkButton?.disabled || document.querySelector('.library-check')?.innerText.includes('解码器可启动')
    const libraryCheck = Boolean(focused && checking && await waitFor(() =>
      document.querySelector('.library-check')?.innerText.includes('解码器可启动') && !checkButton?.disabled, 5000))
    await openLibraryTab('专题与复习')
    const deskButton = label => [...document.querySelectorAll('.desk button')].find(b=>b.innerText.trim()===label)
    const draftTabs = document.querySelectorAll('.desk-tabs button').length===3
    const field = document.querySelector('.desk-editor input')
    const initialDisabled = !!deskButton('保存专题')?.disabled
    if(field){
      field.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'研究专题测试')
      field.dispatchEvent(new Event('input',{bubbles:true}))
      await sleep(300)
      deskButton('保存专题')?.click()
    }
    const projectSaved=Boolean(await waitFor(()=>document.querySelector('.desk-entry')?.innerText.includes('研究专题测试'),2500))
    deskButton('复习')?.click()
    await sleep(300)
    const picker=document.querySelector('.desk-index [aria-expanded]')
    picker?.focus()
    picker?.click()
    await sleep(200)
    const reviewOpened=picker?.getAttribute('aria-expanded')==='true'
    picker?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
    await sleep(150)
    const reviewClosed=picker?.getAttribute('aria-expanded')==='false'
    deskButton('草稿')?.click()
    await sleep(200)
    const draftsVisible=!!document.querySelector('.desk-index')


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
      noteSaveLayout,
      writeSaveLayout,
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
      feedDiscoveryButton,
      translateToggle,
      similarSourcesButton,
      exportMarkdownButton,
      importButton,
      autoResearchToggle,
      budgetVisible,
      libraryCheck,
      draftTabs,
      initialDisabled,
      projectSaved,
      reviewOpened,
      reviewClosed,
      draftsVisible,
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
    noteSaveLayout: boolean
    writeSaveLayout: boolean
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
    feedDiscoveryButton: boolean
    translateToggle: boolean
    similarSourcesButton: boolean
    exportMarkdownButton: boolean
    importButton: boolean
    autoResearchToggle: boolean
    budgetVisible: boolean
    libraryCheck: boolean
    draftTabs: boolean
    initialDisabled: boolean
    projectSaved: boolean
    reviewOpened: boolean
    reviewClosed: boolean
    draftsVisible: boolean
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
      state.noteSaveLayout &&
      state.writeSaveLayout &&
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
      state.feedDiscoveryButton &&
      state.translateToggle &&
      state.similarSourcesButton &&
      state.exportMarkdownButton &&
      state.importButton &&
      state.budgetVisible &&
      state.libraryCheck &&
      state.draftTabs &&
      state.initialDisabled &&
      state.projectSaved &&
      state.reviewOpened &&
      state.reviewClosed &&
      state.draftsVisible &&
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
      { quickDigest: true, maxPassages: 40, replacementFor: row.id },
    )
    const receipt = batch.receipts[0]
    if (!receipt) {
      process.stdout.write(`CLEAN_ZHIHU_FAIL ${row.title ?? row.id}\n`)
      continue
    }
    await removeUnusedRaw(db, row.raw_path)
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
    fetchVideo: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
    fetchMedia,
    asr: asrConfig(),
  })
  await doc.cleanup?.()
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
    document.querySelector('.reader-tools button, .item-back')?.click()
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
    const noteBody = Boolean(document.querySelector('.note-detail .article-markdown')?.textContent?.trim())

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
  const existingConnections = readSettings().connections
  const demoConnection = (name: string) => ({
    id: existingConnections.find((connection) => connection.name === name)?.id,
  })
  saveConnection({
    ...demoConnection('opencode-go'),
    name: 'opencode-go',
    provider: 'opencode-go',
    apiKey: 'sk-demo',
    models: ['deepseek-v4.1-flash'],
  })
  saveConnection({
    ...demoConnection('backup'),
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
    backgroundColor: '#f5f5f3',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  await window.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
  await new Promise((resolve) => setTimeout(resolve, 1500))

  // 截图前核对页面身份。按钮顺序、保存状态或路由变动不能让上一屏冒充目标页面。
  const scenes: Record<string,string> = {
    '00-today':'.today-read-card', '00b-reading':'.item-view-reading', '00d-reading-hover':'.item-passage',
    '00c-reading-digest':'.item-digest-meta', '01-inbox':'.inbox-row', '02-item':'.item-view .item-title',
    '03-answer':'.answer-done', '04-settings':'.preferences', '05-settings-models':'.conn-grid',
    '05b-settings-discovery':'.preferences', '06-chips':'.model-search input', '07-threads':'.threads-view',
    '08-notes':'.notes-view', '08b-expanded':'.note-detail', '09-write':'.write-view .write-markdown',
    '09c-write-edit':'.write-editor-input', '09b-write-dark':'[data-theme=dark] .write-view',
    '10-topics':'.topic-card', '10b-topic-detail':'.topic-detail', '10c-topics-merge':'.topics-view',
    '10d-topics-graph':'.topic-graph-node', '11-discovery':'.thoughts-view', '12-weekly':'.weekly-view',
    '13-desk':'.desk-tabs button:nth-child(1)[aria-pressed=true]',
    '13-1':'.desk-tabs button:nth-child(2)[aria-pressed=true]',
    '13-2':'.desk-tabs button:nth-child(3)[aria-pressed=true]',
    '14-research':'.today-research-kicker','15-search':'.palette-input',
    '20-today-dark':'[data-theme=dark] .today-view', '21-item-dark':'[data-theme=dark] .item-view',
    '22-settings-dark':'[data-theme=dark] .preferences', '23-narrow':'.today-view',
  }
  const capture = async (name: string) => {
    const screen = name.replace(/\.png$/, '')
    const settingsLabel = screen.startsWith('settings-') ? screen.slice(9)
      : screen === '05-settings-models' ? '模型与服务' : screen === '05b-settings-discovery' ? '研究与订阅' : ''
    const selector = settingsLabel ? '.settings-index [aria-current=page]' : scenes[screen]
    if (!selector) throw Error(`缺少截图检查 ${screen}`)
    const state = await window.webContents.executeJavaScript(`(() => {
      const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find(row=>row.getClientRects().length>0)
      const actual = document.querySelector('.main .main-inner')?.className
      const main = document.querySelector('.main')
      return { found:Boolean(target), text:target?.textContent?.trim(), actual, overflow:main.scrollWidth-main.clientWidth }
    })()`)
    if (!state.found || (settingsLabel && state.text !== settingsLabel) || state.overflow > 1) {
      throw Error(`截图页面不符或存在横向溢出 ${name} ${state.actual} · ${state.overflow}px`)
    }
    const image = await window.webContents.capturePage()
    fs.writeFileSync(path.join(outDir, name), image.toPNG())
  }

  const clickNav = async (label: string) => {
    await window.webContents.executeJavaScript(
      `(() => {
        const items = [...document.querySelectorAll('.nav-item, .nav-shortcut')]
        const target = items.find((item) => item.textContent?.includes(${JSON.stringify(label)}))
        if (target) target.click()
        return Boolean(target)
      })()`,
    )
    await new Promise((resolve) => setTimeout(resolve, 700))
  }

  await window.webContents.executeJavaScript(
    `(() => {
      localStorage.setItem('kg.theme', 'light')
      localStorage.setItem('kg.tab', 'today')
      localStorage.setItem('kg.todayMode', 'read')
      localStorage.setItem('kg.readerMode', 'original')
      document.documentElement.dataset.theme = 'light'
      document.documentElement.style.colorScheme = 'light'
      return true
    })()`,
  )
  await clickNav('今天')
  await capture('00-today.png')
  await window.webContents.executeJavaScript("document.querySelector('.sidebar-search').click()")
  await new Promise(resolve => setTimeout(resolve, 400))
  await capture('15-search.png')
  await window.webContents.executeJavaScript("document.querySelector('.palette-backdrop').click()")
  await new Promise(resolve => setTimeout(resolve, 300))
  for (const [index, mode] of ['research', 'read'].entries()) {
    await window.webContents.executeJavaScript(`document.querySelectorAll('.today-mode-switch button')[${1 - index}].click()`)
    await new Promise(resolve => setTimeout(resolve, 500))
    if (mode === 'research') await capture('14-research.png')
  }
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
      document.querySelector('.reader-tools button, .item-back')?.click()
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 600))
  await clickNav('资料')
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
      document.documentElement.dataset.theme = 'dark'
      document.documentElement.style.colorScheme = 'dark'
      return true
    })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))
  await capture('09b-write-dark.png')
  await window.webContents.executeJavaScript(
    `(() => {
      document.documentElement.dataset.theme = 'light'
      document.documentElement.style.colorScheme = 'light'
      localStorage.removeItem('kg.writePreview')
      const back = [...document.querySelectorAll('.write-view .item-head-actions button')]
        .find(button => button.textContent?.trim()==='返回')
      if (!back) throw Error('未找到写作页的返回按钮')
      back.click()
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
  await clickNav('资料')
  await window.webContents.executeJavaScript(
    `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      document.querySelector('.library-desk .head-actions [aria-expanded=false]')?.click()
      await sleep(250)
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
  await new Promise(resolve => setTimeout(resolve, 650))
  if (!await window.webContents.executeJavaScript("Boolean(document.querySelector('.answer-question'))")) {
    throw Error('资料提问未打开回答页')
  }
  const heading = await window.webContents.executeJavaScript("document.querySelector('.answer-head')?.textContent || ''")
  if (!heading.includes('相关要点') || heading.includes('AI 综合')) throw Error('本地检索结果标题和来源不符')
  if (await window.webContents.executeJavaScript("Boolean(document.querySelector('.conflict-row'))"))
    throw Error('含义相近的示例原句不应标成观点冲突')
  await capture('03-answer.png')

  await clickNav('设置')
  await capture('04-settings.png')

  const settingsPage = async (label: string) => {
    await window.webContents.executeJavaScript(
      `[...document.querySelectorAll('.settings-index button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`,
    )
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  await settingsPage('模型与服务')
  await capture('05-settings-models.png')
  await window.webContents.executeJavaScript(
    `(async () => {
      const trigger = document.querySelector('.model-dropdown .ui-select-trigger:not(:disabled)')
      if (!trigger) return
      trigger.scrollIntoView({block:'center', behavior:'instant'})
      await new Promise(resolve => setTimeout(resolve, 150))
      trigger.click()
    })()`,
  )
  await new Promise(resolve => setTimeout(resolve, 450))
  if (!await window.webContents.executeJavaScript("document.activeElement.matches('.model-dropdown .model-search input')")) {
    throw Error('模型选择展开后搜索框未聚焦')
  }
  await capture('06-chips.png')
  await settingsPage('研究与订阅')
  await capture('05b-settings-discovery.png')
  for (const label of ['导入与导出', '资料与存储', '隐私与数据', '快捷键', '备份与恢复', '用量与预算', '自动周报', '关于忆所']) {
    await settingsPage(label)
    await capture(`settings-${label}.png`)
  }
  await settingsPage('阅读与外观')

  await clickNav('研究记录')
  await capture('07-threads.png')
  await clickNav('笔记')
  await capture('08-notes.png')
  await window.webContents.executeJavaScript("document.querySelector('.note-row-head')?.click()")
  await new Promise(resolve => setTimeout(resolve, 400))
  await capture('08b-expanded.png')
  await clickNav('专题与复习')
  await capture('13-desk.png')
  for (const index of [1, 2]) {
    await window.webContents.executeJavaScript(`document.querySelectorAll('.desk-tabs button')[${index}].click()`)
    await new Promise(resolve => setTimeout(resolve, 450))
    await capture(`13-${index}.png`)
  }
  await clickNav('本周')
  await capture('12-weekly.png')
  await clickNav('主题')
  await capture('10-topics.png')
  await window.webContents.executeJavaScript(
    `(() => {
      const graph = [...document.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '看关系图',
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
        .filter((button) => button.textContent?.trim() === '看列表')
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

  await clickNav('想法')
  await capture('11-discovery.png')

  // 深色回归:同一批关键视图再拍一遍,确认夜间不刺眼
  await window.webContents.executeJavaScript(
    `(() => {
      document.documentElement.dataset.theme = 'dark'
      document.documentElement.style.colorScheme = 'dark'
      return true
    })()`,
  )
  await clickNav('今天')
  await capture('20-today-dark.png')
  window.setSize(900, 760)
  await new Promise(resolve => setTimeout(resolve, 500))
  await capture('23-narrow.png')
  window.setSize(1400, 900)
  await clickNav('资料')
  await window.webContents.executeJavaScript(
    `(() => { document.querySelector('.inbox-row')?.click(); return true })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 900))
  await capture('21-item-dark.png')
  await window.webContents.executeJavaScript(
    `(() => { document.querySelector('.item-back')?.click(); return true })()`,
  )
  await new Promise((resolve) => setTimeout(resolve, 600))
  await clickNav('设置')
  await capture('22-settings-dark.png')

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

/** 命中任一 smoke flag 就执行并接管退出；返回是否已处理。 */
export async function runSmokeBranch(deps: SmokeDeps): Promise<boolean> {
  db = deps.db
  enqueueIngest = deps.enqueueIngest
  executeIngest = deps.executeIngest
  modelContext = deps.modelContext
  renderPage = deps.renderPage
  fetchMedia = deps.fetchMedia
  asrConfig = deps.asrConfig
  executeDiscovery = deps.executeDiscovery
  jobSnapshot = deps.jobSnapshot
  knownSourceUrls = deps.knownSourceUrls
  queueDigest = deps.queueDigest
  searchResearchCandidates = deps.searchResearchCandidates
  rankResearchCandidates = deps.rankResearchCandidates

  if (process.argv.includes('--smoke-test')) {
    try {
      await runSmokeTest()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
  }

  if (process.argv.includes('--weekly-smoke')) {
    try {
      await runWeeklySmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`WEEKLY_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
  }

  if (process.argv.includes('--clean-zhihu-sources')) {
    try {
      await runCleanZhihuSources()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`CLEAN_ZHIHU_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
  }

  if (process.argv.includes('--discovery-smoke')) {
    try {
      await runDiscoverySmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`DISCOVERY_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
  }

  if (process.argv.includes('--research-smoke')) {
    try {
      await runResearchSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`RESEARCH_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
  }

  if (process.argv.includes('--export-smoke')) {
    try {
      await runExportSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`EXPORT_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
  }

  if (process.argv.includes('--writing-smoke')) {
    try {
      await runWritingSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`WRITING_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
  }

  if (process.argv.includes('--video-smoke')) {
    try {
      await runVideoSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`VIDEO_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
  }

  if (process.argv.includes('--extract-smoke')) {
    try {
      await runExtractSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`EXTRACT_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
  }

  if (process.argv.includes('--embedding-smoke')) {
    try {
      await runEmbeddingSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`EMBEDDING_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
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
    return true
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
    return true
  }

  if (process.argv.includes('--ui-smoke')) {
    try {
      await runUiSmoke()
      app.exit(0)
    } catch (error) {
      process.stdout.write(`UI_SMOKE_FAIL ${String(error)}\n`)
      app.exit(1)
    }
    return true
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
    return true
  }
  return false
}
