import { useMenuPlacement } from './controls.js'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from './Icon.js'
import { filterModels, type ModelOption } from './model-search.js'

interface SearchProps {
  options: ModelOption[]
  label: string
  selected: string[]
  multiple?: boolean
  disabled?: boolean
  onChoose: (value: string) => void
  onClose: () => void
}

export function ModelSearch({ options, label, selected, multiple, disabled, onChoose, onClose }: SearchProps) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [index, highlight] = useState(() => multiple ? 0 : Math.max(0, options.findIndex(o => o.value === selected[0])))
  const results = useMemo(() => filterModels(options, query), [options, query])
  const active = Math.min(index, results.length - 1)
  const chosen = new Set(selected)
  const count = results.length - Number(results.at(-1)?.value === '__custom__')

  useLayoutEffect(() => { input.current?.focus({ preventScroll: !multiple }) }, [multiple])
  useLayoutEffect(() => {
    const box = list.current
    const row = document.getElementById(id + active)
    if (!box || !row) return
    const rect = row.getBoundingClientRect()
    const bounds = box.getBoundingClientRect()
    if (!active) box.scrollTop = 0
    else if (rect.top < bounds.top) box.scrollTop += rect.top - bounds.top
    else if (rect.bottom > bounds.bottom) box.scrollTop += rect.bottom - bounds.bottom
  }, [active, id, query, results.length])

  function search(text: string) {
    setQuery(text)
    highlight(0)
  }

  return (
    <div className="model-search">
      <div className="model-search-field">
        <Icon name="search" />
        <input ref={input} role="combobox" aria-label={label} aria-autocomplete="list"
          aria-controls={id} aria-expanded="true" aria-activedescendant={active >= 0 ? id + active : undefined}
          value={query} spellCheck={false} autoComplete="off"
          placeholder={multiple ? '搜索模型名称或 ID' : '搜索模型或连接名'}
          onChange={e => search(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'PageUp' || e.key === 'PageDown' || (!query && ['Home','End'].includes(e.key))) {
              e.preventDefault()
              const next = e.key === 'Home' ? 0 : e.key === 'End' ? results.length - 1 :
                active + (e.key === 'PageDown' ? 6 : -6)
              highlight(Math.max(0, Math.min(results.length - 1, next)))
              return
            }
            if (!['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(e.key)) return
            e.preventDefault()
            e.stopPropagation()
            if (e.key === 'Escape') {
              if (multiple && query) search('')
              else onClose()
            } else if (e.key === 'Enter') {
              if (!disabled && results[active]) onChoose(results[active].value)
            } else if (results.length) {
              highlight((active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
            }
          }}
        />
        <span className="hint" role="status">{count} 个</span>
        {query && <button type="button" className="model-search-clear" aria-label="清空搜索"
          onMouseDown={e => e.preventDefault()} onClick={() => { search(''); input.current?.focus() }}>
          <Icon name="close" size={14} />
        </button>}
      </div>
      <div className="model-results" id={id} ref={list} role="listbox" aria-label={label}
        aria-multiselectable={multiple} onMouseDown={e => e.preventDefault()}>
        {results.map((option, i) => {
          const checked = chosen.has(option.value)
          return (
            <div key={option.value} role="presentation">
              {option.group && results[i - 1]?.group !== option.group &&
                <div className="ui-option-group">{option.group}</div>}
              <button type="button" role="option" disabled={disabled} tabIndex={-1} id={id + i} aria-selected={checked}
                className={`ui-option${checked ? ' active' : ''}${active === i ? ' highlighted' : ''}`}
                onMouseMove={() => highlight(i)} onClick={() => onChoose(option.value)}>
                <span>{option.label}</span>
                {checked && <Icon name="check" size={14} />}
              </button>
            </div>
          )
        })}
      </div>
      {!results.length && <div className="model-search-empty hint">没有匹配的模型，试试更短的关键词</div>}
    </div>
  )
}

export function ModelDropdown({ options, label, value, onChange }: {
  options: ModelOption[]
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const placement = useMenuPlacement(trigger, expanded, 300)
  const position = expanded ? placement : null
  const current = options.find(o => o.value === value)
  function close() {
    setExpanded(false)
    trigger.current?.focus({ preventScroll: true })
  }
  function open() {
    setExpanded(true)
  }
  return (
    <div className="ui-select model-dropdown" onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false)
    }}>
      <button ref={trigger} className="ui-select-trigger" type="button" aria-haspopup="listbox"
        aria-expanded={!!position} aria-label={label + '，' + (current?.label ?? value)}
        onMouseDown={e => { if (position) e.preventDefault() }}
        onClick={() => position ? close() : open()}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open() }
          if (e.key === 'Escape' && position) { e.stopPropagation(); close() }
        }}>
        <span>{current?.label || value || '选择一个模型…'}</span>
        <span className="ui-caret"><Icon name="down" /></span>
      </button>
      {position && (
        <div className={'ui-select-popover' + (position.up ? ' up' : '')} style={{ maxHeight: position.height }}>
          <ModelSearch options={options} label={label} selected={[value]} onClose={close}
            onChoose={next => { onChange(next); close() }} />
        </div>
      )}
    </div>
  )
}
