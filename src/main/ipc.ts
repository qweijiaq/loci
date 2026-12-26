import { agenda, anchors, desk, getDraft, putDraft, revisions, saveAnchor, saveProject, saveReview, setBudget } from '../core/desk.js'
import { inspectBackup, libraryHealth, lastRepair, maintainLibrary, pendingRepair } from './backup.js'
import { searchPage } from '../core/query/inbox.js'
import { isRestoring, manageTasks, resumeTasks, setRestoring } from './runtime.js'
import type { Work } from '../shared/desk.js'
import type { InboxOptions } from '../shared/models.js'
// IPC 通道注册：从 index.ts 拆出；运行时函数来自 runtime.ts，可变单例来自 state/runtime。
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
import { loadStarterPack } from '../core/starter-pack.js'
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
import {
  currentJudgment,
  judgmentHistory,
  judgmentTimeline,
  saveJudgment,
} from '../core/query/judgments.js'
import { detectContradictions, sourceLinks } from '../core/query/links.js'
import { runReportBatch } from '../core/report/batch.js'
import { reportRunning, generateReport } from '../core/report/report.js'
import {
  decideThesis,
  discoverTheses,
  listTheses,
  promoteThesisToSource,
  writeThesisArticle,
} from '../core/synthesis/thesis.js'
import { ingest } from '../core/pipeline/ingest.js'
import { cleanRawArticle } from '../core/ingest/clean.js'
import { extractPassage } from '../core/pipeline/extract.js'
import { digestSource } from '../core/pipeline/digest.js'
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
import { buildTranscriptDigest, usesTranscriptPipeline } from '../core/pipeline/transcript-digest.js'
import { correctTranscriptTerms } from '../core/pipeline/transcript-correct.js'
import { cleanTranscript } from '../core/pipeline/transcript-clean.js'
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
import { exportLibraryMarkdown,importMarkdownNotes } from './library-export.js'
import { publishReportShare, shareReportLongImage, testQiniu } from './share.js'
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
import { saveBodyOverride, saveDigestEdit, saveReportEdit } from '../core/query/edit.js'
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
  ReportDoc,
  ResearchAddedSource,
  ResearchCandidate,
  SourceDigest,
  SourceKind,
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
  shareQiniuConfig,
  webSearchConfig,
} from './settings.js'
import { listConnectionModels, previewProviderModels, testConnection } from './connectivity.js'
import {
  CAPTURE_PORT,
  lanAddress,
  startCaptureServer,
  type CaptureServer,
} from './capture-server.js'
import {
  askContext,
  isDiscoveryRunning,
  libraryJobsRunning,
  runDigestForSource,
  broadcastDiscovery,
  broadcastJobs,
  clearQueueState,
  COMPARE_QUESTION,
  enqueueIngest,
  enqueueCollection,
  collectionUrls,
  executeDiscovery,
  feedPrefetch,
  getCaptureServer,
  getMainWindow,
  ingestResearchCandidate,
  jobSnapshotWithBatch,
  knownSourceUrls,
  maybeRunAutoBackup,
  asrConfig,
  modelContext,
  persistAnswerThread,
  pumpJobs,
  rankResearchCandidates,
  recoverStuckSources,
  nextResearchSequence,
  restartCaptureServer,
  searchInboxWithSemantic,
  searchResearchCandidates,
  setQueuePaused,
  startDiscovery,
  translateSources,
  translationStats,
  waitForJobsIdle,
} from './runtime.js'
import { db, rebindDb } from './state.js'

