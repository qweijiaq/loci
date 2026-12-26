import { Icon } from './Icon.js'
import { useId, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

/* ------------------------------------------------------------------ */
/* 自定义控件：统一外观，不依赖原生下拉 / 数字步进器                      */
/* ------------------------------------------------------------------ */

export function TextField({
  value,
  onChange,
  placeholder,
  type = 'text',
  className = '',
  onKeyDown,
  disabled,
  inputRef,
  mono,
  label,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: 'text' | 'password'
  className?: string
  disabled?: boolean
  inputRef?: React.Ref<HTMLInputElement>
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void
  mono?: boolean
  label?: string
}) {
  return (
    <input
      className={`ui-input ${mono ? 'mono' : ''} ${className}`.trim()}
      aria-label={label ?? placeholder}
      type={type}
      value={value}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => { if (!event.nativeEvent.isComposing) onKeyDown?.(event) }}
      ref={inputRef}
      disabled={disabled}
      spellCheck={false}
    />
  )
}

export function TextArea({
  value,
  onChange,
  placeholder,
  className = '',
  minHeight,
  onKeyDown,
  disabled,
  inputRef,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
  minHeight?: number
  disabled?: boolean
  inputRef?: React.Ref<HTMLTextAreaElement>
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void
}) {
  return (
    <textarea
      className={`ui-textarea ${className}`.trim()}
      value={value}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => { if (!event.nativeEvent.isComposing) onKeyDown?.(event) }}
      aria-label={placeholder}
      style={minHeight ? { minHeight } : undefined}
      ref={inputRef}
      disabled={disabled}
      spellCheck={false}
    />
  )
}

export interface SelectOption {
  value: string
  label: string
  group?: string
}

// 菜单根据触发器和实际滚动容器重新测量。窗口缩放、页面滚动时保持在视口内。
export function useMenuPlacement(trigger: RefObject<HTMLButtonElement | null>, open: boolean, preferred: number) {
  const [placement, setPlacement] = useState({ up: false, height: preferred })
  useLayoutEffect(() => {
    const target = trigger.current
    if (!open || !target) return
    const viewport = target.closest('.main, [role=dialog]')
    const update = () => {
      const rect = target.getBoundingClientRect()
      const container = viewport?.getBoundingClientRect()
      const below = Math.min(window.innerHeight, container?.bottom ?? window.innerHeight) - rect.bottom
      const above = rect.top - Math.max(0, container?.top ?? 0)
      const up = below < preferred + 14 && above > below
      const height = Math.max(0, Math.min(preferred, (up ? above : below) - 14))
      setPlacement(prev => prev.up === up && prev.height === height ? prev : { up, height })
    }
    const observer = new ResizeObserver(update)
    observer.observe(target)
    if (viewport) observer.observe(viewport)
    update()
    window.addEventListener('resize', update)
    document.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      document.removeEventListener('scroll', update, true)
      observer.disconnect()
    }
  }, [open, preferred, trigger])
  return placement
}

