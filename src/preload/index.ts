import { answerHeading } from '../shared/evidence.js'
import type { InboxOptions } from '../shared/models.js'
import { contextBridge, ipcRenderer, webUtils } from 'electron'

import {
  IPC,
  type AskEvent,
  type ConnectionInput,
  type IngestInput,
  type KgApi,
  type SettingsPatch,
  type WriteStreamEvent,
} from '../shared/protocol.js'
import type { AskScope, ReportDoc, SourceDigest } from '../shared/models.js'

import type { ResearchEvent } from '../shared/protocol.js'
import { describeOperation, failureHint, outcome, type Activity } from '../shared/operations.js'

const observers = new Set<(event: Activity) => void>()
function publish(event: Activity) {
  for (const observer of observers) {
    try { observer(event) } catch { /* 窗口销毁时，观察者不应改变真实操作的结果 */ }
  }
}
ipcRenderer.on(IPC.activity, (_event, activity: Activity) => publish(activity))

// 问答和研究的 invoke 只返回序号，必须等同序号流的终态。即使结果先于 invoke 到达也不能丢失。
const streams = new Map<string, Activity>()
const earlyResults = new Map<string, Pick<Activity, 'phase' | 'detail'>>()
function endStream(key: string, result: Pick<Activity, 'phase' | 'detail'>) {
  const active = streams.get(key)
  if (!active) {
    earlyResults.set(key, result)
    if (earlyResults.size > 32) earlyResults.delete(earlyResults.keys().next().value!)
    return
  }
  streams.delete(key)
  publish({ ...active, ...result, time: Date.now() })
}
ipcRenderer.on(IPC.askEvent, (_event, event: AskEvent) => {
  if (event.type === 'error') endStream('ask:' + event.seq, { phase: 'failed', detail: failureHint(event.message) })
  if (event.type === 'done') {
    const incomplete = event.origin === 'interrupted' || event.origin === 'fallback'
    endStream('ask:' + event.seq, {
      phase: incomplete || !event.threadId ? 'partial' : 'done',
      detail: answerHeading[event.origin] + (event.threadId ? '，已存入研究记录' : '，未写入研究记录'),
    })
  }
})
ipcRenderer.on(IPC.researchEvent, (_event, event: ResearchEvent) => {
  const key = 'research:' + event.seq
  if (event.type === 'error') endStream(key, { phase: 'failed', detail: failureHint(event.message) })
  if (event.type === 'done') endStream(key, {
    phase: event.failed ? event.added?.length ? 'partial' : 'failed' : 'done',
    detail: `新增 ${event.added?.length ?? 0} 份，跳过 ${event.skipped ?? 0} 份，失败 ${event.failed ?? 0} 份`,
  })
  if (event.type === 'ingest' && streams.has(key) && event.total) {
    publish({ ...streams.get(key)!, detail: `整理资料 ${event.index ?? 0} / ${event.total}` })
  }
})

// 不把草稿标题、来源 ID 和查询词写入操作记录。只在预加载进程内维护有界的序号表。
const targets = new Map<string, number>()
let lastTarget = 0
function targetFor(key: string, args: unknown[]) {
  let value: unknown
  switch (key) {
    case 'putDraft': case 'draft':
      value = (args[1] as { key?: string })?.key
      break
    case 'updateNote': case 'saveReadingState': case 'claim': case 'itemDetail':
    case 'regenerateDigest': case 'saveJudgment': case 'saveBody': case 'generateReportNow':
    case 'cancelAsk': case 'cancelResearch':
      value = args[0]
      break
    default: return
  }
  if (typeof value !== 'string' && typeof value !== 'number') return
  const id = key + ':' + value
  const target = targets.get(id) ?? ++lastTarget
  targets.delete(id)
  targets.set(id, target)
  if (targets.size > 128) targets.delete(targets.keys().next().value!)
  return target
}

