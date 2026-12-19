import { agenda, anchors, desk, getDraft, putDraft, revisions, saveAnchor, saveProject, saveReview, setBudget } from '../core/desk.js'
import { inspectBackup, libraryHealth } from './backup.js'
import { searchPage } from '../core/query/inbox.js'
import { manageTasks, resumeTasks, setRestoring } from './runtime.js'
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
import { deleteSource } from '../core/db/delete-source.js'
import { getFeedback, saveFeedback } from '../core/query/feedback.js'
import {
  currentJudgment,
  judgmentHistory,
  judgmentTimeline,
  saveJudgment,
} from '../core/query/judgments.js'
import { detectContradictions, sourceLinks } from '../core/query/links.js'
import { generateReport } from '../core/report/report.js'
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
  captureUrl,
  lanAddress,
  startCaptureServer,
  type CaptureServer,
} from './capture-server.js'
import {
  askContext,
  isDiscoveryRunning,
  broadcastDiscovery,
  broadcastJobs,
  clearQueueState,
  COMPARE_QUESTION,
  enqueueIngest,
  executeDiscovery,
  feedPrefetch,
  getCaptureServer,
  getMainWindow,
  ingestResearchCandidate,
  jobSnapshotWithBatch,
  knownSourceUrls,
  maybeRunAutoBackup,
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

export function registerMainIpc(): void {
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
    capturePort: getCaptureServer()?.port ?? CAPTURE_PORT,
    captureUrl: captureUrl(getCaptureServer()?.port ?? CAPTURE_PORT, readSettings().lanCapture),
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
      onSuccess: (batch) => {
        // 重新整理会生成新 id 的记录：把「我的判断」和阅读位置迁过去，再删旧记录
        const newId = batch.receipts[0]?.sourceId
        if (newId && newId !== id) {
          try {
            db.run('UPDATE reading_state SET source_id = ? WHERE source_id = ?', newId, id)
            db.run('UPDATE judgment SET source_id = ? WHERE source_id = ?', newId, id)
          } catch {
            /* 迁移失败不阻断删除；用户判断最多失去阅读位置 */
          }
        }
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
  const answerControllers = new Map<number, AbortController>()
  ipcMain.handle(IPC.cancelAsk, (_event, seq: number) => {
    const controller = answerControllers.get(seq)
    if (!controller) return false
    controller.abort()
    answerControllers.delete(seq)
    return true
  })
  ipcMain.handle(IPC.ask, (event, question: string) => {
    const seq = ++askSequence
    const sender = event.sender
    const context = modelContext()
    const controller = new AbortController()
    answerControllers.set(seq, controller)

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
          if (streamEvent.type === 'done') answerControllers.delete(seq)
          if (!sender.isDestroyed()) sender.send(IPC.askEvent, { seq, ...streamEvent })
        },
        undefined,
        controller.signal,
      ).catch((error: unknown) => {
        answerControllers.delete(seq)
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

  const researchControllers = new Map<number, AbortController>()
  ipcMain.handle(IPC.cancelResearch, (_event, seq: number) => {
    const controller = researchControllers.get(seq)
    if (!controller) return false
    controller.abort()
    return true
  })
  ipcMain.handle(
    IPC.startResearch,
    (event, question: string, _scope?: AskScope, missing?: string) => {
      const seq = nextResearchSequence()
      const controller = new AbortController()
      researchControllers.set(seq, controller)
      const sender = event.sender
      setImmediate(() => {
        void (async () => {
          const context = modelContext()
          const useModel =
            hasUsableConnection(context.runtime) && !context.demoMode
          try {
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
    const seq = ++askSequence
    const controller = new AbortController()
    answerControllers.set(seq, controller)
    const emit = (event: AskEvent) => {
      if (!sender.isDestroyed()) sender.send(IPC.askEvent, event)
    }

    setImmediate(() => {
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
      })
    })
    return seq
  }

  ipcMain.handle(IPC.askInScope, (event, question: string, scope?: AskScope) => {
    const sender = event.sender
    const context = askContext()
    return startAnswerStream(sender, question, scope, (onEvent, signal) =>
      streamAnswer(question, context, onEvent, scope, signal),
    )
  })

  ipcMain.handle(IPC.compareSources, (event, sourceIds: string[]) => {
    const sender = event.sender
    const context = askContext()
    const ids = Array.from(new Set(sourceIds.filter(Boolean)))
    if (ids.length < 2) throw new Error('至少选择 2 条资料才能对比')
    return startAnswerStream(sender, COMPARE_QUESTION, { sourceIds: ids }, (onEvent, signal) =>
      streamAnswer(COMPARE_QUESTION, context, onEvent, { sourceIds: ids }, signal),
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
    (_event, options?: InboxOptions) =>
      listInbox(db, options),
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
  ipcMain.handle(IPC.itemDetail, (_event, id: string, preview?: boolean) => itemDetail(db, id, preview))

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
  ipcMain.handle(
    IPC.saveNote,
    (
      _event,
      input: { title: string; body: string; sourceIds?: string[]; threadId?: string },
    ) => saveNote(db, input),
  )
  ipcMain.handle(IPC.notes, (_event, sourceId?: string) => listNotes(db, undefined, sourceId))
  ipcMain.handle(
    IPC.updateNote,
    (_event, id: string, input: { title?: string; body?: string; addSource?: string }) => updateNote(db, id, input),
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
  ipcMain.handle(IPC.judgmentTimeline, () => judgmentTimeline(db))
  ipcMain.handle(IPC.sourceLinks, (_event, sourceId: string) => sourceLinks(db, sourceId))
  ipcMain.handle(IPC.thesisList, () => listTheses(db))
  ipcMain.handle(IPC.thesisDiscover, async () => {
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
  ipcMain.handle(IPC.thesisWrite, async (_event, thesisId: string) => {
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
  ipcMain.handle(IPC.thesisDecide, (_event, thesisId: string, decision: 'approved' | 'rejected') => ({
    ok: decideThesis(db, thesisId, decision),
  }))
  ipcMain.handle(IPC.thesisPromote, (_event, thesisId: string) => {
    const sourceId = promoteThesisToSource(db, thesisId)
    return sourceId ? { ok: true, sourceId } : { ok: false, message: '只有认可后的文章才能存回资料库' }
  })
  ipcMain.handle(IPC.reportStats, () => ({
    ready: db.get<{ n: number }>("SELECT COUNT(*) n FROM source WHERE removed_at IS NULL AND status = 'ready'")?.n ?? 0,
    withReport: db.get<{ n: number }>("SELECT COUNT(*) n FROM source WHERE removed_at IS NULL AND report IS NOT NULL")?.n ?? 0,
  }))
  ipcMain.handle(IPC.backfillReports, async (_event, limit = 5) => {
    const context = modelContext()
    if (context.demoMode || !hasUsableConnection(context.runtime)) {
      return { started: false, total: 0 }
    }
    const rows = db.all<{ id: string }>(
      "SELECT id FROM source WHERE removed_at IS NULL AND status = 'ready' AND report IS NULL ORDER BY fetched_at DESC LIMIT ?",
      Math.max(1, Math.min(20, limit)),
    )
    setImmediate(() => {
      void (async () => {
        let cursor = 0
        const workers = Array.from({ length: Math.min(2, rows.length) }, async () => {
          while (true) {
            const index = cursor++
            if (index >= rows.length) return
            const row = rows[index]!
            try {
              await generateReport(db, row.id, {
                runtime: context.runtime,
                modelRef: context.strongModel,
                fastModel: context.fastModel,
              })
            } catch {
              /* 单篇失败继续下一篇 */
            }
            broadcastDiscovery()
          }
        })
        await Promise.all(workers)
      })()
    })
    return { started: true, total: rows.length }
  })
  ipcMain.handle(IPC.generateReportNow, async (_event, sourceId: string) => {
    const context = modelContext()
    if (context.demoMode || !hasUsableConnection(context.runtime)) {
      return { ok: false, message: '生成精读报告需要可用的模型连接' }
    }
    try {
      const doc = await generateReport(db, sourceId, {
        runtime: context.runtime,
        modelRef: context.strongModel,
        fastModel: context.fastModel,
      })
      return doc ? { ok: true } : { ok: false, message: '正文太短或模型未能成文，可以稍后重试' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })

  ipcMain.handle(IPC.generateWeeklyBrief, async () => {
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
    const stamp = `${now.toISOString().slice(0, 10)}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
    const result = await createBackup(db, kgHome(), path.join(dir, `loci-manual-${stamp}.zip`))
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

  ipcMain.handle(IPC.work,async (_event, ...[action,input]:{[K in keyof Work]:[K,Work[K][0]]}[keyof Work])=>{
    switch(action){
      case 'desk': return desk(db)
      case 'agenda': return agenda(db)
      case 'pin': {
        db.run('INSERT INTO reflection(source_id,due) VALUES(?,?) ON CONFLICT(source_id) DO UPDATE SET due=excluded.due',input,Date.now())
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
      case 'health': return libraryHealth(db)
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

  ipcMain.handle(IPC.restoreLibrary, async (_event,token:string) => {
    if(!preview || token!==preview.token) throw new Error('请先预览备份')
    const {file,digest}=preview
    preview=undefined
    if(jobSnapshotWithBatch().pending.length||jobSnapshotWithBatch().running) throw new Error('请等待采集完成，或取消排队的任务')
    setRestoring(true)
    setQueuePaused(true)
    try {
      await waitForJobsIdle()
      const result = await restoreBackup(db, kgHome(), file,digest,rebindDb)
      rebindDb(result.db)
      recoverStuckSources()
      clearQueueState()
      resumeTasks()
      broadcastJobs()
      broadcastDiscovery()
      return { ok: true, manifest: result.manifest }
    } finally {
      setRestoring(false)
      setQueuePaused(false)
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
    discoveryOverview(db, isDiscoveryRunning()),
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
      if (isDiscoveryRunning()) return { started: false, message: 'AI 正在找资料，稍等' }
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

  ipcMain.handle(IPC.saveBody, (_event, id: string, text: string) =>
    saveBodyOverride(db, id, typeof text === 'string' ? text : ''),
  )
  ipcMain.handle(IPC.saveDigest, (_event, id: string, digest: SourceDigest) =>
    saveDigestEdit(db, id, digest),
  )
  ipcMain.handle(IPC.saveReport, (_event, id: string, report: ReportDoc) =>
    saveReportEdit(db, id, report),
  )

  ipcMain.handle(IPC.shareReport, (_event, id: string) =>
    publishReportShare(db, id, shareQiniuConfig()),
  )
  ipcMain.handle(IPC.shareReportImage, (_event, id: string) =>
    shareReportLongImage(db, id, shareQiniuConfig(), app.getPath('desktop')),
  )
  ipcMain.handle(IPC.testShare, () => testQiniu(shareQiniuConfig()))

  ipcMain.handle(IPC.regenerateDigest, async (_event, id: string) => {
    const context = modelContext()
    const source = db.get<{ kind: string }>('SELECT kind FROM source WHERE id = ?', id)
    // 音视频走转写管线：buildTranscriptDigest 会自己建 claim+存导读；
    // 基于 claim 的 generateDigest 对 0-claim 的视频永远返回 null。
    if (source && usesTranscriptPipeline(source.kind as SourceKind)) {
      try {
        await correctTranscriptTerms(db, id, {
          runtime: context.runtime,
          modelRef: context.strongModel,
        })
      } catch {
        /* 术语修正失败不阻断导读 */
      }
      try {
        await cleanTranscript(db, id, {
          runtime: context.runtime,
          modelRef: context.strongModel,
        })
      } catch {
        /* 整理失败退回原始转写 */
      }
      const digest = await buildTranscriptDigest(db, id, {
        runtime: context.runtime,
        modelRef: context.strongModel,
      })
      if (!digest) {
        db.run(
          `UPDATE source SET status = 'raw', status_error = '导读生成失败' WHERE id = ?`,
          id,
        )
        return { ok: false }
      }
      db.run(
        `UPDATE source SET status = 'ready', status_error = NULL, processed_at = ? WHERE id = ?`,
        Date.now(),
        id,
      )
      return { ok: true }
    }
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

  ipcMain.handle(
    IPC.previewProviderModels,
    (_event, input: { provider: string; baseUrl?: string; apiKey?: string }) =>
      previewProviderModels(input),
  )

  ipcMain.handle(IPC.pickFile, async () => {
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

  ipcMain.handle(IPC.pickFiles, async () => {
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

  ipcMain.handle(IPC.pickFolder, async () => {
    const window = BrowserWindow.getFocusedWindow() ?? getMainWindow()
    const options = { properties: ['openDirectory'] as Array<'openDirectory'> }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(IPC.readClipboard, () => electronClipboard.readText())
  ipcMain.handle(IPC.loadStarterPack, () => loadStarterPack(db))
}
