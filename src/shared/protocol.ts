import type { InboxOptions } from './models.js'
import type {
  AppTheme,
  ArticleAudit,
  ArticleOutline,
  ArticleTemplate,
  OutlineSection,
  RewriteMode,
  TransitionSuggestion,
  HeadingSuggestion,
  AskScope,
  ClaimEvidence,
  CollectionImportItem,
  DailyReading,
  TodayOverview,
  CollectionImportPreview,
  ConceptDetail,
  CoverageSlot,
  DiscoveryOverview,
  EditFlags,
  FeedSuggestion,
  GraphStats,
  InboxItem,
  ItemDetail,
  Judgment,
  JudgmentTimelineItem,
  Thesis,
  SourceLinkView,
  TopicMergeSuggestion,
  ResearchAddedSource,
  ResearchCandidate,
  ReportDoc,
  SimilarSourcePair,
  SourceDigest,
  TopicGraph,
  TopicOverview,
  NoteSummary,
  ProviderStatus,
  Receipt,
  SearchProvider,
  ThreadMessage,
  ThreadSearchResult,
  ThreadSummary,
} from './models.js'

export type IngestInput =
  | { kind: 'text'; text: string; title?: string }
  | { kind: 'file'; path: string }
  | { kind: 'folder'; path: string }
  | { kind: 'paths'; paths: string[] }
  | { kind: 'url'; url: string }

export interface ProgressEvent {
  stage:
    | 'resolve'
    | 'segment'
    | 'extract'
    | 'link'
    | 'persist'
    | 'coverage'
    | 'done'
    | 'error'
  message: string
  done?: number
  total?: number
}

/** 队列里的一个后台任务 */
export interface QueueJob {
  persistent?: boolean
  attempts?: number
  saved?: number
  duplicates?: number
  failed?: number
  id: string
  label: string
  status: 'queued' | 'running' | 'done' | 'failed'
  message?: string
  error?: string
  /** 额度/限流类失败的可操作提示（含恢复时间、建议连接） */
  quota?: { message: string; suggestion?: string }
  claims?: number
  units?: number
  startedAt?: number
  finishedAt?: number
  batch?: IngestBatchResult
  /** 重新整理完成后生成的新资源 id：旧 id 会被删除，前端据此切到新记录 */
  resultSourceId?: string
}

export interface IngestJobState {
  paused?: boolean
  running: QueueJob | null
  pending: QueueJob[]
  finished: QueueJob[]
  progress: ProgressEvent | null
  lastBatch: IngestBatchResult | null
}

export interface IngestBatchResult {
  receipts: Receipt[]
  failures: Array<{ uri: string; message: string }>
}

export interface ConnectionPublic {
  id: string
  /** 用户可见且唯一，模型 ref 写作 `<name>:<model>` */
  name: string
  /** 底层协议：deepseek / openai / opencode-go / openai-compatible … */
  provider: string
  baseUrl: string
  /** 用户手动补充的模型 id（可多个） */
  models: string[]
  enabled: boolean
  hasKey: boolean
  /** 有 Key 或环境变量，真正可用 */
  usable: boolean
}

export interface ConnectionInput {
  id?: string
  name: string
  provider: string
  baseUrl?: string
  /** 空字符串表示保留原 Key；undefined 同样保留 */
  apiKey?: string
  models?: string[]
  enabled?: boolean
}

export interface ConcurrencySettings {
  /** 同时处理几份资源 */
  docs: number
  /** 单篇内同时抽取几个片段 */
  extracts: number
  /** 补全时同时处理几批 */
  backfill: number
}

export interface LibraryExportResponse {
  ok: boolean
  path?: string
  sources?: number
  notes?: number
  topics?: number
  message?: string
}

export interface TranslationStatus {
  total: number
  translated: number
  pending: number
  failed: number
}