export function Select({
  value,
  options,
  onChange,
  placeholder,
  className = '',
  disabled = false,
}: {
  disabled?: boolean
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  className?: string
}) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [highlighted, setHighlighted] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const { up, height } = useMenuPlacement(triggerRef, open, Math.min(280, options.length * 40 + 16))
  const inactive = disabled || !options.length
  useEffect(() => {
    if (inactive) setOpen(false)
    setHighlighted(index => Math.max(0, Math.min(index, options.length - 1)))
  }, [inactive, options.length])

  useEffect(() => {
    if (!open) return
    const handler = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  useEffect(() => {
    if (!open) return
    const el = ref.current?.querySelector<HTMLElement>('.highlighted')
    const list = document.getElementById(listId)
    if (!el || !list) return
    const row = el.getBoundingClientRect()
    const box = list.getBoundingClientRect()
    if (row.top < box.top) list.scrollTop += row.top - box.top
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom
  }, [open, highlighted, listId])

  function openMenu() {
    const index = Math.max(0, options.findIndex((option) => option.value === value))
    setHighlighted(index)
    triggerRef.current?.focus({ preventScroll: true })
    setOpen(true)
  }

  function choose(option: SelectOption) {
    onChange(option.value)
    setOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
  }

  function move(delta: number) {
    if (options.length === 0) return
    setHighlighted((index) => (index + delta + options.length) % options.length)
  }

  const current = options.find((option) => option.value === value)
  let lastGroup = ''

  return (
    <div className={`ui-select ${className}`.trim()} ref={ref}>
      <button
        type="button"
        ref={triggerRef}
        disabled={inactive}
        className="ui-select-trigger"
        role="combobox"
        aria-label={placeholder ?? current?.label ?? '选择'}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && options[highlighted] ? listId + highlighted : undefined}
        aria-haspopup="listbox"
        onBlur={() => setOpen(false)}
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape' && open) {
            event.stopPropagation()
            setOpen(false)
            return
          }
          if (open && (event.key === 'Home' || event.key === 'End')) {
            event.preventDefault()
            setHighlighted(event.key === 'Home' ? 0 : options.length - 1)
            return
          }
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            if (!open) openMenu()
            else move(1)
            return
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault()
            if (!open) openMenu()
            else move(-1)
            return
          }
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            if (!open) return openMenu()
            const option = options[highlighted]
            if (option) choose(option)
          }
        }}
      >
        <span className={current ? '' : 'placeholder'}>{current?.label ?? (value || placeholder || '选择…')}</span>
        <span className="ui-caret"><Icon name="down" /></span>
      </button>
      {open && (
        <div className={up ? 'ui-select-popover up' : 'ui-select-popover'} role="listbox" id={listId} style={{ maxHeight: height }} onMouseDown={(event) => event.preventDefault()}>
          {options.map((option, index) => {
            const header = option.group && option.group !== lastGroup ? option.group : null
            lastGroup = option.group ?? lastGroup
            const active = option.value === value
            const hovering = option.value === options[highlighted]?.value
            return (
              <div key={option.value}>
                {header && <div className="ui-option-group">{header}</div>}
                <button
                  type="button"
                  role="option"
                  id={listId + index}
                  aria-selected={active}
                  tabIndex={-1}
                  className={`ui-option ${active ? 'active' : ''} ${hovering ? 'highlighted' : ''}`.trim()}
                  onPointerMove={e => { if (e.pointerType === 'mouse') setHighlighted(index) }}
                  onClick={() => choose(option)}
                >
                  {option.label}
                  {active && <Icon name="check" size={14} />}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function NumberField({
  value, onChange, min, max, disabled = false, label = '数值',
}: {
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  disabled?: boolean
  label?: string
}) {
  // 回车统一由失焦提交，避免 Enter 和 blur 各写一次。清空或输入非法内容时恢复原值。
  const [draft, setDraft] = useState<string | null>(null)
  const raw = draft?.normalize('NFKC').trim()
  const parsed = raw && /^-?\d+$/.test(raw) ? Number(raw) : value
  const clamp = (n: number) => Math.min(max, Math.max(min, n))
  const current = clamp(parsed)
  function commit(next: number) {
    setDraft(null)
    const result = clamp(next)
    if (!disabled && result !== value) onChange(result)
  }
  return (
    <div className="ui-number">
      <button type="button" onMouseDown={e => e.preventDefault()} aria-label={'减少' + label}
        onClick={() => commit(current - 1)} disabled={disabled || current <= min}>−</button>
      <input
        className="ui-input" inputMode="numeric" role="spinbutton"
        aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={current}
        disabled={disabled} value={draft ?? String(value)}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => commit(current)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          } else if (event.key === 'Escape') {
            event.stopPropagation()
            setDraft(null)
          } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            commit(current + (event.key === 'ArrowUp' ? 1 : -1))
          }
        }}
      />
      <button type="button" onMouseDown={e => e.preventDefault()} aria-label={'增加' + label}
        onClick={() => commit(current + 1)} disabled={disabled || current >= max}>+</button>
    </div>
  )
}

export function ChipInput({
  disabled,
  value,
  onChange,
  placeholder,
}: {
  disabled?: boolean
  value: string[]
  onChange: (value: string[]) => void
  placeholder?: string
}) {
  const [text, setText] = useState('')

  const add = () => {
    const item = text.trim()
    if (!item) return
    if (!value.includes(item)) onChange([...value, item])
    setText('')
  }

  return (
    <div className="ui-chips">
      {value.map((item) => (
        <span className="ui-chip" key={item}>
          {item}
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(value.filter((existing) => existing !== item))}
            aria-label={`移除 ${item}`}
          >
            ×
          </button>
        </span>
      ))}
      <div className="ui-chip-input">
        <input
          className="ui-input"
          value={text}
          disabled={disabled}
          aria-label={placeholder ?? '模型 ID'}
          placeholder={placeholder ?? '输入模型名，回车添加'}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              add()
            }
            if (event.key === 'Backspace' && !text && value.length > 0) {
              onChange(value.slice(0, -1))
            }
          }}
          spellCheck={false}
        />
      </div>
    </div>
  )
}
