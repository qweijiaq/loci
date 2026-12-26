import { useEffect, useRef } from 'react'

// 只有最近被指向或聚焦的段落可以占用右侧空白。短段落共用这列空间，避免出现两组按钮。
function place(row: HTMLElement) {
  const tools = row.querySelector<HTMLElement>('.item-passage-actions')
  const list = row.parentElement
  if (!tools || !list) return
  const area = list.getBoundingClientRect()
  const paragraph = row.getBoundingClientRect()
  const dock = row.closest('.item-view')?.querySelector('.reader-dock')
  const top = Math.max(area.top, (dock?.getBoundingClientRect().bottom ?? 0) + 6)
  const bottom = Math.min(area.bottom, window.innerHeight - 10)
  const y = Math.max(top, Math.min(paragraph.top, bottom - tools.offsetHeight))
  tools.style.top = Math.round(y - paragraph.top) + 'px'
}

export function usePassageTools() {
  const current = useRef<HTMLElement | null>(null)
  useEffect(() => {
    let frame = 0
    const reposition = () => {
      const row = current.current
      if (!row?.isConnected) { current.current = null; return }
      if (frame || !row.matches(':hover, :focus-within')) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (current.current?.isConnected) place(current.current)
      })
    }
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [])

  return (row: HTMLElement) => {
    if (row !== current.current) {
      current.current?.removeAttribute('data-tools')
      current.current = row
      row.dataset.tools = ''
    }
    place(row)
  }
}
