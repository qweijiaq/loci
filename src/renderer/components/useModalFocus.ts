import { useLayoutEffect, useRef } from 'react'

const focusable = 'button:enabled,input:enabled,textarea:enabled,a[href],[tabindex]:not([tabindex="-1"])'
const dialogs: HTMLElement[] = []

// 每个自绘弹窗只管理自己的焦点。嵌套的来源抽屉关闭后，回到原来的引用或搜索框。
export function useModalFocus(open: boolean, initial?: string) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const layer = root.current
    if (!open || !layer) return
    const previous = document.activeElement
    const controls = () => [...layer.querySelectorAll<HTMLElement>(focusable)].filter(el =>
      el.getClientRects().length && !el.closest('[inert],[hidden]') && el.closest('[role="dialog"]') === layer)
    const start = () => {
      const target = initial ? layer.querySelector<HTMLElement>(initial) : null
      ;(target ?? controls()[0] ?? layer).focus({ preventScroll:true })
    }
    dialogs.push(layer)
    const top = () => dialogs.at(-1) === layer
    function keydown(event: KeyboardEvent) {
      if (!top() || event.isComposing || event.defaultPrevented || event.key !== 'Tab') return
      const entries = controls()
      const current = document.activeElement
      const edge = event.shiftKey ? entries[0] : entries.at(-1)
      if (!entries.length || current === edge || !entries.some(el=>el===current)) {
        event.preventDefault()
        ;((event.shiftKey ? entries.at(-1) : entries[0]) ?? layer)?.focus()
      }
    }
    function focusin(event: FocusEvent) {
      if (top() && !layer?.contains(event.target as Node)) start()
    }
    if (!layer.contains(document.activeElement)) start()
    document.addEventListener('keydown', keydown)
    document.addEventListener('focusin',focusin)
    return () => {
      const wasTop = top()
      const index = dialogs.indexOf(layer)
      if (index >= 0) dialogs.splice(index,1)
      document.removeEventListener('keydown',keydown)
      document.removeEventListener('focusin',focusin)
      if (!wasTop) return
      // 等 React 移除底层区域的 inert 属性。导航到新页面时尊重新页面自己的初始焦点。
      queueMicrotask(() => {
        if (previous instanceof HTMLElement && previous.isConnected &&
            (!document.activeElement || document.activeElement === document.body || layer.contains(document.activeElement))) {
          previous.focus({ preventScroll:true })
        }
      })
    }
  }, [open, initial])
  return root
}
