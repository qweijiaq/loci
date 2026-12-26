import { IPC, type IPC_EVENTS } from './protocol.js'
import type { TaskAction, Work } from './desk.js'

export type Phase = 'running' | 'waiting' | 'done' | 'failed' | 'partial' | 'cancelled' | 'skipped'
export type Activity = {
  id: string
  title: string
  phase: Phase
  detail?: string
  quiet?: boolean
  time: number
  group?: 'jobs' | 'settings'
  operation?: string
  /** 仅限本次会话的匿名序号，用于将重试与同一份内容关联。 */
  target?: number
}
type Method = Exclude<keyof typeof IPC, (typeof IPC_EVENTS)[number] | 'work'>
type Mode = 'read' | 'write' | 'auto' | 'choose' | 'stream' | 'queue'
type Definition = [title: string, mode?: Mode]
type Outcome = Pick<Activity, 'phase' | 'detail'>

// 新增 IPC 或工作台操作必须声明反馈策略。快速读取由内容本身反馈，慢查询和读取失败仍可追踪。
export const methods = {
  health: ['读取应用状态', 'read'], saveSettings: ['保存设置'], saveConnection: ['保存模型连接'],
  deleteConnection: ['移除模型连接'], ingest: ['提交资料', 'queue'], retrySource: ['重新整理', 'queue'],
  ask: ['回答问题', 'stream'], askInScope: ['回答问题', 'stream'], compareSources: ['对比资料', 'stream'],
  cancelAsk: ['停止回答', 'auto'], startResearch: ['补充研究', 'stream'], cancelResearch: ['停止研究', 'auto'],
  inbox: ['读取资料', 'read'], dailyReadings: ['读取今日推荐', 'read'], todayOverview: ['读取今日概览', 'read'],
  searchInbox: ['搜索资料', 'read'], globalSearch: ['全局搜索', 'read'], itemDetail: ['打开资料', 'read'],
  threads: ['读取研究记录', 'read'], thread: ['读取研究详情', 'read'], deleteThread: ['删除研究记录'],
  outlineArticle: ['生成大纲'], draftArticle: ['撰写文章'], auditArticle: ['检查文章'], rewriteSection: ['改写章节'],
  suggestTransitions: ['检查过渡'], suggestHeadings: ['推荐标题'], exportDocument: ['导出文章', 'choose'],
  backupLibrary: ['备份资料库', 'choose'], restoreLibrary: ['恢复资料库'],
  chooseBackupDir: ['选择备份目录', 'choose'], backupToAutoDir: ['备份到指定目录'],
  saveNote: ['新建笔记'], updateNote: ['保存笔记'], deleteNote: ['删除笔记'], notes: ['读取笔记', 'read'],
  searchNotes: ['搜索笔记', 'read'], searchMaterials: ['搜索素材', 'read'], translatePassages: ['翻译段落'],
  saveReadingState: ['保存阅读位置', 'auto'], saveFeedback: ['保存反馈'], feedback: ['读取反馈', 'read'],
  saveJudgment: ['保存想法'], judgments: ['读取想法', 'read'], judgmentTimeline: ['读取想法时间线', 'read'],
  sourceLinks: ['读取关联资料', 'read'], generateReportNow: ['生成精读'], reportStats: ['统计精读', 'read'],
  backfillReports: ['批量补齐精读'], thesisList: ['读取观点', 'read'], thesisDiscover: ['发现观点'],
  thesisWrite: ['撰写观点文章'], thesisDecide: ['更新观点'], thesisPromote: ['将观点存入资料库'],
  previewCollectionImport: ['预览收藏', 'choose'], runCollectionImport: ['导入收藏'],
  exportLibrary: ['导出资料库', 'choose'], similarSources: ['查找相似资料'], mergeSources: ['合并资料'],
  discoveryOverview: ['读取发现进度', 'read'], runDiscovery: ['寻找资料'], ingestDiscoveryCandidate: ['收下推荐'],
  discoveryFeedSuggestions: ['查找订阅'], researchTopicGap: ['补充主题资料'], translationStatus: ['读取翻译进度', 'read'],
  translateNow: ['翻译外文资料'], ignoreDiscoveryCandidate: ['更新推荐'], generateWeeklyBrief: ['生成周报'],
  topicOverview: ['读取主题', 'read'], topicGraph: ['读取主题图谱', 'read'], topicMergeSuggestions: ['读取合并建议', 'read'],
  mergeTopics: ['合并主题'], conceptDetail: ['读取主题详情', 'read'], claim: ['查看证据', 'read'],
  deleteResource: ['移走资料'], deletedList: ['读取最近移走', 'read'], restoreDeleted: ['恢复资料'],
  purgeDeleted: ['彻底删除资料'], regenerateDigest: ['重新生成导读'], saveBody: ['保存正文'],
  saveDigest: ['保存导读'], saveReport: ['保存精读'], shareReport: ['发布精读'], shareReportImage: ['生成精读长图'],
  testShare: ['测试分享配置'], jobState: ['读取采集队列', 'read'], revealSource: ['定位原文件'],
  openExternal: ['打开链接'], pickFile: ['选择文件', 'choose'], pickFiles: ['选择文件', 'choose'],
  pickFolder: ['选择文件夹', 'choose'], readClipboard: ['读取剪贴板', 'read'], testConnection: ['测试模型连接'],
  listConnectionModels: ['读取模型列表', 'read'], previewProviderModels: ['预览模型列表'],
  loadStarterPack: ['载入示例资料'],
} satisfies Record<Method, Definition>

