import { Icon } from './Icon.js'
import { useId, useEffect, useRef, useState } from 'react'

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
  mono,
  label,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: 'text' | 'password'
  className?: string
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
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
  minHeight?: number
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
      spellCheck={false}
    />
  )
}

export interface SelectOption {
  value: string
  label: string
  group?: string
}

export function Select({
  value,
  options,
  onChange,
  placeholder,
  className = '',
}: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  className?: string
}) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [up, setUp] = useState(false)
  const [highlighted, setHighlighted] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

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
    // 视口底部空间不足时向上展开，避免被截断
    const rect = ref.current?.getBoundingClientRect()
    if (rect) setUp(window.innerHeight - rect.bottom < 240 && rect.top > 240)
    setOpen(true)
  }

  function choose(option: SelectOption) {
    onChange(option.value)
    setOpen(false)
    triggerRef.current?.focus()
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
        <div className={up ? 'ui-select-popover up' : 'ui-select-popover'} role="listbox" id={listId} onMouseDown={(event) => event.preventDefault()}>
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
                  onMouseEnter={() => setHighlighted(options.findIndex((item) => item.value === option.value))}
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
  value,
  onChange,
  min,
  max,
}: {
  value: number
  onChange: (value: number) => void
  min: number
  max: number
}) {
  const clamp = (next: number) => Math.max(min, Math.min(max, Math.round(next)))
  const [draft, setDraft] = useState(String(value))

  useEffect(() => {
    setDraft(String(value))
  }, [value])

  function commit(raw: string) {
    const parsed = Number.parseInt(raw.replace(/\D/g, ''), 10)
    const next = Number.isFinite(parsed) ? clamp(parsed) : min
    onChange(next)
    setDraft(String(next))
  }

  return (
    <div className="ui-number">
      <button type="button" onClick={() => onChange(clamp(value - 1))} disabled={value <= min}>
        −
      </button>
      <input
        className="ui-input"
        inputMode="numeric"
        value={draft}
        onChange={(event) => setDraft(event.target.value.replace(/\D/g, ''))}
        onBlur={() => commit(draft)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') {
            commit(draft)
            event.currentTarget.blur()
          }
        }}
      />
      <button type="button" onClick={() => onChange(clamp(value + 1))} disabled={value >= max}>
        +
      </button>
    </div>
  )
}

export function ChipInput({
  value,
  onChange,
  placeholder,
}: {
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