export interface PublicSettings {
  fastModel: string
  strongModel: string
  demoMode: boolean
  /** safeStorage 不可用时 API Key 只能 base64 存储，设置页需要提示 */
  keyEncryptionAvailable: boolean
  asrWorkspace: string
  theme: AppTheme
  ocr: boolean
  autoTranslate: boolean
  autoLink: boolean
  asrModel: string
  lanCapture: boolean
  /** 本机采集服务访问 token（扩展和手机页面用它写入） */
  captureToken: string
  weeklyBriefEnabled: boolean
  weeklyBriefDay: number
  weeklyBriefHour: number
  weeklyBriefExport: 'none' | 'docx' | 'pdf' | 'both'
  lastWeeklyBriefAt: number | null
  discoveryEnabled: boolean
  autoResearch: boolean
  preferChinese: boolean
  interestTech: boolean
  interestGrowth: boolean
  interestHealth: boolean
  discoveryCategories: string[]
  discoveryTags: string[]
  discoveryHour: number
  discoveryLimit: number
  discoveryFeeds: string[]
  searchProvider: SearchProvider
  searchKeyConfigured: boolean
  lastDiscoveryAt: number | null
  autoBackupEnabled: boolean
  autoBackupDir: string
  lastAutoBackupAt: number | null
  /** 七牛分享是否已配好 AK/SK */
  shareQiniuConfigured: boolean
  shareQiniuBucket: string
  shareQiniuDomain: string
  shareQiniuPrefix: string
  concurrency: ConcurrencySettings
  connections: ConnectionPublic[]
  /** 旧数据升级完成时间；null 表示还没跑过 */
  legacyUpgradedAt?: number | null
  /** 降级导读修复时间；null 表示还没跑过 */
  digestRepairedAt?: number | null
}

export interface SettingsPatch {
  fastModel?: string
  strongModel?: string
  demoMode?: boolean
  asrWorkspace?: string
  theme?: AppTheme
  ocr?: boolean
  autoTranslate?: boolean
  autoLink?: boolean
  asrModel?: string
  lanCapture?: boolean
  captureToken?: string
  weeklyBriefEnabled?: boolean
  weeklyBriefDay?: number
  weeklyBriefHour?: number
  weeklyBriefExport?: 'none' | 'docx' | 'pdf' | 'both'
  lastWeeklyBriefAt?: number | null
  discoveryEnabled?: boolean
  autoResearch?: boolean
  preferChinese?: boolean
  interestTech?: boolean
  interestGrowth?: boolean
  interestHealth?: boolean
  discoveryCategories?: string[]
  discoveryTags?: string[]
  discoveryHour?: number
  discoveryLimit?: number
  discoveryFeeds?: string[]
  searchProvider?: SearchProvider
  searchApiKey?: string
  lastDiscoveryAt?: number | null
  autoBackupEnabled?: boolean
  autoBackupDir?: string
  lastAutoBackupAt?: number | null
  shareQiniuAk?: string
  shareQiniuSk?: string
  shareQiniuBucket?: string
  shareQiniuDomain?: string
  shareQiniuPrefix?: string
  concurrency?: Partial<ConcurrencySettings>
  legacyUpgradedAt?: number | null
  digestRepairedAt?: number | null
}

export interface TestResult {
  ok: boolean
  provider: string
  model: string
  latencyMs: number
  message: string
}

export interface ModelList {
  provider: string
  models: string[]
  source: 'live' | 'catalog'
  note?: string
}

export interface ResearchEvent {
  seq: number
  type: 'status' | 'queries' | 'candidates' | 'selected' | 'ingest' | 'done' | 'error'
  message?: string
  queries?: string[]
  candidates?: ResearchCandidate[]
  candidate?: ResearchCandidate
  index?: number
  total?: number
  added?: ResearchAddedSource[]
  skipped?: number
  failed?: number
  elapsedMs?: number
}

export type AskEvent =
  | { seq: number; type: 'evidence'; claims: ClaimEvidence[] }
  | { seq: number; type: 'notice'; message: string }
  | { seq: number; type: 'delta'; text: string }
  | {
      seq: number
      type: 'done'
      origin: import('./evidence.js').AnswerOrigin
      answer: string
      sufficient: boolean
      missing: string
      elapsedMs: number
      model?: string
      /** 主进程持久化后的问答历史 id，供「保存为笔记」关联 */
      threadId?: string
    }
  | { seq: number; type: 'error'; message: string }