export const workMethods = {
  desk: ['读取工作台', 'read'], agenda: ['读取复习安排', 'read'], pin: ['加入复习'],
  links: ['读取引用', 'read'], suggest: ['搜索可用资料', 'read'], review: ['保存复习'],
  dossier: ['保存专题'], versions: ['读取历史版本', 'read'], draft: ['读取草稿', 'read'],
  putDraft: ['保存草稿', 'auto'], anchor: ['关联摘录'], anchors: ['定位摘录', 'read'],
  price: ['保存预算'], repairStatus: ['检查资料库', 'read'], revealRepair: ['定位修复前备份'],
  diagnostics: ['运行诊断'], health: ['检查资料完整性'], tasks: ['管理采集队列'],
  search: ['筛选资料', 'read'], importNotes: ['导入笔记'], previewBackup: ['校验备份', 'choose'],
} satisfies Record<keyof Work, Definition>

const tasks: Record<TaskAction, string> = {
  pause: '暂停后续任务', resume: '继续采集', cancel: '移除任务', cancelPending: '取消排队',
  retry: '重新排队', retryAll: '批量重新排队',
}
const lookup = new Map<string, Method>(Object.keys(methods).map(key => [IPC[key as Method], key as Method]))
export interface Operation {
  key: Method | keyof Work
  title: string
  mode: Mode
}

export function describeOperation(channel: string, args: unknown[]): Operation {
  const key = channel === IPC.work ? args[0] as keyof Work : lookup.get(channel)!
  const [label, mode = 'write']: Definition = channel === IPC.work
    ? workMethods[key as keyof Work] : methods[key as Method]
  let title = label
  if (key === 'tasks') title = tasks[(args[1] as Work['tasks'][0]).action] ?? label
  if (key === 'putDraft' && (args[1] as Work['putDraft'][0]).value === null) title = '清除草稿'
  if (key === 'saveJudgment' && typeof args[1] === 'string' && !args[1].trim()) title = '清除想法'
  if (key === 'saveBody' && args[1] === '') title = '恢复原始正文'
  return { key, title, mode }
}

// 操作记录只包含预定义文案和数字，不复制输入、密钥、地址、文件名、模型回复或异常原文。
export function failureHint(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (/正在恢复资料库|仍有操作在使用资料库/.test(message)) return '请等待其他资料库操作完成后再试'
  if (/ENOSPC|disk full|磁盘空间/i.test(message)) return '磁盘空间不足，请清理后重试'
  if (/EACCES|EPERM|EROFS|只读|无写入权限/.test(message)) return '请检查文件夹的写入权限'
  if (/ENOENT|找不到|不存在|移走|已删除|已恢复/.test(message)) return '内容已变化或文件不可用，请刷新后再试'
  if (/超时|网络|ECONN|timeout|fetch failed/i.test(message)) return '请检查网络后重试'
  if (/429|额度|限流/.test(message)) return '服务暂时受限，请稍后再试'
  if (/模型连接|API Key|401|403|未配置/i.test(message)) return '请检查服务配置与授权'
  return '请返回原页面查看详情或重试'
}

