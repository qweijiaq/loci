import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Activity, Phase } from '../../shared/operations.js'
import { active, clearHistory, useHistory, useJobs } from '../activity.js'
import { queueProgress, unresolved } from '../activity-model.js'
import { fullDateTime, relativeTime } from '../lib.js'
import { Icon } from './Icon.js'

const labels: Record<Phase, string> = {
  running: '进行中', waiting: '排队中', done: '完成', failed: '失败',
  skipped: '未执行', cancelled: '已取消', partial: '部分完成',
}

function Entry({ entry }: { entry: Activity }) {
  return <li className="activity-entry" data-phase={entry.phase}>
    <div className="activity-copy">
      <strong>{entry.title}</strong>
      {entry.detail && <span>{entry.detail}</span>}
    </div>
    <div className="activity-meta">
      <span>{labels[entry.phase]}</span>
      {!active(entry) && <time dateTime={new Date(entry.time).toISOString()} data-tip={fullDateTime(entry.time)}>
        {relativeTime(entry.time)}
      </time>}
    </div>
  </li>
}

export function ActivityCenter({ showJobs }: { showJobs: () => void }) {
  const entries = useHistory()
  const jobs = useJobs()
  const [open, setOpen] = useState(false)
  const [seen, setSeen] = useState(0)
  const [now, setNow] = useState(Date.now)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const running = entries.filter(active)
  const finished = entries.filter(entry => !active(entry))
  const latest = finished[0]
  const issue = unresolved(finished, seen)
  const pending = jobs?.pending.length ?? 0
  const failed = jobs?.finished.filter(job => job.status === 'failed').length ?? 0
  const working = running.length + (jobs?.running ? 1 : 0)
  const queueTitle = jobs?.paused ? pending ? `${pending} 项暂停排队` : '后续采集已暂停'
    : pending ? `${pending} 项等待采集` : ''
  const flash = latest && latest.time + 3400 > now && !latest.quiet &&
    latest.phase !== 'failed' && latest.phase !== 'partial' ? latest : undefined
  const label = working ? jobs?.running ? '正在采集' : running[0]!.title
    : queueTitle || (issue && !open ? issue.title + ' · ' + labels[issue.phase] :
        flash && !open ? flash.title + ' · ' + labels[flash.phase] : '操作记录')
  const badge = working + pending
  function close(restore: boolean) {
    setOpen(false)
    if (restore) trigger.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (!latest) return
    if (open) setSeen(latest.time)
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, latest.time + 3450 - Date.now()))
    return () => window.clearTimeout(timer)
  }, [latest, open])
  useLayoutEffect(() => {
    if (!open) return
    const box = panel.current!
    const anchor = trigger.current!
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      box.style.left = Math.max(12, Math.min(rect.left, window.innerWidth - box.offsetWidth - 12)) + 'px'
      box.style.bottom = Math.max(12, Math.min(window.innerHeight - rect.top + 8, window.innerHeight - box.offsetHeight - 12)) + 'px'
    }
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!box.contains(target) && !anchor.contains(target)) close(false)
    }
    const observer = new ResizeObserver(place)
    observer.observe(box)
    observer.observe(anchor)
    place()
    box.querySelector('button')?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    const clock = window.setInterval(() => setNow(Date.now()), 30000)
    return () => {
      observer.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.clearInterval(clock)
    }
  }, [open])
  return <>
    <button type="button" className="activity-trigger" ref={trigger} aria-label="操作记录"
      data-state={issue && !open ? 'issue' : working ? 'running' : 'idle'}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? 'activity-panel' : undefined}
      data-tip={label === '操作记录' ? label : '操作记录 · ' + label}
      onClick={() => setOpen(!open)}>
      <Icon name="activity" size={17} />
      <span aria-live="polite" aria-atomic="true">{label}</span>
      {badge > 0 && <b>{badge}</b>}
    </button>
    {open && createPortal(
      <div id="activity-panel" className="activity-panel" ref={panel} role="dialog" aria-labelledby="activity-title"
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true) }
          if (e.key !== 'Tab') return
          const items = e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, [tabindex="0"]')
          const from = e.shiftKey ? 0 : items.length - 1
          if (items[from] === document.activeElement) {
            e.preventDefault()
            items[e.shiftKey ? items.length - 1 : 0]?.focus()
          }
        }}>
        <header>
          <h2 id="activity-title">操作记录</h2>
          <button className="btn btn-ghost btn-small" onClick={() => close(true)} aria-label="关闭操作记录">
            <Icon name="close" />
          </button>
        </header>
        <div className="activity-scroll" role="region" aria-label="任务与最近操作" tabIndex={0}>
          {(jobs?.running || pending > 0 || failed > 0 || jobs?.paused) && <button className="activity-jobs"
            onClick={() => { close(false); showJobs() }}>
            <span><strong>采集队列</strong>
              <span>{[jobs?.running ? queueProgress(jobs.progress) : '', queueTitle,
                failed ? `${failed} 项失败` : ''].filter(Boolean).join(' · ')}</span>
            </span>
            <Icon name="next" size={16} />
          </button>}
          {running.length > 0 && <ul>{running.map(entry => <Entry key={entry.id} entry={entry} />)}</ul>}
          {finished.length > 0 ? <>
            <div className="activity-heading">
              <span>最近操作</span>
              <button type="button" className="btn btn-small btn-ghost" onClick={() => {
                panel.current?.querySelector('button')?.focus()
                clearHistory()
              }}>清空记录</button>
            </div>
            <ul>{finished.map(entry => <Entry key={entry.id} entry={entry} />)}</ul>
          </> : !working && !pending && !failed && !jobs?.paused &&
            <p className="activity-empty">暂无操作记录</p>}
        </div>
      </div>, document.body)}
  </>
}