export interface KgApi {
  onOperation(cb: (activity: import('./operations.js').Activity) => void): () => void
  work: import('./desk.js').WorkApi
  health(): Promise<{
    ok: boolean
    dbPath: string
    fts: boolean
    buildTime: string
    settings: PublicSettings
    providers: ProviderStatus[]
    stats: GraphStats
    capturePort: number
    captureReady: boolean
    captureUrl: string
    lanCapture: boolean
    embeddingModel: string | null
  }>
  saveSettings(patch: SettingsPatch): Promise<PublicSettings & { captureWarning?: string }>
  saveConnection(input: ConnectionInput): Promise<PublicSettings>
  deleteConnection(id: string): Promise<PublicSettings>
  /** 加入后台队列后立刻返回，不等处理完成 */
  ingest(input: IngestInput): Promise<{ jobId: string }>
  retrySource(id: string): Promise<{ jobId: string }>
  onJobProgress(cb: (update: { id:string; progress:ProgressEvent }) => void): () => void
  onJobs(cb: (state: IngestJobState) => void): () => void
  ask(question: string): Promise<number>
  onAskEvent(cb: (event: AskEvent) => void): () => void
  /** 收件箱：按保存时间倒序，可按关键词和状态过滤 */
  inbox(options?: InboxOptions): Promise<InboxItem[]>
  dailyReadings(options?: { offset?: number }): Promise<DailyReading[]>
  todayOverview(options?: { offset?: number }): Promise<TodayOverview>
  searchInbox(query: string): Promise<InboxItem[]>
  globalSearch(query: string): Promise<{
    sources: InboxItem[]
    notes: NoteSummary[]
    threads: ThreadSearchResult[]
  }>
  /** 单篇页数据；打开即标记已读 */
  itemDetail(id: string, preview?: boolean): Promise<ItemDetail>
  /** 带作用域的流式问答：单篇 / 相关篇 / 多选 */
  askInScope(question: string, scope?: AskScope): Promise<number>
  cancelAsk(seq: number): Promise<boolean>
  /** 多选对比：固定问题，作用域为选定来源 */
  compareSources(sourceIds: string[]): Promise<number>
  threads(): Promise<ThreadSummary[]>
  thread(id: string): Promise<{ thread: ThreadSummary; messages: ThreadMessage[] } | null>
  deleteThread(id: string): Promise<boolean>
  outlineArticle(
    sourceIds: string[],
    topic: string,
    template?: ArticleTemplate,
  ): Promise<ArticleOutline>
  draftArticle(
    sourceIds: string[],
    outline: ArticleOutline,
    requestId:string,
  ): Promise<{ markdown: string; claims: ClaimEvidence[]; fallback?: boolean }>
  auditArticle(sourceIds: string[], markdown: string): Promise<ArticleAudit>
  rewriteSection(
    sourceIds: string[],
    section: OutlineSection,
    current: string,
    mode?: RewriteMode,
  ): Promise<{ markdown: string; claims: ClaimEvidence[] }>
  suggestTransitions(
    sourceIds: string[],
    outline: ArticleOutline,
    markdown: string,
  ): Promise<TransitionSuggestion[]>
  suggestHeadings(
    sourceIds: string[],
    outline: ArticleOutline,
    markdown: string,
  ): Promise<HeadingSuggestion[]>
  exportDocument(
    format: 'markdown' | 'docx' | 'pdf',
    title: string,
    markdown: string,
  ): Promise<{ ok: boolean; path?: string }>
  backupLibrary(): Promise<{
    ok: boolean
    path?: string
    manifest?: { sources: number; rawFiles: number; dbBytes: number }
  }>
  restoreLibrary(token: string, drafts?: Record<string, string>): Promise<{
    ok: boolean
    draftArchive?: string
    manifest?: { sources: number; rawFiles: number; dbBytes: number }
  }>
  chooseBackupDir(): Promise<{ ok: boolean; path?: string }>
  backupToAutoDir(): Promise<{
    ok: boolean
    path?: string
    manifest?: { sources: number; rawFiles: number; dbBytes: number }
  }>
  saveNote(input: {
    title: string
    body: string
    sourceIds?: string[]
    threadId?: string
  }): Promise<string>
  updateNote(id: string, input: { title?: string; body?: string; addSource?: string }): Promise<boolean>
  deleteNote(id: string): Promise<boolean>
  notes(sourceId?: string): Promise<NoteSummary[]>
  searchNotes(query: string): Promise<NoteSummary[]>
  searchMaterials(query: string): Promise<ClaimEvidence[]>
  saveReadingState(
    sourceId: string,
    passageId: string | null,
    mode: 'original' | 'zh' | 'bilingual',
  ): Promise<boolean>
  saveFeedback(
    targetType: 'source' | 'thread' | 'candidate',
    targetId: string,
    value: -1 | 1,
    note?: string,
  ): Promise<boolean>
  feedback(
    targetType: 'source' | 'thread' | 'candidate',
    targetId: string,
  ): Promise<number | null>
  saveJudgment(sourceId: string, text: string): Promise<Judgment | null>
  judgments(sourceId: string): Promise<Judgment[]>
  judgmentTimeline(): Promise<JudgmentTimelineItem[]>
  generateReportNow(sourceId: string): Promise<{ ok: boolean; message?: string }>
  reportStats(): Promise<{ ready: number; withReport: number }>
  backfillReports(limit?: number): Promise<{
    started: boolean; total: number; completed: number; failed: number; message?: string
  }>
  thesisList(): Promise<Thesis[]>
  thesisDiscover(): Promise<{ created: number; message?: string }>
  thesisWrite(thesisId: string): Promise<{ ok: boolean; message?: string }>
  thesisDecide(thesisId: string, decision: 'approved' | 'rejected'): Promise<{ ok: boolean }>
  thesisPromote(thesisId: string): Promise<{ ok: boolean; sourceId?: string; message?: string }>
  sourceLinks(sourceId: string): Promise<SourceLinkView[]>
  translatePassages(passageIds: string[]): Promise<{
    translations: Array<{ passageId: string; text: string }>
    missing: number
  }>
  previewCollectionImport(): Promise<CollectionImportPreview | null>
  runCollectionImport(
    items: CollectionImportItem[],
    onlyUnread?: boolean,
  ): Promise<{ queued: number; skipped: number; invalid: number; duplicates: number }>
  exportLibrary(): Promise<LibraryExportResponse>
  similarSources(): Promise<SimilarSourcePair[]>
  mergeSources(intoId: string, fromId: string): Promise<{ moved: number }>
  cancelResearch(seq: number): Promise<boolean>
  startResearch(
    question: string,
    scope?: AskScope,
    missing?: string,
  ): Promise<number>
  onResearchEvent(callback: (event: ResearchEvent) => void): () => void
  onWriteEvent(callback: (event: WriteStreamEvent) => void): () => void
  onDiscoveryChanged(callback: () => void): () => void
  generateWeeklyBrief(): Promise<{
    ok: boolean
    title?: string
    markdown?: string
    message?: string
  }>
  discoveryOverview(): Promise<DiscoveryOverview>
  runDiscovery(): Promise<{ started: boolean; added?: number; failed?: number; message?: string }>
  ingestDiscoveryCandidate(
    id: string,
  ): Promise<{ ok: boolean; sourceId?: string; message?: string }>
  discoveryFeedSuggestions(): Promise<FeedSuggestion[]>
  translationStatus(): Promise<TranslationStatus>
  translateNow(): Promise<TranslationStatus & { processed: number; attempted: number }>
  researchTopicGap(
    conceptId: string,
    slot: CoverageSlot,
  ): Promise<{ started: boolean; added?: number; failed?: number; message?: string }>
  ignoreDiscoveryCandidate(
    id: string,
    ignored: boolean,
  ): Promise<{ ok: boolean; message?: string }>
  topicOverview(): Promise<TopicOverview>
  topicGraph(): Promise<TopicGraph>
  topicMergeSuggestions(): Promise<TopicMergeSuggestion[]>
  mergeTopics(targetId: string, memberIds: string[]): Promise<{ merged: number }>
  conceptDetail(conceptId: string): Promise<ConceptDetail | null>
  claim(id: string): Promise<ClaimEvidence | null>
  deleteResource(id: string): Promise<{ ok: boolean }>
  /** 软删除：移出血肉列表，原文与证据保留 30 天 */
  deletedList(): Promise<Array<{ id: string; title: string | null; removedAt: number }>>
  restoreDeleted(id: string): Promise<{ ok: boolean }>
  purgeDeleted(id: string): Promise<{ ok: boolean }>
  regenerateDigest(id: string): Promise<{ ok: boolean; message?: string; extractive?: boolean }>
  /** 保存手改的正文（全类型通用）；空串清除覆盖 */
  saveBody(id: string, text: string): Promise<EditFlags>
  /** 保存手改的导读 */
  saveDigest(id: string, digest: SourceDigest): Promise<EditFlags>
  /** 保存手改的精读报告 */
  saveReport(id: string, report: ReportDoc): Promise<EditFlags>
  /** 把精读报告发成公开网页（七牛），返回公网直链 */
  shareReport(id: string): Promise<{ url: string }>
  /** 把精读报告截成整页长图；存桌面，七牛可用时同时返回公网直链 */
  shareReportImage(id: string): Promise<{ path: string; url?: string }>
  /** 测试当前保存的七牛配置 */
  testShare(): Promise<{ ok: boolean; message: string }>
  jobState(): Promise<IngestJobState>
  revealSource(id: string): Promise<void>
  openExternal(url: string): Promise<void>
  pickFile(): Promise<string | null>
  pickFiles(): Promise<string[]>
  pickFolder(): Promise<string | null>
  readClipboard(): Promise<string>
  /** Electron 32+ 移除了 File.path，需要通过 preload 取真实路径 */
  pathForFile(file: File): string
  testConnection(id: string, apiKey?: string, model?: string): Promise<TestResult>
  listConnectionModels(id: string): Promise<ModelList>
  previewProviderModels(input: {
    provider: string
    baseUrl?: string
    apiKey?: string
  }): Promise<ModelList>
  loadStarterPack(): Promise<{ added: number; total: number; firstSourceId: string }>
}