export function registerMainIpc(startServices: () => void): void {
  // A restore must be exclusive from validation through rebinding. Otherwise a successful
  // write can land in the retired database while the replacement archive is being unpacked.
  let pendingCalls = 0
  const handle: typeof ipcMain.handle = (channel, listener) => {
    ipcMain.handle(channel, async (event, ...args) => {
      if (isRestoring()) throw new Error('正在恢复资料库，请完成后再试')
      if (channel === IPC.restoreLibrary && pendingCalls) {
        throw new Error('仍有操作在使用资料库，请等操作完成后再恢复')
      }
      pendingCalls++
      try {
        return await listener(event, ...args)
      } finally {
        pendingCalls--
      }
    })
  }

  handle(IPC.health, () => ({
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
    capturePort: getCaptureServer()?.port ?? CAPTURE_PORT,
    captureReady: Boolean(getCaptureServer()),
    captureUrl: getCaptureServer()?.lanUrl ?? '',
    lanCapture: readSettings().lanCapture,
    embeddingModel: pickEmbeddingProvider(getRuntime())?.modelRef ?? null,
  }))

  handle(IPC.saveSettings, async (_event, patch: SettingsPatch) => {
    const next = patchSettings(patch)
    if (typeof patch.lanCapture === 'boolean' || typeof patch.captureToken === 'string') {
      await restartCaptureServer()
      const server = getCaptureServer()
      const captureWarning = !server ? '设置已保存，采集服务未启动，请检查端口'
        : next.lanCapture && !server.lanUrl ? '设置已保存，手机尚未连通，请检查局域网和端口' : undefined
      if (patch.autoBackupEnabled === true) void maybeRunAutoBackup()
      return { ...publicSettings(), captureWarning }
    }
    if (patch.autoBackupEnabled === true) {
      void maybeRunAutoBackup()
    }
    return next
  })
  handle(IPC.saveConnection, (_event, input) => saveConnection(input))
  handle(IPC.deleteConnection, (_event, id: string) => deleteConnection(id))

  handle(IPC.ingest, (_event, input: IngestInput) => enqueueIngest(input))

  function inputFromSource(row: { uri: string; kind: string; raw_path: string }): IngestInput {
    if (/^https?:\/\//i.test(row.uri)) return { kind: 'url', url: row.uri }
    if (row.uri.startsWith('paste://')) {
      return { kind: 'text', text: fs.readFileSync(row.raw_path, 'utf8') }
    }
    return { kind: 'file', path: fs.existsSync(row.uri) ? row.uri : row.raw_path }
  }

  function reingestById(id: string): { jobId: string } {
    const row = db.get<{ uri: string; kind: string; raw_path: string; title: string | null }>(
      'SELECT uri,kind,raw_path,title FROM source WHERE id=? AND removed_at IS NULL', id,
    )
    if (!row) throw new Error('这条资源已经不存在了')
    return enqueueIngest(inputFromSource(row), row.title || row.uri, id)
  }

  handle(IPC.retrySource, (_event, id: string) => reingestById(id))

  let askSequence = 0
  const answerControllers = new Map<number, AbortController>()
  handle(IPC.cancelAsk, (_event, seq: number) => {
    const controller = answerControllers.get(seq)
    if (!controller) return false
    controller.abort()
    answerControllers.delete(seq)
    return true
  })
  handle(IPC.ask, (event, question: string) => {
    const context = askContext()
    return startAnswerStream(event.sender, question, undefined, (onEvent, signal) =>
      streamAnswer(question, context, onEvent, undefined, signal),
    )
  })

  const researchControllers = new Map<number, AbortController>()
  handle(IPC.cancelResearch, (_event, seq: number) => {
    const controller = researchControllers.get(seq)
    if (!controller || controller.signal.aborted) return false
    controller.abort()
    return true
  })
  handle(
    IPC.startResearch,
    (event, question: string, _scope?: AskScope, missing?: string) => {
      const seq = nextResearchSequence()
      const controller = new AbortController()
      researchControllers.set(seq, controller)
      const sender = event.sender
      setImmediate(() => {
        void (async () => {
          try {
            if (controller.signal.aborted) return
            const context = modelContext()
            const useModel = hasUsableConnection(context.runtime) && !context.demoMode
            await runResearch({
              signal: controller.signal,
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
                if (!controller.signal.aborted && !sender.isDestroyed()) {
                  sender.send(IPC.researchEvent, { seq, ...payload })
                }
              },
            })
          } catch (error) {
            if (!controller.signal.aborted && !sender.isDestroyed()) {
              sender.send(IPC.researchEvent, {
                seq,
                type: 'error',
                message: error instanceof Error ? error.message : String(error),
              })
            }
          } finally {
            researchControllers.delete(seq)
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
    run: (onEvent: (event: StreamEvent) => void, signal: AbortSignal) => Promise<void>,
  ): number {
    if (!question?.trim()) throw new Error('请先输入问题')
    const seq = ++askSequence
    const controller = new AbortController()
    answerControllers.set(seq, controller)
    const emit = (event: AskEvent) => {
      if (!sender.isDestroyed()) sender.send(IPC.askEvent, event)
    }

    setImmediate(() => {
      if (controller.signal.aborted) return
      let streamed = ''
      let claims: ClaimEvidence[] = []
      void run((streamEvent) => {
        if (controller.signal.aborted) return
        if (streamEvent.type === 'evidence') claims = streamEvent.claims
        else if (streamEvent.type === 'delta') streamed += streamEvent.text
        else if (streamEvent.type === 'done') {
          answerControllers.delete(seq)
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
      }, controller.signal).catch((error: unknown) => {
        answerControllers.delete(seq)
        if (controller.signal.aborted) return
        console.error('[answer-stream] failed', error)
        emit({
          seq,
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
      }).finally(() => { answerControllers.delete(seq) })
    })
    return seq
  }

  handle(IPC.askInScope, (event, question: string, scope?: AskScope) => {
    const sender = event.sender
    const context = askContext()
    return startAnswerStream(sender, question, scope, (onEvent, signal) =>
      streamAnswer(question, context, onEvent, scope, signal),
    )
  })

  handle(IPC.compareSources, (event, sourceIds: string[]) => {
    const sender = event.sender
    const context = askContext()
    const ids = Array.from(new Set(sourceIds.filter(Boolean)))
    if (ids.length < 2) throw new Error('至少选择 2 条资料才能对比')
    return startAnswerStream(sender, COMPARE_QUESTION, { sourceIds: ids }, (onEvent, signal) =>
      streamAnswer(COMPARE_QUESTION, context, onEvent, { sourceIds: ids }, signal),
    )
  })

  handle(IPC.dailyReadings, (_event, options?: { offset?: number }) =>
    dailyReadings(db, 3, options?.offset ?? 0),
  )
  handle(IPC.todayOverview, (_event, options?: { offset?: number }) =>
    todayOverview(db, options?.offset ?? 0),
  )
  handle(
    IPC.inbox,
    (_event, options?: InboxOptions) =>
      listInbox(db, options),
  )
  handle(IPC.searchInbox, (_event, query: string) =>
    searchInboxWithSemantic(query),
  )
  handle(IPC.globalSearch, async (_event, query: string) => {
    const q = query.trim()
    if (!q) return { sources: [], notes: [], threads: [] }
    return {
      sources: await searchInboxWithSemantic(q, 20),
      notes: searchNotes(db, q, 10),
      threads: searchThreads(db, q, 10),
    }
  })
  handle(IPC.itemDetail, (_event, id: string, preview?: boolean) => itemDetail(db, id, preview))

  handle(IPC.threads, () => listThreads(db))
  handle(IPC.thread, (_event, id: string) => getThread(db, id))
  handle(IPC.deleteThread, (_event, id: string) => deleteThread(db, id))

  handle(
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

  handle(
    IPC.draftArticle,
    (event, sourceIds: string[], outline: import('../shared/models.js').ArticleOutline, requestId:string) => {
      const context = modelContext()
      return draftArticle(db, sourceIds, outline, {
        runtime: context.runtime,
        modelRef: context.strongModel,
        onDelta: (delta) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send(IPC.writeEvent, { kind: 'draft', delta, requestId })
          }
        },
      })
    },
  )

  handle(IPC.auditArticle, (_event, sourceIds: string[], markdown: string) => {
    const context = modelContext()
    return auditArticle(db, sourceIds, markdown, {
      runtime: context.runtime,
      modelRef: context.strongModel,
    })
  })

  handle(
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

  handle(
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

  handle(
    IPC.rewriteSection,
    (
      event,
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
          onDelta: (delta) => {
            if (!event.sender.isDestroyed()) {
              event.sender.send(IPC.writeEvent, { kind: 'rewrite', delta })
            }
          },
        },
        mode,
      )
    },
  )

  handle(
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
      const win = getMainWindow()
      const result = win
        ? await dialog.showSaveDialog(win, options)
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
  handle(
    IPC.saveNote,
    (
      _event,
      input: { title: string; body: string; sourceIds?: string[]; threadId?: string },
    ) => saveNote(db, input),
  )
  handle(IPC.notes, (_event, sourceId?: string) => listNotes(db, undefined, sourceId))
  handle(
    IPC.updateNote,
    (_event, id: string, input: { title?: string; body?: string; addSource?: string }) => updateNote(db, id, input),
  )
  handle(IPC.deleteNote, (_event, id: string) => deleteNote(db, id))
  handle(IPC.searchNotes, (_event, query: string) => searchNotes(db, query))
  handle(IPC.searchMaterials, (_event, query: string) =>
    searchMaterials(db, query),
  )
  handle(
    IPC.saveFeedback,
    (
      _event,
      targetType: 'source' | 'thread' | 'candidate',
      targetId: string,
      value: -1 | 1,
      note?: string,
    ) => {
      if (value !== 1 && value !== -1) throw new Error('无效的反馈')
      const target = targetType === 'source' ? db.get('SELECT 1 FROM source WHERE id=? AND removed_at IS NULL', targetId)
        : targetType === 'thread' ? db.get('SELECT 1 FROM qa_thread WHERE id=?', targetId)
        : targetType === 'candidate' ? db.get('SELECT 1 FROM discovery_candidate WHERE id=?', targetId) : null
      if (!target) return false
      saveFeedback(db, targetType, targetId, value, note)
      return true
    },
  )
  handle(
    IPC.feedback,
    (_event, targetType: 'source' | 'thread' | 'candidate', targetId: string) =>
      getFeedback(db, targetType, targetId),
  )
  handle(IPC.saveJudgment, (_event, sourceId: string, text: string) =>
    saveJudgment(db, sourceId, text),
  )
  handle(IPC.judgments, (_event, sourceId: string) => judgmentHistory(db, sourceId))
  handle(IPC.judgmentTimeline, () => judgmentTimeline(db))
  handle(IPC.sourceLinks, (_event, sourceId: string) => sourceLinks(db, sourceId))
  handle(IPC.thesisList, () => listTheses(db))
  handle(IPC.thesisDiscover, async () => {
    const context = modelContext()
    if (context.demoMode || !hasUsableConnection(context.runtime)) {
      return { created: 0, message: '发现跨篇线索需要可用的模型连接' }
    }
    const created = await discoverTheses(db, {
      runtime: context.runtime,
      modelRef: context.fastModel,
    })
    return { created }
  })
  handle(IPC.thesisWrite, async (_event, thesisId: string) => {
    const context = modelContext()
    if (context.demoMode || !hasUsableConnection(context.runtime)) {
      return { ok: false, message: '写作需要可用的模型连接' }
    }
    const article = await writeThesisArticle(db, thesisId, {
      runtime: context.runtime,
      modelRef: context.strongModel,
      fastModel: context.fastModel,
    } as never)
    return article ? { ok: true } : { ok: false, message: '这次没写成，可以稍后重试' }
  })
  handle(IPC.thesisDecide, (_event, thesisId: string, decision: 'approved' | 'rejected') => ({
    ok: decideThesis(db, thesisId, decision),
  }))
  handle(IPC.thesisPromote, (_event, thesisId: string) => {
    const sourceId = promoteThesisToSource(db, thesisId)
    return sourceId ? { ok: true, sourceId } : { ok: false, message: '只有认可后的文章才能存回资料库' }
  })
  handle(IPC.reportStats, () => {
    const row = db.get<{ ready: number; withReport: number }>(
      "SELECT COUNT(*) ready, COUNT(report) withReport FROM source WHERE removed_at IS NULL AND status = 'ready'",
    )
    return row ?? { ready: 0, withReport: 0 }
  })
  let backfilling = false
  function progress(sender: WebContents, id: string, title: string, detail: string) {
    if (id && !sender.isDestroyed())
      sender.send(IPC.activity, {
        id, title, phase: 'running', time: Date.now(), detail,
        operation: title === '批量补齐精读' ? 'backfillReports' : 'generateReportNow',
      })
  }
  handle(IPC.backfillReports, async (event, limit = 5, id: string) => {
    const empty = { started: false, total: 0, completed: 0, failed: 0 }
    if (backfilling) return { ...empty, message: '上一批精读仍在生成' }
    const context = modelContext()
    if (context.demoMode || !hasUsableConnection(context.runtime))
      return { ...empty, message: '请先连接可用的模型并退出演示模式' }
    const target = db
    const rows = target.all<{ id: string }>(
      "SELECT id FROM source WHERE removed_at IS NULL AND status = 'ready' AND report IS NULL ORDER BY fetched_at DESC LIMIT ?",
      Math.max(1, Math.min(20, Math.floor(limit) || 5)),
    ).filter(row => !reportRunning(target, row.id))
    if (!rows.length) return empty
    backfilling = true
    try {
      const result = await runReportBatch(rows, context.concurrency.backfill, async sourceId => {
        if (!target.get("SELECT 1 FROM source WHERE id=? AND removed_at IS NULL AND status='ready' AND report IS NULL", sourceId))
          return false
        const doc = await generateReport(target, sourceId, {
          runtime: context.runtime,
          modelRef: context.strongModel,
          fastModel: context.fastModel,
        })
        return !!doc
      }, ({ completed, failed, total }) => {
        progress(event.sender, id, '批量补齐精读', `已处理 ${completed + failed} / ${total} 篇，失败 ${failed} 篇`)
      })
      broadcastDiscovery()
      return { started: true, ...result }
    } finally {
      backfilling = false
    }
  })
  handle(IPC.generateReportNow, async (event, sourceId: string, id: string) => {
    const context = modelContext()
    if (context.demoMode || !hasUsableConnection(context.runtime)) {
      return { ok: false, message: '生成精读报告需要可用的模型连接' }
    }
    try {
      let message = '正文太短或模型未能成文，可以稍后重试'
      const doc = await generateReport(db, sourceId, {
        runtime: context.runtime,
        modelRef: context.strongModel,
        fastModel: context.fastModel,
        onProgress: detail => progress(event.sender, id, '生成精读', detail),
        onUnavailable: reason => { message = reason },
      })
      return doc ? { ok: true } : { ok: false, message }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })

  handle(IPC.generateWeeklyBrief, async () => {
    const context = modelContext()
    if (context.demoMode || !hasUsableConnection(context.runtime)) {
      return { ok: false, message: '生成周报需要可用的模型连接' }
    }
    try {
      const brief = await runWeeklyBrief(db, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
      if (!brief) return { ok: false, message: '最近 7 天没有可回顾的内容' }
      return { ok: true, title: brief.title, markdown: brief.markdown }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })
  handle(
    IPC.saveReadingState,
    (
      _event,
      sourceId: string,
      passageId: string | null,
      mode: 'original' | 'zh' | 'bilingual',
    ) => saveReadingState(db, sourceId, passageId, mode),
  )
  handle(IPC.translatePassages, (_event, passageIds: string[]) => {
    const context = modelContext()
    return translatePassages({
      db,
      runtime: context.runtime,
      modelRef: context.fastModel,
      passageIds,
    })
  })
  handle(IPC.previewCollectionImport, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? getMainWindow()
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
    return buildImportPreview(parsed.kind, parsed.items, collectionUrls())
  })
  handle(
    IPC.runCollectionImport,
    (
      _event,
      items: import('../shared/models.js').CollectionImportItem[],
      onlyUnread = false,
    ) => enqueueCollection(items, onlyUnread),
  )
  handle(IPC.exportLibrary, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? getMainWindow()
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
    const stamp = [now.getFullYear(), now.getMonth()+1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-')
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(n => String(n).padStart(2, '0')).join('')
    const name = `loci-manual-${stamp}-${time}-${ulid().slice(-8)}.zip`
    const result = await createBackup(db, kgHome(), path.join(dir, name))
    return { ok: true, path: result.path, manifest: result.manifest }
  }

  handle(IPC.backupLibrary, async () => manualBackupToFile())

  handle(IPC.backupToAutoDir, async () => {
    const stored = readSettings()
    const dir = stored.autoBackupDir || defaultBackupDir()
    const result = await createScheduledBackup(db, kgHome(), dir)
    await pruneBackups(dir, 4)
    patchSettings({ lastAutoBackupAt: Date.now() })
    return { ok: true, path: result.path, manifest: result.manifest }
  })

  handle(IPC.chooseBackupDir, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? getMainWindow()
    const selected = window
      ? await dialog.showOpenDialog(window, { title: '选择备份目录', properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ title: '选择备份目录', properties: ['openDirectory', 'createDirectory'] })
    const dir = selected.filePaths[0]
    if (selected.canceled || !dir) return { ok: false }
    return { ok: true, path: dir }
  })

  let preview: {token:string;file:string;digest:string}|undefined
  async function chooseBackup() {
    const window = BrowserWindow.getFocusedWindow() ?? getMainWindow()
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
    if (selected.canceled || !file) return null
    const {manifest,digest}=await inspectBackup(file)
    preview={token:ulid(),file,digest}
    return {...manifest,token:preview.token}
  }

  handle(IPC.work,async (_event, ...[action,input]:{[K in keyof Work]:[K,Work[K][0]]}[keyof Work])=>{
    switch(action){
      case 'desk': return desk(db)
      case 'agenda': return agenda(db)
      case 'pin': {
        const result = db.run(
          `INSERT INTO reflection(source_id,due) SELECT id,? FROM source WHERE id=? AND removed_at IS NULL
           ON CONFLICT(source_id) DO UPDATE SET due=excluded.due`, Date.now(), input,
        )
        if (!result.changes) throw new Error('资料已移走或不存在，未加入复习')
        return
      }
      case 'suggest': return searchPage(db,{query:input,limit:12}).items.map(s=>({id:s.id,title:s.title||s.uri}))
      case 'links': {
        const ids=JSON.stringify(input)
        const sources=db.all("SELECT id,coalesce(title_zh,title,uri) title,fetched_at stamp FROM source WHERE removed_at IS NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY fetched_at DESC",ids)
        const notes=db.all("SELECT id,title FROM note WHERE EXISTS (SELECT 1 FROM json_each(source_ids) WHERE value IN (SELECT value FROM json_each(?))) ORDER BY updated_at DESC",ids)
        return {sources,notes}
      }
      case 'review': return saveReview(db,input)
      case 'dossier': return saveProject(db,input)
      case 'versions': return revisions(db,input)
      case 'draft': return getDraft(db,input.key)
      case 'putDraft': return putDraft(db,input)
      case 'anchors': return anchors(db,input)
      case 'anchor': return saveAnchor(db,input)
      case 'price': return setBudget(db,input)
      case 'repairStatus':
        await pendingRepair(db)
        return lastRepair(db)
      case 'revealRepair': {
        const file = lastRepair(db)?.backup
        if (!file || !fs.existsSync(file)) throw new Error('找不到修复前备份')
        shell.showItemInFolder(file)
        return
      }
      case 'diagnostics': {
        const { checkFfmpeg } = await import('../core/ingest/media.js')
        const { failureKind } = await import('../core/tasks.js')
        const { isConnectionUsable } = await import('../core/ai/models.js')
        const context = modelContext()
        const ffmpeg = await checkFfmpeg().then(() => '解码器可启动', () => '解码器不可用，请重新安装应用')
        const asr = asrConfig()
        const model = context.runtime.connections.find(c => c.name === context.strongModel.split(':')[0])
        const rows = [
          ffmpeg,
          asr ? `转写已配置 · ${asr.model}` : '转写未配置，请在模型与服务中启用阿里云百炼',
          context.demoMode ? '演示模式已开启，未调用文本模型' :
            model && isConnectionUsable(model) ? '文本模型已配置，可在模型与服务中测试连接' : '请在模型与服务中检查文本模型和密钥',
        ]
        const errors = db.all<{ error: string }>("SELECT error FROM capture_task WHERE state='failed' AND error IS NOT NULL")
        const counts = new Map<string, number>()
        for (const { error } of errors) {
          const kind = failureKind(error)
          counts.set(kind, (counts.get(kind) ?? 0) + 1)
        }
        for (const [kind, count] of counts) rows.push(`${count} 个失败任务 · ${kind}`)
        return rows
      }
      case 'health': {
        const report = await maintainLibrary(db, kgHome())
        if (report.status !== 'blocked') startServices()
        return libraryHealth(db, report)
      }
      case 'tasks': return manageTasks(input)
      case 'previewBackup': return chooseBackup()
      case 'importNotes': return importMarkdownNotes(db,input)
      case 'search': {
        const page=searchPage(db,input)
        if(input.query && page.total<6 && !input.offset && !input.kind && !input.since && !input.status && !input.origin && !input.opened){
          const more=await searchInboxWithSemantic(input.query)
          for(const item of more)if(item.matchKind==='semantic'&&!page.items.some(i=>i.id===item.id))page.items.push(item)
          page.total=page.items.length
        }
        return page
      }
      default: throw new Error('未知操作')
    }
  })

  handle(IPC.restoreLibrary, async (_event, token: string, drafts?: Record<string, string>) => {
    if(!preview || token!==preview.token) throw new Error('请先预览备份')
    const {file,digest}=preview
    if (libraryJobsRunning() || reportRunning(db) || backfilling || answerControllers.size || researchControllers.size || isDiscoveryRunning())
      throw new Error('仍有任务在使用资料库，请在操作记录中确认完成后再恢复')
    if(jobSnapshotWithBatch().pending.length||jobSnapshotWithBatch().running) throw new Error('请等待采集完成，或取消排队的任务')
    preview = undefined
    setRestoring(true)
    setQueuePaused(true)
    try {
      await waitForJobsIdle()
      const result = await restoreBackup(db, kgHome(), file, digest, rebindDb, drafts)
      rebindDb(result.db)
      recoverStuckSources()
      clearQueueState()
      startServices()
      resumeTasks()
      broadcastJobs()
      broadcastDiscovery()
      return { ok: true, manifest: result.manifest, draftArchive: result.draftArchive }
    } finally {
      setRestoring(false)
      setQueuePaused(false)
      void pumpJobs()
    }
  })

  handle(IPC.similarSources, async () => {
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
  handle(IPC.mergeSources, async (_event, intoId: string, fromId: string) => {
    const result = mergeSources(db, intoId, fromId)
    await removeUnusedRaw(db, result.rawPath)
    return { moved: result.moved }
  })
  handle(IPC.discoveryOverview, () =>
    discoveryOverview(db, isDiscoveryRunning()),
  )
  handle(IPC.runDiscovery, () => executeDiscovery('manual'))
  handle(IPC.discoveryFeedSuggestions, () =>
    discoverFeedsFromLibrary(db, readSettings().discoveryFeeds),
  )
  handle(IPC.translationStatus, () => translationStats())
  handle(IPC.translateNow, async () => {
    const result = await translateSources(10, true)
    return { ...translationStats(), ...result }
  })
  handle(
    IPC.ignoreDiscoveryCandidate,
    (_event, id: string, ignored: boolean) => {
      if (!setDiscoveryCandidateIgnored(db, id, ignored)) return { ok: false, message: '这条推荐已不存在' }
      broadcastDiscovery()
      return { ok: true }
    },
  )
  handle(
    IPC.researchTopicGap,
    (_event, conceptId: string, slot: import('../shared/models.js').CoverageSlot) => {
      if (isDiscoveryRunning()) return { started: false, message: 'AI 正在找资料，稍等' }
      const seed = gapSeedForConcept(db, conceptId, slot)
      if (!seed) return { started: false, message: '这个缺口已经被补上或主题不存在' }
      return executeDiscovery('manual', seed)
    },
  )
  handle(IPC.ingestDiscoveryCandidate, async (_event, id: string) => {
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
  handle(IPC.topicOverview, () => topicOverview(db))
  handle(IPC.topicGraph, () => topicGraph(db))
  handle(IPC.topicMergeSuggestions, () => suggestTopicMerges(db))
  handle(IPC.mergeTopics, (_event, targetId: string, memberIds: string[]) =>
    mergeTopics(db, targetId, memberIds),
  )
  handle(IPC.conceptDetail, (_event, conceptId: string) =>
    conceptDetail(db, conceptId),
  )
  handle(IPC.claim, (_event, id: string) => claimById(db, id))

  handle(IPC.deleteResource, async (_event, id: string) => {
    return { ok: softDeleteResource(db, id) }
  })
  handle(IPC.deletedList, () => listDeleted(db))
  handle(IPC.restoreDeleted, async (_event, id: string) => {
    return { ok: restoreSource(db, id) }
  })
  handle(IPC.purgeDeleted, (_event, id: string) =>
    deleteResource(db, id, { onlyRemoved: true }),
  )

  handle(IPC.saveBody, (_event, id: string, text: string) =>
    saveBodyOverride(db, id, text),
  )
  handle(IPC.saveDigest, (_event, id: string, digest: SourceDigest) =>
    saveDigestEdit(db, id, digest),
  )
  handle(IPC.saveReport, (_event, id: string, report: ReportDoc) =>
    saveReportEdit(db, id, report),
  )

  handle(IPC.shareReport, (_event, id: string) =>
    publishReportShare(db, id, shareQiniuConfig()),
  )
  handle(IPC.shareReportImage, (_event, id: string) =>
    shareReportLongImage(db, id, shareQiniuConfig(), app.getPath('desktop')),
  )
  handle(IPC.testShare, () => testQiniu(shareQiniuConfig()))

  handle(IPC.regenerateDigest, (_event, id: string) => runDigestForSource(id, async () => {
    const context = modelContext()
    const source = db.get<{ kind: SourceKind; status: string }>(
      'SELECT kind,status FROM source WHERE id=? AND removed_at IS NULL', id)
    const before = digestSource(db, id)
    if (!source || !before) throw new Error('资料已移走或不存在')
    if (source.status === 'processing') throw new Error('这份资料正在整理中，请稍后再试')
    if (context.demoMode || !hasUsableConnection(context.runtime))
      throw new Error('生成导读需要可用的模型连接，请退出演示模式后再试')
    const skipped = { ok: false, message: '未生成新导读，已有内容已保留。请检查资料或稍后重试。' }
    if (usesTranscriptPipeline(source.kind)) {
      const options = { runtime: context.runtime, modelRef: context.strongModel }
      const changed = () => {
        const current = digestSource(db, id)
        return !current || current.digest !== before.digest || current.digest_edited_at !== before.digest_edited_at ||
          current.body_override !== before.body_override
      }
      // 保留音视频手改正文，已有整理稿可在本次清理失败时继续使用。
      if (!before.body_override) {
        await correctTranscriptTerms(db, id, options)
        if (changed()) return skipped
        await cleanTranscript(db, id, options)
        if (changed()) return skipped
      }
      if (!await buildTranscriptDigest(db, id, options)) return skipped
      const result = db.run(
        `UPDATE source SET status='ready',status_error=NULL,processed_at=? WHERE id=? AND removed_at IS NULL`,
        Date.now(), id)
      return result.changes ? { ok: true } : skipped
    }
    const ok = await upgradeLegacySource(db, id, { runtime: context.runtime, modelRef: context.fastModel })
    if (!ok) return skipped
    const row = db.get<{digest_model:string}>('SELECT digest_model FROM source WHERE id=?', id)
    return { ok: true, extractive: row?.digest_model === 'extractive' }
  }))

  handle(IPC.jobState, () => jobSnapshotWithBatch())

  handle(IPC.revealSource, (_event, id: string) => {
    const file = sourceRawPath(db, id)
    if (!file || !fs.existsSync(file)) throw new Error('原文件已移走或不存在')
    shell.showItemInFolder(file)
  })

  handle(IPC.openExternal, (_event, url: string) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || !URL.canParse(url)) {
      throw new Error('仅支持打开有效的网页链接')
    }
    return shell.openExternal(url)
  })

  handle(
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

  handle(IPC.listConnectionModels, (_event, id: string) => {
    const connection = connectionRuntime(id)
    if (!connection) {
      return { provider: '', models: [], source: 'catalog', note: '连接不存在' }
    }
    return listConnectionModels(connection)
  })

  handle(
    IPC.previewProviderModels,
    (_event, input: { provider: string; baseUrl?: string; apiKey?: string }) =>
      previewProviderModels(input),
  )

  handle(IPC.pickFile, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? getMainWindow()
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

  handle(IPC.pickFiles, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? getMainWindow()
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

  handle(IPC.pickFolder, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? getMainWindow()
    const options = { properties: ['openDirectory'] as Array<'openDirectory'> }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  handle(IPC.readClipboard, () => electronClipboard.readText())
  handle(IPC.loadStarterPack, () => loadStarterPack(db))
}
