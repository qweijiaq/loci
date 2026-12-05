import { useEffect, useRef, useState } from 'react'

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
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: 'text' | 'password'
  className?: string
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void
  mono?: boolean
}) {
  return (
    <input
      className={`ui-input ${mono ? 'mono' : ''} ${className}`.trim()}
      type={type}
      value={value}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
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
      onKeyDown={onKeyDown}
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
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handler = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const current = options.find((option) => option.value === value)
  let lastGroup = ''

  return (
    <div className={`ui-select ${className}`.trim()} ref={ref}>
      <button
        type="button"
        className="ui-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) setOpen(false)
          if (event.key === 'ArrowDown' && !open) setOpen(true)
        }}
      >
        <span className={current ? '' : 'placeholder'}>{current?.label ?? (value || placeholder || '选择…')}</span>
        <span className="ui-caret">▾</span>
      </button>
      {open && (
        <div
          className="ui-select-popover"
          role="listbox"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false)
          }}
        >
          {options.map((option) => {
            const header = option.group && option.group !== lastGroup ? option.group : null
            lastGroup = option.group ?? lastGroup
            return (
              <div key={option.value}>
                {header && <div className="ui-option-group">{header}</div>}
                <button
                  type="button"
                  className={option.value === value ? 'ui-option active' : 'ui-option'}
                  onClick={() => {
                    onChange(option.value)
                    setOpen(false)
                  }}
                >
                  {option.label}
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
  return (
    <div className="ui-number">
      <button type="button" onClick={() => onChange(clamp(value - 1))} disabled={value <= min}>
        −
      </button>
      <input
        className="ui-input"
        inputMode="numeric"
        value={String(value)}
        onChange={(event) => {
          const parsed = Number.parseInt(event.target.value.replace(/\D/g, ''), 10)
          if (Number.isFinite(parsed)) onChange(clamp(parsed))
          else onChange(min)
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
            aria-label="remove"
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
