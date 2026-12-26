export type SourceKind =
  | 'web'
  | 'pdf'
  | 'text'
  | 'markdown'
  | 'docx'
  | 'pptx'
  | 'xlsx'
  | 'epub'
  | 'video'
  | 'audio'
  | 'image'
  | 'repo'
  | 'email'
  | 'synthesis'

export type Modality = 'text' | 'image' | 'table' | 'formula' | 'frame' | 'code' | 'subtitle'

export type ClaimKind =
  | 'fact'
  | 'definition'
  | 'procedure'
  | 'causal'
  | 'opinion'
  | 'quantity'
  | 'event'

export type RelationType =
  | 'is_a'
  | 'part_of'
  | 'causes'
  | 'enables'
  | 'prerequisite_of'
  | 'instance_of'
  | 'similar_to'
  | 'contradicts'
  | 'measured_by'
  | 'authored_by'

export type CoverageSlot =
  | 'definition'
  | 'mechanism'
  | 'procedure'
  | 'evidence'
  | 'case'
  | 'controversy'

/** 处理状态：只有四种，含义见 spec 5.10。 */
export type SourceStatus = 'raw' | 'processing' | 'ready' | 'failed'

/** 导读条目：事实/学习点必须绑定 claim id 才能展示。 */
export interface DigestItem {
  text: string
  claimIds: string[]
  /** 模型综合多条原文得出、原文没有直接这么说 */
  inferred?: boolean
}

export interface DigestConflict {
  a: DigestItem
  b: DigestItem
  topic?: string
}

export interface SourceDigest {
  tldr: string
  learnings: DigestItem[]
  facts: DigestItem[]
  opinions: DigestItem[]
  limitations: string[]
  worthReading: 'summary_only' | 'read_original'
  readingMinutes: number
  suggestedQuestions: string[]
  conflicts?: DigestConflict[]
}

export interface SourceSummary {
  id: string
  uri: string
  kind: SourceKind
  title: string | null
  titleZh?: string | null
  summaryZh?: string | null
  author: string | null
  fetchedAt: number
  quality: 'ok' | 'low_quality' | 'unresolved'
  claimCount: number
  conceptCount: number
  summary: string | null
  takeaways: string[]
  summaryModel: string | null
  status?: SourceStatus
  statusError?: string | null
  digest?: SourceDigest | null
  digestModel?: string | null
  processedAt?: number | null
  openedAt?: number | null
}

/** 收件箱列表项：在资源摘要基础上加处理状态、命中片段和未读标记。 */
export interface InboxOptions {
  query?: string
  status?: string
  limit?: number
  offset?: number
  kind?: string
  origin?: string
  since?: number
  opened?: 'yes' | 'no'
}

export interface InboxItem extends SourceSummary {
  status: SourceStatus
  snippet?: string
  /** 搜索命中的原文片段，用于直接跳到原文 */
  matchPassageId?: string
  /** 同一来源里的多处命中 */
  matches?: Array<{ passageId: string; snippet: string }>
  /** 命中方式：字面关键词或向量语义 */
  matchKind?: 'keyword' | 'semantic'
  unread: boolean
}

/** 相关篇：只展示为什么相关，不暴露内部关联细节。 */
export interface RelatedSource {
  id: string
  title: string
  reason: string
  score: number
}

/** 单篇原文片段（供原文折叠区渲染）。 */
export interface InboxPassage {
  id: string
  text: string
  /** 中文译文；只作为展示，不是原文证据 */
  translation?: string | null
  sectionPath: string[]
  page: number | null
  startMs: number | null
}

/** 单篇页需要的全部数据。 */
export interface SourceReadingState {
  passageId: string | null
  mode: 'original' | 'zh' | 'bilingual'
  updatedAt: number
}

export interface ReportSection {
  title: string
  paragraphs: string[]
}

/** 中文精读报告：主交付物 */
export interface ReportDoc {
  title: string
  dek: string
  sections: ReportSection[]
  closing: string[]
  uncertain: string[]
  coverage: { missingEntities: string[]; missingViewpoints: string[] }
}

