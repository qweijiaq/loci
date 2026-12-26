import { ModelDropdown, ModelSearch } from './ModelSearch.js'
import { useMemo, useRef, useState } from 'react'

import type { ProviderStatus } from '../../shared/models.js'
import type {
  PublicSettings,
  ConnectionPublic,
  ModelList,
  TestResult,
} from '../../shared/protocol.js'
import { PROVIDER_DEFAULT_BASE, providerInfo } from '../../core/ai/catalog.js'
import { ChipInput, Select, TextField } from './controls.js'
import { readError } from '../lib.js'

export type TestState = TestResult | 'testing' | undefined

export interface Draft {
  id?: string
  name: string
  provider: string
  baseUrl: string
  apiKey: string
  models: string[]
  enabled: boolean
}

export const DEFAULT_BASE = PROVIDER_DEFAULT_BASE

export function providerLabel(providers: ProviderStatus[], id: string): string {
  return providers.find((provider) => provider.id === id)?.label ?? id
}

export function modelWarning(ref: string, connections: ConnectionPublic[]): string | undefined {
  if (!ref) return undefined
  const name = ref.slice(0, ref.indexOf(':'))
  const connection = connections.find(item => item.name === name.trim())
  if (!connection) return `模型名称前缀「${name}」没有对应的连接`
  if (!connection.enabled) return `连接「${name}」已停用`
  if (!connection.usable) return `连接「${name}」还没有配置 Key`
  return undefined
}