export const IPC = {
  activity: 'kg:activity',
  work: 'kg:work',
  health: 'kg:health',
  saveSettings: 'kg:save-settings',
  saveConnection: 'kg:save-connection',
  deleteConnection: 'kg:delete-connection',
  ingest: 'kg:ingest',
  retrySource: 'kg:retry-source',
  jobs: 'kg:jobs',
  jobProgress: 'kg:job-progress',
  ask: 'kg:ask',
  askEvent: 'kg:ask-event',
  cancelAsk: 'kg:cancel-ask',
  askInScope: 'kg:ask-in-scope',
  compareSources: 'kg:compare-sources',
  inbox: 'kg:inbox',
  dailyReadings: 'kg:daily-readings',
  todayOverview: 'kg:today-overview',
  searchInbox: 'kg:search-inbox',
  globalSearch: 'kg:global-search',
  itemDetail: 'kg:item-detail',
  threads: 'kg:threads',
  thread: 'kg:thread',
  deleteThread: 'kg:delete-thread',
  outlineArticle: 'kg:outline-article',
  draftArticle: 'kg:draft-article',
  auditArticle: 'kg:audit-article',
  exportDocument: 'kg:export-document',
  backupLibrary: 'kg:backup-library',
  restoreLibrary: 'kg:restore-library',
  chooseBackupDir: 'kg:choose-backup-dir',
  backupToAutoDir: 'kg:backup-to-auto-dir',
  rewriteSection: 'kg:rewrite-section',
  suggestTransitions: 'kg:suggest-transitions',
  suggestHeadings: 'kg:suggest-headings',
  saveNote: 'kg:save-note',
  updateNote: 'kg:update-note',
  deleteNote: 'kg:delete-note',
  notes: 'kg:notes',
  searchNotes: 'kg:search-notes',
  searchMaterials: 'kg:search-materials',
  translatePassages: 'kg:translate-passages',
  saveReadingState: 'kg:save-reading-state',
  saveFeedback: 'kg:save-feedback',
  saveJudgment: 'kg:save-judgment',
  sourceLinks: 'kg:source-links',
  judgments: 'kg:judgments',
  judgmentTimeline: 'kg:judgment-timeline',
  generateReportNow: 'kg:generate-report-now',
  reportStats: 'kg:report-stats',
  backfillReports: 'kg:backfill-reports',
  thesisList: 'kg:thesis-list',
  thesisDiscover: 'kg:thesis-discover',
  thesisWrite: 'kg:thesis-write',
  thesisDecide: 'kg:thesis-decide',
  thesisPromote: 'kg:thesis-promote',
  feedback: 'kg:feedback',
  previewCollectionImport: 'kg:preview-collection-import',
  runCollectionImport: 'kg:run-collection-import',
  exportLibrary: 'kg:export-library',
  similarSources: 'kg:similar-sources',
  mergeSources: 'kg:merge-sources',
  discoveryOverview: 'kg:discovery-overview',
  runDiscovery: 'kg:run-discovery',
  ingestDiscoveryCandidate: 'kg:ingest-discovery-candidate',
  discoveryFeedSuggestions: 'kg:discovery-feed-suggestions',
  researchTopicGap: 'kg:research-topic-gap',
  translationStatus: 'kg:translation-status',
  translateNow: 'kg:translate-now',
  ignoreDiscoveryCandidate: 'kg:ignore-discovery-candidate',
  cancelResearch: 'kg:cancel-research',
  startResearch: 'kg:start-research',
  researchEvent: 'kg:research-event',
  writeEvent: 'kg:write:event',
  generateWeeklyBrief: 'kg:generate-weekly-brief',
  discoveryChanged: 'kg:discovery-changed',
  topicOverview: 'kg:topic-overview',
  topicGraph: 'kg:topic-graph',
  topicMergeSuggestions: 'kg:topic-merge-suggestions',
  mergeTopics: 'kg:merge-topics',
  conceptDetail: 'kg:concept-detail',
  claim: 'kg:claim',
  deleteResource: 'kg:delete-resource',
  deletedList: 'kg:deleted-list',
  restoreDeleted: 'kg:restore-deleted',
  purgeDeleted: 'kg:purge-deleted',
  regenerateDigest: 'kg:regenerate-digest',
  saveBody: 'kg:save-body',
  saveDigest: 'kg:save-digest',
  saveReport: 'kg:save-report',
  shareReport: 'kg:share-report',
  shareReportImage: 'kg:share-report-image',
  testShare: 'kg:test-share',
  jobState: 'kg:job-state',
  revealSource: 'kg:reveal-source',
  openExternal: 'kg:open-external',
  pickFile: 'kg:pick-file',
  pickFiles: 'kg:pick-files',
  pickFolder: 'kg:pick-folder',
  readClipboard: 'kg:read-clipboard',
  testConnection: 'kg:test-connection',
  listConnectionModels: 'kg:list-connection-models',
  previewProviderModels: 'kg:preview-provider-models',
  loadStarterPack: 'kg:load-starter-pack',
} as const

export interface WriteStreamEvent {
  requestId?:string
  kind: 'draft' | 'rewrite'
  delta: string
}

/** 主进程单向推送给渲染层的通道（不走 ipcMain.handle，走 webContents.send） */
export const IPC_EVENTS = [
  'activity',
  'jobs',
  'jobProgress',
  'askEvent',
  'researchEvent',
  'writeEvent',
  'discoveryChanged',
] as const