export interface ItemDetail {
  item: InboxItem | null
  claims: ClaimEvidence[]
  passages: InboxPassage[]
  related: RelatedSource[]
  reading?: SourceReadingState | null
  report?: ReportDoc | null
  reportError?: string | null
  reportGeneratedAt?: number | null
  /** 音视频整理稿（模型缝合碎片+修错字）；无则原文视图退回碎片段 */
  transcriptClean?: string | null
  /** 用户手改过的正文；存在时原文/导读/精读都以它为准 */
  bodyOverride?: string | null
  /** 手改时间戳：用于提示「会覆盖你的手工修改」 */
  bodyEditedAt?: number | null
  digestEditedAt?: number | null
  reportEditedAt?: number | null
}

export interface EditFlags {
  bodyEditedAt: number | null
  digestEditedAt: number | null
  reportEditedAt: number | null
}

export interface Receipt {
  sourceId: string
  title: string
  kind: SourceKind
  duplicate: boolean
  passages: number
  claimsExtracted: number
  claimsKept: number
  claimsDropped: number
  dropReasons: Record<string, number>
  newConcepts: number
  conceptsTouched: number
  edgesCreated: number
  corroborations: number
  contradictions: number
  /** 抽取失败的片段数（单段失败不会中断整篇） */
  failedPassages: number
  /** 合并重复知识点后剩下的条数 */
  claimsAfterMerge?: number
  /** 生成的知识单元数 */
  units?: number
  /** 抽取规则版本 */
  extractVersion?: string
  /** 全文字符数（不受 maxPassages 截断影响） */
  contentChars?: number
  /** 全文汉字数（不受 maxPassages 截断影响） */
  contentHan?: number
  /** 全文英文词数（不受 maxPassages 截断影响） */
  contentWords?: number
  /** 实际使用的文本模型（发生额度切换时会变） */
  models: string[]
  /** 画面理解用的视觉模型 */
  visionModel?: string
  /** 资源导读 */
  summary?: string
  takeaways?: string[]
  summaryModel?: string
  /** 是否生成了结构化导读 */
  digest?: boolean
  errors?: string[]
  durationMs: number
}

/** 问答作用域：单篇、扩展相关篇，或多选对比。 */
export interface AskScope {
  sourceId?: string
  sourceIds?: string[]
  includeRelated?: boolean
  /** 只检索最近 N 天存入的资料 */
  sinceDays?: number
}

export interface ClaimEvidence {
  claimId: string
  text: string
  quote: string
  kind: ClaimKind
  confidence: number
  sourceId: string
  sourceTitle: string | null
  sourceUri: string
  passageId: string
  passageText: string
  evidence: Array<{ text?: string; quote: string; quoteStart: number; passageId: string }>
  quoteStart: number
  quoteEnd: number
  startMs: number | null
  endMs: number | null
  page: number | null
  corroborationCount: number
  /** 证据作用域：本次选定资料为 primary，扩展出来的相关篇为 related。 */
  scope?: 'primary' | 'related'
}

export interface AskResult {
  answer: string
  mode: 'model' | 'extractive'
  sufficient: boolean
  missing: string
  claims: ClaimEvidence[]
  elapsedMs: number
  /** 本次答案覆盖的来源，按来源去重。 */
  scopeSources?: Array<{
    id: string
    title: string
    relation: 'primary' | 'related'
  }>
}

/** 一次问答会话的摘要（问答历史列表项）。 */
export interface ThreadSummary {
  id: string
  title: string
  sourceId: string | null
  updatedAt: number
  messageCount: number
}

/** 会话中的单条消息；citations 只引用原文 claim，不引用其他回答。 */
export interface ThreadMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  citations: ClaimEvidence[]
  model: string | null
  createdAt: number
}

/** 用户显式保存的笔记，属于生成内容层，不是证据。 */
export interface ThreadSearchResult extends ThreadSummary {
  snippet: string
}

/** 一条资料与旧资料之间的矛盾线索，用于线索卡的「相反说法」提示 */
export interface SourceLinkView {
  id: string
  reason: string
  claimId: string
  other: {
    claimId: string
    text: string
    sourceId: string
    sourceTitle: string | null
  }
}

/** 用户对一条资料写下的「暂时判断」，可空、可修改、留版本链 */
export interface Judgment {
  id: string
  text: string
  writtenAt: number
  clearedAt: number | null
  supersededBy: string | null
}

