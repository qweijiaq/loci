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

/** 剥掉 Electron 对远端方法失败的包装前缀，渲染层只看到业务错误信息 */
function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args).catch((error: unknown) => {
    const raw = error instanceof Error ? error.message : String(error)
    const cleaned = raw.replace(
      /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,
      '',
    )
    throw new Error(cleaned || raw)
  }) as Promise<T>
}

const api: KgApi = {
  work: (action,input) => invoke(IPC.work,action,input),
  health: () => invoke(IPC.health),
  saveSettings: (patch: SettingsPatch) => invoke(IPC.saveSettings, patch),
  saveConnection: (input: ConnectionInput) => invoke(IPC.saveConnection, input),
  deleteConnection: (id: string) => invoke(IPC.deleteConnection, id),
  ingest: (input: IngestInput) => invoke(IPC.ingest, input),
  retrySource: (id: string) => invoke(IPC.retrySource, id),
  onJobs: (callback) => {
    const listener = (_event: unknown, payload: import('../shared/protocol.js').IngestJobState) =>
      callback(payload)
    ipcRenderer.on(IPC.jobs, listener)
    return () => ipcRenderer.removeListener(IPC.jobs, listener)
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
  restoreLibrary: token => invoke(IPC.restoreLibrary,token),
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
    return () => ipcRenderer.removeListener(IPC.askEvent, listener)
  },
  onWriteEvent: (callback) => {
    const listener = (_event: unknown, payload: WriteStreamEvent) => callback(payload)
    ipcRenderer.on(IPC.writeEvent, listener)
    return () => ipcRenderer.removeListener(IPC.writeEvent, listener)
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
    return () => ipcRenderer.removeListener(IPC.researchEvent, listener)
  },
  onDiscoveryChanged: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on(IPC.discoveryChanged, listener)
    return () => ipcRenderer.removeListener(IPC.discoveryChanged, listener)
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
