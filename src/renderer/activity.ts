import { useSyncExternalStore } from 'react'
import type { Activity } from '../shared/operations.js'
import type { IngestJobState, QueueJob } from '../shared/protocol.js'

import { active, jobActivity, updateHistory } from './activity-model.js'
export { active, jobResult } from './activity-model.js'

let history: Activity[] = []
let jobs: IngestJobState | null = null
// 快速完成、取消和跨页都会使任务移出可见快照，保留短期结果，供迟到的入队回执核对。
const terminal = new Map<string, QueueJob | 'cancelled'>()
export function jobStatus(id: string, state: IngestJobState | null = jobs) {
  if (state?.running?.id === id) return state.running
  return state?.pending.find(item => item.id === id) ??
    state?.finished.find(item => item.id === id) ?? terminal.get(id)
}
const historyListeners = new Set<() => void>()
const jobListeners = new Set<() => void>()

export function announce(entry: Activity) {
  const next = updateHistory(history, entry)
  if (history === next) return
  history = next
  historyListeners.forEach(listener => listener())
}
export function clearHistory() {
  history = history.filter(active)
  historyListeners.forEach(listener => listener())
}

export function subscribeJobs(listener: () => void) {
  jobListeners.add(listener)
  return () => { jobListeners.delete(listener) }
}
export function currentJobs() { return jobs }
export function useJobs() { return useSyncExternalStore(subscribeJobs, currentJobs) }
function subscribeHistory(listener: () => void) {
  historyListeners.add(listener)
  return () => { historyListeners.delete(listener) }
}
export function useHistory() { return useSyncExternalStore(subscribeHistory, () => history) }

// 先订阅，再读取快照。若推送抢先到达，不能让较旧的查询覆盖它。
export function watchActivity() {
  const off = window.kg.onOperation(announce)
  const applyJobs = (next: IngestJobState) => {
    const previous = jobs
    jobs = next
    const current = new Set([...next.finished, ...next.pending, ...(next.running ? [next.running] : [])].map(item => item.id))
    for (const item of previous?.pending ?? []) if (!current.has(item.id)) terminal.set(item.id, 'cancelled')
    const known = new Set(previous?.finished.map(job => job.id))
    for (const job of [...next.finished].reverse()) {
      if (!known.has(job.id) && job.finishedAt) {
        terminal.set(job.id, job)
        announce(jobActivity(job))
      }
    }
    while (terminal.size > 64) terminal.delete(terminal.keys().next().value!)
    jobListeners.forEach(listener => listener())
  }
  const unsubscribe = window.kg.onJobs(applyJobs)
  const offProgress = window.kg.onJobProgress(({id,progress}) => {
    if (!jobs?.running || jobs.running.id !== id) return
    jobs = { ...jobs, progress, running: { ...jobs.running, message:progress.message } }
    jobListeners.forEach(listener => listener())
  })
  let mounted = true
  void window.kg.jobState().then(initial => {
    if (mounted && !jobs) applyJobs(initial)
  }).catch(() => { /* 读取失败已在操作记录展示 */ })
  return () => { mounted = false; off(); unsubscribe(); offProgress() }
}