export function ConnectionCard({
  connection,
  catalog,
  draft,
  providers,
  onSaved,
  onCreated,
  onCommitted,
  onDeleted,
  onCancel,
}: {
  connection?: ConnectionPublic
  catalog?: ModelList
  draft?: Draft
  providers: ProviderStatus[]
  onSaved: () => void
  onCommitted?: (next: PublicSettings) => void
  /** 新建连接保存成功后回调（用于在父层做一次连通性测试，避免被卸载吞掉结果） */
  onCreated?: (id: string, name: string) => void
  onDeleted?: () => void
  onCancel?: () => void
}) {
  const [name, setName] = useState(draft?.name ?? connection?.name ?? '')
  const [provider, setProvider] = useState(draft?.provider ?? connection?.provider ?? 'deepseek')
  const [baseUrl, setBaseUrl] = useState(draft?.baseUrl ?? connection?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState(draft?.apiKey ?? '')
  const [models, setModels] = useState<string[]>(draft?.models ?? connection?.models ?? [])
  const [showModels, setShowModels] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [enabled, setEnabled] = useState(draft?.enabled ?? connection?.enabled ?? true)
  const [state, setState] = useState<TestState>(undefined)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // 卡片里可点选的模型清单：默认内置目录，拉取端点后换成实时列表
  const toggle = useRef<HTMLButtonElement>(null)
  const [fetched, setFetched] = useState<ModelList>()
  const directory = fetched ?? (provider === connection?.provider ? catalog : undefined)
  const suggested = directory?.models.length ? directory.models : providerInfo(provider)?.models ?? []
  const suggestedSource = directory?.source ?? 'catalog'
  const modelOptions = useMemo(() => [...new Set(suggested)].map(value => ({ value, label: value })), [suggested])

  const isNew = !connection

  function changeProvider(next: string) {
    const currentDefault = DEFAULT_BASE[provider] ?? ''
    const nextDefault = DEFAULT_BASE[next] ?? ''
    setProvider(next)
    setFetched(undefined)
    setShowModels(false)
    // 用户没手动改过端点时，跟着协议一起换成新协议的默认地址
    if (!baseUrl.trim() || baseUrl.trim() === currentDefault) {
      setBaseUrl(nextDefault)
    }
  }

  async function save() {
    setBusy(true)
    setError('')
    try {
      const settings = await window.kg.saveConnection({
        id: connection?.id,
        name,
        provider,
        baseUrl,
        apiKey: apiKey.trim() || undefined,
        models,
        enabled,
      })
      setApiKey(current => current === apiKey ? '' : current)
      onSaved()
      // 新建连接成功后在父层触发一次连通性测试；本卡片马上会被卸载，不能在这里测
      const saved = settings.connections?.find((item) => item.name === name)
      if (isNew && saved) onCreated?.(saved.id, name)
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err).slice(0, 200))
    } finally {
      setBusy(false)
    }
  }

  async function runTest(connectionId: string) {
    setState('testing')
    try {
      const firstModel = models[0]
      const result = await window.kg.testConnection(
        connectionId,
        apiKey.trim() || undefined,
        firstModel ? `${name}:${firstModel}` : undefined,
      )
      setState(result)
    } catch (err) {
      setState(undefined)
      setError(String(err instanceof Error ? err.message : err).slice(0, 200))
    }
  }

  // 勾选/取消模型：已存在的连接立即落库，新建草稿仍走「创建」按钮
  function applyModels(next: string[]) {
    if (busy) return
    if (connection) void persist(next, enabled)
    else setModels(next)
  }

  function toggleModel(model: string) {
    applyModels(
      models.includes(model)
        ? models.filter((item) => item !== model)
        : [...models, model],
    )
  }

  // 即时操作只提交已保存连接上的选项，不能顺带写入尚未确认的新协议、地址或名称。
  async function persist(nextModels: string[], nextEnabled: boolean) {
    if (!connection || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await window.kg.saveConnection({
        id: connection.id, name: connection.name, provider: connection.provider,
        baseUrl: connection.baseUrl, models: nextModels, enabled: nextEnabled,
      })
      setEnabled(nextEnabled)
      setModels(nextModels)
      if (onCommitted) onCommitted(result)
      else onSaved()
    } catch (err) {
      setError(readError(err))
    } finally {
      setBusy(false)
    }
  }

  async function fetchModels() {
    setBusy(true)
    setError('')
    try {
      // 新建未落库时按表单当前协议/地址探测；已保存则按连接 id 探测
      const list = connection
        ? await window.kg.listConnectionModels(connection.id)
        : await window.kg.previewProviderModels({ provider, baseUrl, apiKey: apiKey.trim() || undefined })
      const found = list.models ?? []
      if (found.length > 0) {
        setFetched(list)
        setShowModels(true)
      } else {
        setError(list.note ?? '这个端点没有返回模型列表，可在下面手动填模型名')
      }
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err).slice(0, 200))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="connection-card" aria-busy={busy}>
      <div className="connection-head">
        <TextField
          className="conn-name"
          value={name} disabled={busy}
          onChange={setName}
          placeholder="连接名（用作模型名称前缀）"
        />
        <span
          className={connection?.hasKey ? 'key-dot on' : 'key-dot'}
          data-tip={connection?.hasKey ? '已配置 Key' : '尚未配置 Key'}
          aria-hidden="true"
        />
        <span className="hint">{connection?.hasKey ? '已配 Key' : '未配 Key'}</span>
        <button
          className={enabled ? 'switch on' : 'switch'}
          role="switch"
          aria-checked={enabled}
          aria-label="启用此连接"
          disabled={busy}
          onClick={() => {
            if (connection) void persist(models, !enabled)
            else setEnabled(!enabled)
          }}
        />
      </div>

      <div className="conn-grid">
        <label>
          <span>协议</span>
          <Select
            value={provider} disabled={busy}
            options={providers.map((item) => ({ value: item.id, label: item.label }))}
            onChange={changeProvider}
          />
        </label>

        <label>
          <span>Base URL</span>
          <TextField
            value={baseUrl} disabled={busy}
            onChange={setBaseUrl}
            placeholder={DEFAULT_BASE[provider] ?? 'https://…/v1'}
          />
        </label>

        <label>
          <span>API Key</span>
          <TextField
            type="password"
            value={apiKey} disabled={busy}
            onChange={setApiKey}
            placeholder={connection?.hasKey ? '已保存（留空不修改）' : '粘贴 Key'}
          />
        </label>
      </div>

      {(() => {
        const info = providerInfo(provider)
        if (!info?.hint && !info?.keyUrl) return null
        return (
          <div className="conn-hint">
            {info?.hint && <span>{info.hint}</span>}
            {info?.keyUrl && (
              <button
                type="button"
                className="link-btn"
                onClick={() => void window.kg.openExternal(info.keyUrl!).catch(err => setError(readError(err)))}
              >
                去获取 Key ↗
              </button>
            )}
          </div>
        )
      })()}

      <div className="conn-models-head">
        <button
          type="button"
          className="btn btn-small"
          ref={toggle}
          aria-expanded={showModels}
          onClick={() => setShowModels((value) => !value)}
        >
          {showModels ? '收起模型' : `选择模型${models.length > 0 ? `（已选 ${models.length}）` : ''}`}
        </button>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => void fetchModels()}
          disabled={busy}
          data-tip="从端点读取这个连接实际可用的模型"
        >
          {suggestedSource === 'live' ? '重新拉取' : '拉取端点模型'}
        </button>
        <span className="hint">
          {isNew
            ? '勾选要用的模型（创建后生效）；不勾选时显示全部模型'
            : '勾选即实时生效；全部取消后显示所有模型'}
        </span>
      </div>
      {showModels && (
        <div className="conn-model-pool">
          <div className="conn-model-pool-label">
            {suggestedSource === 'live' ? '端点模型' : '内置模型'}　已选 {models.length} 个
            {suggested.length === 0 && '，点「拉取端点模型」读取'}
          </div>
          {suggested.length > 0 && (
            <ModelSearch multiple disabled={busy} label="搜索连接中的模型" options={modelOptions} selected={models}
              onChoose={toggleModel} onClose={() => { setShowModels(false); toggle.current?.focus() }} />
          )}
          <div className="conn-model-manual">
            <button type="button" className="btn btn-ghost btn-small" aria-expanded={manualOpen}
              onClick={() => setManualOpen(!manualOpen)}>
              {manualOpen ? '收起手动填写' : '手动填写模型 ID'}
            </button>
            {manualOpen && <div style={{ marginTop: 'var(--space-2)' }}>
              <ChipInput disabled={busy}
                value={models.filter((model) => !suggested.includes(model))}
                onChange={(manual) =>
                  applyModels([...suggested.filter((model) => models.includes(model)), ...manual])
                }
                placeholder="输入模型名，回车添加"
              />
            </div>}
          </div>
        </div>
      )}

      <div className="conn-actions">
        <button className="btn btn-primary btn-small" onClick={() => void save()} disabled={busy}>
          {isNew ? '创建' : '保存'}
        </button>
        {!isNew && connection && (
          <button
            className="btn btn-small"
            onClick={() => void runTest(connection.id)}
            disabled={busy || state === 'testing'}
          >
            {state === 'testing' ? '测试中…' : '测试连接'}
          </button>
        )}
        {onCancel && (
          <button className="btn btn-small" disabled={busy} onClick={onCancel}>
            取消
          </button>
        )}
        {onDeleted && !confirmDelete && (
          <button className="btn btn-small btn-danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
            删除
          </button>
        )}
        {onDeleted && confirmDelete && (
          <span className="inline-confirm">
            <span>删除连接「{connection?.name}」？</span>
            <button
              className="btn btn-small btn-danger"
              disabled={busy}
              onClick={() => {
                setConfirmDelete(false)
                onDeleted()
              }}
            >
              确认删除
            </button>
            <button className="btn btn-small" onClick={() => setConfirmDelete(false)}>
              取消
            </button>
          </span>
        )}
        <TestChip state={state} />
      </div>

      {error && <div className="error" role="alert">{error}</div>}
    </div>
  )
}