let sequence = 0
async function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  const op = describeOperation(channel, args)
  const id = 'invoke:' + ++sequence
  const quiet = op.mode === 'read' || op.mode === 'auto'
  const activity: Activity = { id, title: op.title, operation: op.key, target: targetFor(op.key, args), phase: 'running', time: Date.now(), quiet }
  let visible = false
  // 发现任务由主进程从开始到完成持续推送同一条进度。
  const discovery = channel === IPC.runDiscovery || channel === IPC.researchTopicGap
  const timer = discovery ? undefined : setTimeout(() => {
    visible = true
    publish(activity)
  }, quiet ? 450 : 160)
  try {
    const withProgress = channel === IPC.generateReportNow || channel === IPC.backfillReports
    const result: T = await ipcRenderer.invoke(channel, ...(withProgress ? [...args, id] : args))
    if (op.mode === 'stream') {
      const key = (channel === IPC.startResearch ? 'research:' : 'ask:') + result
      streams.set(key, activity)
      const early = earlyResults.get(key)
      if (early) {
        earlyResults.delete(key)
        endStream(key, early)
      } else publish(activity)
    } else {
      if ((channel === IPC.cancelAsk || channel === IPC.cancelResearch) && result === true) {
        endStream((channel === IPC.cancelAsk ? 'ask:' : 'research:') + args[0], { phase: 'cancelled' })
      }
      const status = outcome(op, result)
      // 入队后的实际结果、长任务结束由主进程推送。静默回执也可解除先前失败的提醒。
      const handedOff = op.mode === 'queue' || discovery
      if (visible || status.phase !== 'done' || !handedOff) {
        publish({ ...activity, ...status, time: Date.now(), quiet: quiet && status.phase === 'done' })
      }
    }
    return result
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    publish({ ...activity, phase: 'failed', detail: failureHint(cleaned), time: Date.now(), quiet: false })
    throw new Error(cleaned || raw)
  } finally {
    clearTimeout(timer)
  }
}