export function outcome({ key, mode }: Operation, result: unknown): Outcome {
  const data = (result ?? {}) as Record<string, unknown>
  const number = (name: string) => typeof data[name] === 'number' ? data[name] : 0
  if (mode === 'choose' && (result == null || (Array.isArray(result) && !result.length) ||
    (data.ok === false && (!data.message || data.message === '已取消')))) return { phase: 'cancelled' }
  if (result === false && (key === 'cancelAsk' || key === 'cancelResearch'))
    return { phase: 'skipped', detail: '任务已结束' }
  if (result === false || data.ok === false || (result == null && ['claim','thread','conceptDetail'].includes(key)))
    return { phase: 'failed', detail: failureHint(data.message ?? (result === false || !result ? '不存在' : '')) }
  if (data.fallback) {
    if (key === 'outlineArticle') return { phase: 'partial', detail: '模型未完成，已按资料整理大纲' }
    if (key === 'draftArticle') return { phase: 'partial', detail: '模型未完成，仅返回大纲要点' }
    if (key === 'auditArticle') return { phase: 'partial', detail: '模型审稿未完成，仅检查了引用' }
  }
  if ((key === 'suggestHeadings' || key === 'suggestTransitions') && Array.isArray(result))
    return { phase: result.length ? 'done' : 'skipped', detail: result.length ? `收到 ${result.length} 条建议` : '暂无建议' }
  if ((key === 'backupLibrary' || key === 'backupToAutoDir' || key === 'restoreLibrary') && data.manifest) {
    const count = (data.manifest as {sources?: number}).sources
    if (typeof count === 'number') return { phase: 'done', detail: `已${key === 'restoreLibrary' ? '恢复' : '备份'} ${count} 篇资料` }
  }
  if (key === 'regenerateDigest' && data.extractive) return { phase: 'partial', detail: '模型不可用，已摘录原文要点' }
  if (key === 'saveSettings' && data.captureWarning) return { phase: 'partial', detail: '已保存，采集入口未全部启动' }
  if (data.started === false)
    return { phase: 'skipped', detail: key === 'backfillReports' && !data.message ? '暂无待补齐的精读' : '此次未启动，请查看页面提示' }
  if (mode === 'queue' || mode === 'stream' || key === 'runDiscovery' || key === 'researchTopicGap')
    return { phase: 'done', detail: '请求已受理' }
  if (key === 'health' && number('broken')) return { phase: 'failed', detail: '检测到资料关联异常' }
  if (key === 'health' && number('missing')) return { phase: 'partial', detail: `缺少 ${number('missing')} 个原文件` }
  if (key === 'backfillReports') return {
    phase: number('failed') ? number('completed') ? 'partial' : 'failed' : 'done',
    detail: `已生成 ${number('completed')} 篇，失败 ${number('failed')} 篇`,
  }
  if (key === 'tasks' && !number('affected') && !number('skipped'))
    return { phase: 'skipped', detail: '队列状态未变化' }
  if (key === 'tasks' && number('skipped')) return {
    phase: number('affected') ? 'partial' : 'failed', detail: `已排队 ${number('affected')} 项，跳过 ${number('skipped')} 项`,
  }
  if (key === 'saveJudgment' && result === null) return { phase: 'done', detail: '已清除' }
  if (key === 'runCollectionImport') return {
    phase: !number('queued') ? 'skipped' : number('invalid') ? 'partial' : 'done',
    detail: [
      number('queued') && `已排队 ${number('queued')} 份`,
      number('duplicates') && `重复 ${number('duplicates')} 份`,
      number('invalid') && `无效 ${number('invalid')} 份`,
    ].filter(Boolean).join('，') || '没有可导入的内容',
  }
  if (key === 'importNotes' && typeof result === 'number')
    return { phase: result ? 'done' : 'skipped', detail: `已导入 ${result} 条` }
  if (key === 'translatePassages' && number('missing'))
    return { phase: Array.isArray(data.translations) && data.translations.length ? 'partial' : 'failed', detail: `${number('missing')} 段未翻译` }
  if (key === 'translateNow') return {
    phase: !number('attempted') ? 'skipped' : !number('processed') ? 'failed' :
      number('processed') < number('attempted') ? 'partial' : 'done',
    detail: number('attempted') ? `已翻译 ${number('processed')} / ${number('attempted')} 篇` : '暂无待翻译的资料',
  }
  if (key === 'mergeSources') return { phase: 'done', detail: `已合并 ${number('moved')} 段原文` }
  if (key === 'mergeTopics') return { phase: number('merged') ? 'done' : 'skipped', detail: `已合并 ${number('merged')} 个主题` }
  if (key === 'thesisDiscover') return { phase: number('created') ? 'done' : 'skipped', detail: `新增 ${number('created')} 个观点` }
  if (key === 'shareReportImage' && !data.url) return { phase: 'done', detail: '长图已保存到本机' }
  if (mode !== 'read' && Array.isArray(result) && !result.length) return { phase: 'done', detail: '未找到匹配内容' }
  return { phase: 'done' }
}
