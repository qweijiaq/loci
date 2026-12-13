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

export function SidebarGrip({ collapsed, toggle, width, resize }: {
  collapsed: boolean
  toggle: () => void
  width: number
  resize: (width: number) => void
}) {
  return <>
    <button className="rail-toggle" onClick={toggle} aria-expanded={!collapsed}
      aria-label={collapsed ? '展开侧栏' : '收起侧栏'}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
        <rect x="2" y="3" width="16" height="14" rx="3"/><path d="M7 3v14"/>
      </svg>
    </button>
    {!collapsed && <div className="rail-grip" role="separator" tabIndex={0} aria-label="侧栏宽度"
      aria-orientation="vertical" aria-valuenow={width} aria-valuemin={200} aria-valuemax={320}
      onDoubleClick={() => resize(224)}
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX) }}
      onKeyDown={e => {
        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault()
          resize(width + (e.key === 'ArrowLeft' ? -8 : 8))
        }
      }} />}
  </>
}

export function UndoRemoval({ ids, done }: { ids: string[]; done: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (busy || error) return
    const timer = setTimeout(done, 12000)
    return () => clearTimeout(timer)
  }, [busy, error, done])
  async function undo() {
    setBusy(true)
    try {
      for (const id of ids) {
        if (!(await window.kg.restoreDeleted(id)).ok) throw new Error('部分资料未恢复，请查看最近移走。')
      }
      done()
    } catch (err) { setError(readError(err)) }
    finally { setBusy(false) }
  }
  return <div className="undo-toast" role="status">
    {error || `已移走 ${ids.length} 条资料`}
    {!error && <button className="btn btn-small btn-primary" disabled={busy} onClick={() => void undo()}>撤销</button>}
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