/** 想法时间线里的一条：某篇资料当前生效的判断 + 被取代的上一版 */
export interface JudgmentTimelineItem {
  sourceId: string
  sourceTitle: string
  judgment: Judgment
  previousText: string | null
}

export interface NoteSummary {  id: string
  title: string
  body: string
  sourceIds: string[]
  threadId: string | null
  updatedAt: number
}

export interface CoverageItem {
  conceptId: string
  name: string
  type: string | null
  tier: 'core' | 'peripheral'
  filled: CoverageSlot[]
  coverage: number
  claimCount: number
  sourceCount: number
}

export interface ConceptSource {
  id: string
  title: string | null
  titleZh?: string | null
  uri: string
  claimCount: number
}

export interface RelatedConcept {
  conceptId: string
  name: string
  sharedSources: number
  sharedClaims: number
}

export interface ConceptDetail {
  concept: CoverageItem
  sources: ConceptSource[]
  claims: ClaimEvidence[]
  related: RelatedConcept[]
}

export interface DiscoverySeed {
  key: string
  kind: 'gap' | 'note' | 'question' | 'interest'
  question: string
  reason: string
}

export type SearchProvider = 'none' | 'brave' | 'bing' | 'serper' | 'tavily'

export interface TopicGraphNode {
  conceptId: string
  name: string
  type: string | null
  tier: 'core' | 'peripheral'
  sourceCount: number
  claimCount: number
  coverage: number
}

export interface TopicGraphEdge {
  source: string
  target: string
  weight: number
}

export interface TopicGraph {
  nodes: TopicGraphNode[]
  edges: TopicGraphEdge[]
}

export interface DailyReading {
  sourceId: string
  title: string
  titleZh: string | null
  summary: string
  summaryZh: string | null
  tldr: string
  origin: string
  url: string
  reason: string
  fetchedAt: number
  readingMinutes: number
  /** 最近一轮 AI 发现进来的新内容 */
  isNew?: boolean
  /** 还没打开过 */
  unread?: boolean
  /** 上次阅读时间（有阅读记录时） */
  lastReadAt?: number | null
}

export interface WeeklyTakeaway {
  sourceId: string
  title: string
  text: string
}

export interface WeeklyOverview {
  from: number
  to: number
  saved: number
  read: number
  reactions: number
  takeaways: WeeklyTakeaway[]
  concept: { name: string; sourceCount: number } | null
  openQuestion: string | null
  sourceIds: string[]
}

export interface TodayOverview {
  readings: DailyReading[]
  continueReading: DailyReading[]
  weekly: WeeklyOverview
  /** 库内未删除的资料总数，用于区分「空库」与「今天没新推荐」 */
  totalSources: number
  /** 每日一见：随机重逢一条 30 天前的旧内容，零压力、无按钮要求 */
  encounter?: {
    sourceId: string
    title: string
    tldr: string
    ageDays: number
  } | null
}

export interface CollectionImportItem {
  url: string
  title?: string
  status?: string
}

export interface CollectionImportPreview {
  kind: 'bookmarks' | 'pocket' | 'urls'
  total: number
  valid: number
  omitted: number
  duplicates: number
  invalid: number
  unread: number
  items: CollectionImportItem[]
}

export interface SimilarSourcePair {
  left: SourceSummary
  right: SourceSummary
  similarity: number
}

export interface FeedSuggestion {
  url: string
  title: string
  siteUrl: string
}

export interface DiscoveryCandidateRecord {
  id: string
  runId: string
  title: string
  url: string
  source: string
  summary: string
  score: number
  reason: string
  status: 'candidate' | 'ingested' | 'failed'
  ignored: boolean
  titleZh?: string | null
  summaryZh?: string | null
  sourceId: string | null
  createdAt: number
}

export interface DiscoveryRunRecord {
  id: string
  trigger: 'scheduled' | 'manual'
  seedKey: string
  seedQuestion: string
  seedReason: string
  queries: string[]
  candidateCount: number
  ingestedCount: number
  failedCount: number
  elapsedMs: number
  createdAt: number
}

