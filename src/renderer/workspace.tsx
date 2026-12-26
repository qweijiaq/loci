import { useEffect, useRef, useState } from 'react'
import { readError } from './lib.js'

// Keep the view position while its content is being reloaded after a return.
const positions = new Map<string, number>()
export function usePosition(key: string) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const main = ref.current
    if (!main) return
    const top = positions.get(key) ?? 0
    const restore = () => {
      main.scrollTop = top
      if (main.scrollTop >= top - 1) stop()
    }
    const observer = new ResizeObserver(restore)
    const stop = () => observer.disconnect()
    const timer = setTimeout(stop, 2000)
    if (main.firstElementChild && top) observer.observe(main.firstElementChild)
    main.addEventListener('wheel', stop)
    main.addEventListener('pointerdown', stop)
    restore()
    const remember = () => positions.set(key, main.scrollTop)
    main.addEventListener('scroll', remember)
    return () => {
      clearTimeout(timer)
      stop()
      main.removeEventListener('wheel', stop)
      main.removeEventListener('pointerdown', stop)
      main.removeEventListener('scroll', remember)
    }
  }, [key])
  return ref
}

function railLimit() {
  return Math.min(320, Math.max(200, Math.floor(window.innerWidth * 0.27)))
}

export function SidebarGrip({ collapsed, toggle, width, resize }: {
  collapsed: boolean
  toggle: () => void
  width: number
  resize: (width: number) => void
}) {
  const [maximum, setMaximum] = useState(() => railLimit())
  const drag = useRef<{ id: number; start: number; actual: number; previous: number } | null>(null)
  const actual = Math.min(width, maximum)
  useEffect(() => {
    const update = () => setMaximum(railLimit())
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  function finish(el: HTMLDivElement, cancel: boolean) {
    const current = drag.current
    if (!current) return
    drag.current = null
    if (el.hasPointerCapture(current.id)) el.releasePointerCapture(current.id)
    if (cancel) resize(current.previous)
  }
  return <>
    <button className="rail-toggle" onClick={toggle} aria-expanded={!collapsed}
      aria-label={collapsed ? '展开侧栏' : '收起侧栏'}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
        <rect x="2" y="3" width="16" height="14" rx="3"/><path d="M7 3v14"/>
      </svg>
    </button>
    {!collapsed && <div className="rail-grip" role="separator" tabIndex={0} aria-label="侧栏宽度"
      aria-orientation="vertical" aria-valuenow={actual} aria-valuemin={200} aria-valuemax={maximum}
      aria-valuetext={actual + ' 像素'}
      onDoubleClick={() => resize(Math.min(maximum, 224))}
      onPointerDown={e => {
        if (drag.current || !e.isPrimary || e.button !== 0) return
        e.preventDefault()
        e.currentTarget.focus({ preventScroll: true })
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, start: e.clientX, actual, previous: width }
      }}
      onPointerMove={e => {
        const current = drag.current
        if (current?.id === e.pointerId) resize(Math.min(maximum, current.actual + e.clientX - current.start))
      }}
      onPointerUp={e => { if (drag.current?.id === e.pointerId) finish(e.currentTarget, false) }}
      onPointerCancel={e => { if (drag.current?.id === e.pointerId) finish(e.currentTarget, true) }}
      onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) finish(e.currentTarget, true) }}
      onKeyDown={e => {
        if (e.key === 'Escape' && drag.current) {
          e.preventDefault()
          e.stopPropagation()
          finish(e.currentTarget, true)
          return
        }
        const step = e.shiftKey ? 24 : 8
        const sizes: Record<string, number> = {
          ArrowLeft: actual - step, ArrowRight: actual + step, Home: 200, End: maximum,
        }
        const next = sizes[e.key]
        if (next !== undefined && !drag.current) {
          e.preventDefault()
          resize(Math.min(maximum, next))
        }
      }} />}
  </>
}

export function UndoRemoval({ ids, done }: { ids: string[]; done: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pointed, setPointed] = useState(false)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (busy || error || pointed || focused) return
    let timer: number | undefined
    function schedule() {
      window.clearTimeout(timer)
      if (!document.hidden) timer = window.setTimeout(done, 12000)
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [busy, error, pointed, focused, done])
  const [remaining, setRemaining] = useState(ids)
  async function undo() {
    if (busy) return
    setBusy(true)
    setError('')
    const failed: string[] = []
    for (const id of remaining) {
      try {
        if (!(await window.kg.restoreDeleted(id)).ok) failed.push(id)
      } catch { failed.push(id) }
    }
    if (!failed.length) done()
    else {
      setRemaining(failed)
      setError(`已恢复 ${ids.length - failed.length} 条，${failed.length} 条状态已变化或恢复失败`)
    }
    setBusy(false)
  }
  return <div className="undo-toast" role="status"
    onPointerEnter={() => setPointed(true)} onPointerLeave={() => setPointed(false)}
    onFocus={() => setFocused(true)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}>
    {error || `已移走 ${ids.length} 条资料`}
    <button className="btn btn-small btn-primary" disabled={busy} onClick={() => void undo()}>
      {busy ? '恢复中…' : error ? '重试' : '撤销'}
    </button>
    <button className="btn btn-small btn-ghost" disabled={busy} onClick={done}>关闭</button>
  </div>
}

export function Skeleton() {
  return <div className="loading-lines" role="status" aria-label="正在加载"><i/><i/><i/></div>
}

export function Tooltip() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const tip = ref.current!
    let target: Element | null = null
    let timer: ReturnType<typeof setTimeout>
    function hide() {
      clearTimeout(timer)
      if (target?.getAttribute('aria-describedby') === tip.id) target.removeAttribute('aria-describedby')
      target = null
      tip.hidden = true
    }
    function show(event: Event) {
      const next = event.target instanceof Element ? event.target.closest('[data-tip]') : null
      if (next === target) return
      hide()
      const text = next?.getAttribute('data-tip')
      if (!next || !text) return
      target = next
      timer = setTimeout(() => {
        if (!next.isConnected) return
        if (!next.hasAttribute('aria-describedby')) next.setAttribute('aria-describedby', tip.id)
        tip.textContent = text
        tip.hidden = false
        const r = next.getBoundingClientRect()
        const x = r.left + (r.width - tip.offsetWidth) / 2
        tip.style.left = Math.max(10, Math.min(x, innerWidth - tip.offsetWidth - 10)) + 'px'
        const y = r.top - tip.offsetHeight - 8
        tip.style.top = (y > 8 ? y : r.bottom + 8) + 'px'
      }, event.type === 'focusin' ? 150 : 450)
    }
    const events = ['focusout','pointerdown','keydown','scroll','mouseleave']
    document.addEventListener('pointerover', show)
    document.addEventListener('focusin', show)
    events.forEach(name => document.addEventListener(name, hide, true))
    return () => {
      hide()
      document.removeEventListener('pointerover', show)
      document.removeEventListener('focusin', show)
      events.forEach(name => document.removeEventListener(name, hide, true))
    }
  }, [])
  return <div id="workspace-tip" role="tooltip" className="workspace-tip" ref={ref} hidden />
}
