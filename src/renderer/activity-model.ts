import type { Activity } from '../shared/operations.js'
import type { ProgressEvent, QueueJob } from '../shared/protocol.js'

export function active(entry: Activity) {
  return entry.phase === 'running' || entry.phase === 'waiting'
}

function sameOperation(a: Activity, b: Activity) {
  if (a.group === 'jobs' || b.group === 'jobs') return a.id === b.id
  return a.operation === b.operation && a.target === b.target &&
    (a.title === b.title || (a.operation === 'putDraft' && a.target !== undefined))
}

export function unresolved(entries: Activity[], seen: number) {
  return entries.find((entry, index) =>
    (entry.phase === 'failed' || entry.phase === 'partial') && entry.time > seen &&
    !entries.slice(0, index).some(next => next.phase === 'done' && sameOperation(entry, next)))
}

export function updateHistory(history: Activity[], entry: Activity): Activity[] {
  const previous = history.find(item => item.id === entry.id)
  if (previous && active(entry) && (!active(previous) || (previous.detail && !entry.detail))) return history
  if (entry.quiet && entry.phase === 'done') {
    // 常规自动保存不刷屏。但一次失败之后必须留下同一目标的恢复回执，否则侧栏会一直报错。
    const last = history.find(item => !active(item) && sameOperation(item, entry))
    if (last?.phase !== 'failed' && last?.phase !== 'partial')
      return previous ? history.filter(item => item.id !== entry.id) : history
  }
  const remaining = history.filter(item => item.id !== entry.id)
  const head = remaining[0]
  // 短时间连续出现的同类自动保存或批量操作只保留最后一次，不能吞掉并行任务和不同结果。
  if (head && !active(head) && !active(entry) && sameOperation(head, entry) && head.title === entry.title &&
    head.phase === entry.phase && head.detail === entry.detail && entry.time - head.time < 2000) remaining.shift()
  let finished = 0
  return [entry, ...remaining].filter(item => active(item) || ++finished <= 32)
}

const stages: Record<ProgressEvent['stage'], string> = {
  resolve: '正在读取资料', segment: '正在分段', extract: '正在提取要点', link: '正在关联主题',
  persist: '正在保存', coverage: '正在更新主题覆盖', done: '正在收尾', error: '处理遇到问题',
}

// 详细消息可能包含路径、标题或用户输入，只在资料页本次任务内展示。
export function queueProgress(progress?: ProgressEvent | null) {
  if (!progress) return '正在处理'
  const detail = stages[progress.stage]
  const { done, total } = progress
  return typeof done === 'number' && total && done >= 0 && done <= total ? `${detail} ${done} / ${total}` : detail
}

export function jobResult(job: QueueJob): string {
  if (job.status === 'failed') return job.error || '采集失败，请在资料页重试'
  if (job.error) return job.error
  if (job.duplicates && !job.saved) return '资料库已有相同内容，未重复保存'
  if (job.duplicates) return `新增 ${job.saved} 份，已有 ${job.duplicates} 份`
  return job.saved ? `已保存 ${job.saved} 份资料` : '整理完成'
}

export function jobActivity(job: QueueJob): Activity {
  const status = job.status === 'failed' ? job.saved || job.duplicates ? 'partial' : 'failed'
    : job.error ? 'partial' : 'done'
  const detail = status === 'done' ? jobResult(job)
    : job.failed ? `新增 ${job.saved ?? 0} 份，失败 ${job.failed} 份` : '请到资料页查看处理详情'
  return { id: 'job:' + job.id, title: job.persistent ? '采集资料' : '重新整理', phase: status, detail,
    time: job.finishedAt ?? Date.now(), group: 'jobs' }
}