export function TestChip({ state }: { state: TestState }) {
  if (!state) return null
  if (state === 'testing') return <span className="test-chip testing">测试中…</span>
  return (
    <span className={state.ok ? 'test-chip ok' : 'test-chip fail'} data-tip={state.message}>
      {state.ok ? `✓ ${state.latencyMs}ms` : state.message}
    </span>
  )
}

export function ModelPicker({
  title,
  value,
  options,
  onChange,
  onTest,
  state,
  warning,
}: {
  title: string
  value: string
  options: Array<{ value: string; label: string; group: string }>
  onChange: (value: string) => void
  onTest: () => void
  state: TestState
  warning?: string
}) {
  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ value: string; label: string }>>()
    for (const option of options) {
      const list = map.get(option.group) ?? []
      list.push({ value: option.value, label: option.label })
      map.set(option.group, list)
    }
    return [...map.entries()]
  }, [options])

  const isCustom = value.length > 0 && !options.some((option) => option.value === value)
  // 自定义模式独立于 value：选「自定义 id…」时 value 还是空的，不能靠 isCustom 判断输入框是否显示
  const [manualMode, setCustomMode] = useState(false)
  const customMode = manualMode || isCustom
  const selectOptions = [
    ...grouped.flatMap(([group, items]) =>
      items.map((item) => ({ value: item.value, label: item.label, group })),
    ),
    { value: '__custom__', label: customMode ? `自定义（${value || '未填写'}）` : '自定义 id…' },
  ]

  return (
    <div className="model-row">
      <div className="model-label">{title}</div>
      <div className="model-controls">
        <ModelDropdown
          label={title}
          value={customMode ? '__custom__' : value}
          options={selectOptions}
          onChange={(next) => {
            if (next === '__custom__') {
              setCustomMode(true)
            } else {
              setCustomMode(false)
              onChange(next)
            }
          }}
        />

        {customMode && (
          <TextField
            value={value}
            onChange={onChange}
            placeholder="连接名:模型"
          />
        )}

        <button className="btn btn-small" onClick={onTest} disabled={!value || state === 'testing'}>
          {state === 'testing' ? '测试中…' : '测试'}
        </button>
        <TestChip state={state} />
      </div>
      {warning && (
        <div className="hint hint-warn" style={{ marginTop: 'var(--space-1h)' }}>
          {warning}
        </div>
      )}
    </div>
  )
}