export interface DiscoveryOverview {
  runs: DiscoveryRunRecord[]
  candidates: DiscoveryCandidateRecord[]
  running: boolean
}

export interface ResearchCandidate {
  id: string
  contentScore?: number
  contentLabels?: string[]
  lowQuality?: boolean
  title: string
  titleZh?: string
  summaryZh?: string
  url: string
  summary: string
  /** 搜索 API 直接返回的正文（目前 Tavily 支持），可绕过需要登录的站点 */
  rawContent?: string
  source: string
  publishedAt?: number
  quality?: number
  relevance?: number
  score?: number
  reason?: string
}

export interface ResearchAddedSource {
  sourceId: string
  title: string
  url: string
  duplicate?: boolean
}

export interface TopicMergeMember {
  conceptId: string
  name: string
  type: string | null
  sourceCount: number
  claimCount: number
}

export interface TopicMergeSuggestion {
  key: string
  targetId: string
  members: TopicMergeMember[]
  reason: string
}

export interface TopicOverview {
  topics: CoverageItem[]
  total: number
  crossSource: number
  singleSource: number
  controversial: number
}

export interface ClaimListItem {
  claimId: string
  text: string
  quote: string
  kind: ClaimKind
  confidence: number
  sourceId: string
  sourceTitle: string | null
  sourceUri: string
  conceptIds: string[]
  conceptNames: string[]
  corroborationCount: number
  createdAt: number
}

export type AppTheme = 'system' | 'dark' | 'light'

export interface RelationItem {
  edgeId: string
  rel: RelationType
  confidence: number
  claimId: string
  srcId: string
  srcName: string
  dstId: string
  dstName: string
  quote: string
  sourceTitle: string | null
  sourceUri: string
}

export interface UnitSentence {
  text: string
  claimIds: string[]
  inferred: boolean
}

export interface KnowledgeUnitSummary {
  id: string
  conceptId: string
  title: string
  body: string
  epistemic: 'fact' | 'assertion' | 'opinion' | 'inference'
  kind: string
  salience: number
  sourceCount: number
  sentenceCount: number
  /** 每一句及其依据，知识页直接内联展示 */
  sentences?: UnitSentence[]
}

export interface KnowledgeTreeNode {
  conceptId: string
  name: string
  description?: string
  type: string | null
  tier: string
  salience: number
  units: KnowledgeUnitSummary[]
  children: KnowledgeTreeNode[]
}

export interface GraphStats {
  sources: number
  passages: number
  claims: number
  concepts: number
  edges: number
  contradictions: number
}

export interface ProviderStatus {
  id: string
  label: string
  envKey: string
  configured: boolean
  models: string[]
}

export type RewriteMode = 'rewrite' | 'expand' | 'condense' | 'casual' | 'merge'

export type ArticleTemplate =
  | 'free'
  | 'opinion'
  | 'tutorial'
  | 'comparison'
  | 'research'
  | 'brief'

export interface OutlinePoint {
  text: string
  claimIds: string[]
}

export interface OutlineSection {
  title: string
  points: OutlinePoint[]
}

export interface ArticleOutline {
  fallback?: boolean
  title: string
  thesis: string
  sections: OutlineSection[]
}

export interface TransitionSuggestion {
  afterSection: string
  text: string
}

export interface HeadingSuggestion {
  section: string
  title: string
  reason: string
}

export interface ArticleAuditIssue {
  kind: 'unsupported' | 'conflict' | 'missing' | 'repetition'
  text: string
  detail: string
}

export interface ArticleAudit {
  fallback?: boolean
  summary: string
  issues: ArticleAuditIssue[]
}

/** 系统发散命题（自主性闭环） */
export interface ThesisEvidence {
  claimId: string
  sourceId: string
  sourceTitle: string
  quote: string
  stance: 'support' | 'oppose' | 'context'
}

export interface Thesis {
  id: string
  kind: 'tension' | 'converge' | 'gap'
  statement: string
  evidence: ThesisEvidence[]
  article: string | null
  status: 'candidate' | 'written' | 'approved' | 'rejected'
  createdAt: number
  updatedAt: number
  /** 已存回资料库时对应的来源 id；用于把按钮切换成「查看已存文章」 */
  promotedSourceId?: string | null
}