const api: KgApi = {
  onOperation: callback => {
    observers.add(callback)
    return () => { observers.delete(callback) }
  },
  work: (action,input) => invoke(IPC.work,action,input),
  health: () => invoke(IPC.health),
  saveSettings: (patch: SettingsPatch) => invoke(IPC.saveSettings, patch),
  saveConnection: (input: ConnectionInput) => invoke(IPC.saveConnection, input),
  deleteConnection: (id: string) => invoke(IPC.deleteConnection, id),
  ingest: (input: IngestInput) => invoke(IPC.ingest, input),
  retrySource: (id: string) => invoke(IPC.retrySource, id),
  onJobProgress: callback => {
    const listener = (_event: unknown, payload: Parameters<typeof callback>[0]) => callback(payload)
    ipcRenderer.on(IPC.jobProgress, listener)
    return () => { ipcRenderer.removeListener(IPC.jobProgress, listener) }
  },
  onJobs: (callback) => {
    const listener = (_event: unknown, payload: import('../shared/protocol.js').IngestJobState) =>
      callback(payload)
    ipcRenderer.on(IPC.jobs, listener)
    return () => { ipcRenderer.removeListener(IPC.jobs, listener) }
  },
  ask: (question: string) => invoke(IPC.ask, question),
  inbox: (options?: InboxOptions) =>
    invoke(IPC.inbox, options),
  dailyReadings: (options?: { offset?: number }) =>
    invoke(IPC.dailyReadings, options),
  todayOverview: (options?: { offset?: number }) =>
    invoke(IPC.todayOverview, options),
  searchInbox: (query: string) => invoke(IPC.searchInbox, query),
  globalSearch: (query: string) => invoke(IPC.globalSearch, query),
  itemDetail: (id: string, preview?: boolean) => invoke(IPC.itemDetail, id, preview),
  askInScope: (question: string, scope?: AskScope) =>
    invoke(IPC.askInScope, question, scope),
  cancelAsk: (seq: number) => invoke(IPC.cancelAsk, seq),
  compareSources: (sourceIds: string[]) => invoke(IPC.compareSources, sourceIds),
  threads: () => invoke(IPC.threads),
  thread: (id: string) => invoke(IPC.thread, id),
  deleteThread: (id: string) => invoke(IPC.deleteThread, id),
  outlineArticle: (sourceIds: string[], topic: string, template?) =>
    invoke(IPC.outlineArticle, sourceIds, topic, template),
  draftArticle: (sourceIds: string[], outline, requestId) =>
    invoke(IPC.draftArticle, sourceIds, outline,requestId),
  auditArticle: (sourceIds: string[], markdown: string) =>
    invoke(IPC.auditArticle, sourceIds, markdown),
  exportDocument: (format: 'markdown' | 'docx' | 'pdf', title: string, markdown: string) =>
    invoke(IPC.exportDocument, format, title, markdown),
  backupLibrary: () => invoke(IPC.backupLibrary),
  restoreLibrary: (token, drafts) => invoke(IPC.restoreLibrary, token, drafts),
  chooseBackupDir: () => invoke(IPC.chooseBackupDir),
  backupToAutoDir: () => invoke(IPC.backupToAutoDir),
  rewriteSection: (sourceIds: string[], section, current: string, mode?) =>
    invoke(IPC.rewriteSection, sourceIds, section, current, mode),
  suggestTransitions: (sourceIds: string[], outline, markdown: string) =>
    invoke(IPC.suggestTransitions, sourceIds, outline, markdown),
  suggestHeadings: (sourceIds: string[], outline, markdown: string) =>
    invoke(IPC.suggestHeadings, sourceIds, outline, markdown),
  saveNote: (input: { title: string; body: string; sourceIds?: string[]; threadId?: string }) =>
    invoke(IPC.saveNote, input),
  updateNote: (id: string, input: { title?: string; body?: string; addSource?: string }) =>
    invoke(IPC.updateNote, id, input),
  deleteNote: (id: string) => invoke(IPC.deleteNote, id),
  notes: (sourceId?: string) => invoke(IPC.notes, sourceId),
  searchNotes: (query: string) => invoke(IPC.searchNotes, query),
  searchMaterials: (query: string) => invoke(IPC.searchMaterials, query),
  translatePassages: (passageIds: string[]) =>
    invoke(IPC.translatePassages, passageIds),
  saveReadingState: (sourceId: string, passageId: string | null, mode) =>
    invoke(IPC.saveReadingState, sourceId, passageId, mode),
  saveFeedback: (targetType, targetId: string, value: -1 | 1, note?: string) =>
    invoke(IPC.saveFeedback, targetType, targetId, value, note),
  feedback: (targetType, targetId: string) =>
    invoke(IPC.feedback, targetType, targetId),
  saveJudgment: (sourceId: string, text: string) =>
    invoke(IPC.saveJudgment, sourceId, text),
  judgments: (sourceId: string) => invoke(IPC.judgments, sourceId),
  judgmentTimeline: () => invoke(IPC.judgmentTimeline),
  generateReportNow: (sourceId: string) => invoke(IPC.generateReportNow, sourceId),
  reportStats: () => invoke(IPC.reportStats),
  backfillReports: (limit?: number) => invoke(IPC.backfillReports, limit),
  thesisList: () => invoke(IPC.thesisList),
  thesisDiscover: () => invoke(IPC.thesisDiscover),
  thesisWrite: (thesisId: string) => invoke(IPC.thesisWrite, thesisId),
  thesisDecide: (thesisId: string, decision: 'approved' | 'rejected') =>
    invoke(IPC.thesisDecide, thesisId, decision),
  thesisPromote: (thesisId: string) => invoke(IPC.thesisPromote, thesisId),
  sourceLinks: (sourceId: string) => invoke(IPC.sourceLinks, sourceId),
  previewCollectionImport: () => invoke(IPC.previewCollectionImport),
  runCollectionImport: (items, onlyUnread?: boolean) =>
    invoke(IPC.runCollectionImport, items, onlyUnread),
  exportLibrary: () => invoke(IPC.exportLibrary),
  similarSources: () => invoke(IPC.similarSources),
  mergeSources: (intoId: string, fromId: string) =>
    invoke(IPC.mergeSources, intoId, fromId),
  onAskEvent: (callback) => {
    const listener = (_event: unknown, payload: AskEvent) => callback(payload)
    ipcRenderer.on(IPC.askEvent, listener)
    return () => { ipcRenderer.removeListener(IPC.askEvent, listener) }
  },
  onWriteEvent: (callback) => {
    const listener = (_event: unknown, payload: WriteStreamEvent) => callback(payload)
    ipcRenderer.on(IPC.writeEvent, listener)
    return () => { ipcRenderer.removeListener(IPC.writeEvent, listener) }
  },
  discoveryOverview: () => invoke(IPC.discoveryOverview),
  runDiscovery: () => invoke(IPC.runDiscovery),
  ingestDiscoveryCandidate: (id: string) =>
    invoke(IPC.ingestDiscoveryCandidate, id),
  discoveryFeedSuggestions: () => invoke(IPC.discoveryFeedSuggestions),
  researchTopicGap: (conceptId: string, slot) =>
    invoke(IPC.researchTopicGap, conceptId, slot),
  translationStatus: () => invoke(IPC.translationStatus),
  translateNow: () => invoke(IPC.translateNow),
  ignoreDiscoveryCandidate: (id: string, ignored: boolean) =>
    invoke(IPC.ignoreDiscoveryCandidate, id, ignored),
  cancelResearch: (seq: number) => invoke(IPC.cancelResearch, seq),
  startResearch: (question: string, scope, missing?: string) =>
    invoke(IPC.startResearch, question, scope, missing),
  onResearchEvent: (callback) => {
    const listener = (_event: unknown, payload: import('../shared/protocol.js').ResearchEvent) =>
      callback(payload)
    ipcRenderer.on(IPC.researchEvent, listener)
    return () => { ipcRenderer.removeListener(IPC.researchEvent, listener) }
  },
  onDiscoveryChanged: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on(IPC.discoveryChanged, listener)
    return () => { ipcRenderer.removeListener(IPC.discoveryChanged, listener) }
  },
  generateWeeklyBrief: () => invoke(IPC.generateWeeklyBrief),
  topicOverview: () => invoke(IPC.topicOverview),
  topicGraph: () => invoke(IPC.topicGraph),
  topicMergeSuggestions: () => invoke(IPC.topicMergeSuggestions),
  mergeTopics: (targetId: string, memberIds: string[]) =>
    invoke(IPC.mergeTopics, targetId, memberIds),
  conceptDetail: (conceptId: string) => invoke(IPC.conceptDetail, conceptId),
  claim: (id: string) => invoke(IPC.claim, id),
  deleteResource: (id: string) => invoke(IPC.deleteResource, id),
  deletedList: () => invoke(IPC.deletedList),
  restoreDeleted: (id: string) => invoke(IPC.restoreDeleted, id),
  purgeDeleted: (id: string) => invoke(IPC.purgeDeleted, id),
  regenerateDigest: (id: string) => invoke(IPC.regenerateDigest, id),
  saveBody: (id: string, text: string) => invoke(IPC.saveBody, id, text),
  saveDigest: (id: string, digest: SourceDigest) => invoke(IPC.saveDigest, id, digest),
  saveReport: (id: string, report: ReportDoc) => invoke(IPC.saveReport, id, report),
  shareReport: (id: string) => invoke(IPC.shareReport, id),
  shareReportImage: (id: string) => invoke(IPC.shareReportImage, id),
  testShare: () => invoke(IPC.testShare),
  jobState: () => invoke(IPC.jobState),
  revealSource: (id: string) => invoke(IPC.revealSource, id),
  openExternal: (url: string) => invoke(IPC.openExternal, url),
  pickFile: () => invoke(IPC.pickFile),
  pickFiles: () => invoke(IPC.pickFiles),
  pickFolder: () => invoke(IPC.pickFolder),
  readClipboard: () => invoke(IPC.readClipboard),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  testConnection: (id: string, apiKey?: string, model?: string) =>
    invoke(IPC.testConnection, id, apiKey, model),
  listConnectionModels: (id: string) => invoke(IPC.listConnectionModels, id),
  previewProviderModels: (input: { provider: string; baseUrl?: string; apiKey?: string }) =>
    invoke(IPC.previewProviderModels, input),
  loadStarterPack: () => invoke(IPC.loadStarterPack),
}

contextBridge.exposeInMainWorld('kg', api)
