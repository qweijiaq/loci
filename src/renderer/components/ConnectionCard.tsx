import { useEffect, useMemo, useState } from 'react'

import type { ProviderStatus } from '../../shared/models.js'
import type {
  ConnectionPublic,
  ModelList,
  TestResult,
} from '../../shared/protocol.js'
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

export const DEFAULT_BASE: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
  moonshotai: 'https://api.moonshot.ai/v1',
  xai: 'https://api.x.ai/v1',
  alibaba: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  'opencode-go': 'https://opencode.ai/inference/go/openai/v1',
}

export function providerLabel(providers: ProviderStatus[], id: string): string {
  return providers.find((provider) => provider.id === id)?.label ?? id
}

export function modelWarning(ref: string, connections: ConnectionPublic[]): string | undefined {
  if (!ref) return undefined
  const name = ref.slice(0, ref.indexOf(':'))
  const connection = connections.find((item) => item.name === name)
  if (!connection) return `模型前缀「${name}」没有对应的连接`
  if (!connection.enabled) return `连接「${name}」已停用`
  if (!connection.usable) return `连接「${name}」还没有配置 Key`
  return undefined
}

export function ConnectionCard({
  connection,
  draft,
  providers,
  onSaved,
  onDeleted,
  onCancel,
}: {
  connection?: ConnectionPublic
  draft?: Draft
  providers: ProviderStatus[]
  onSaved: () => void
  onDeleted?: () => void
  onCancel?: () => void
}) {
  const [name, setName] = useState(draft?.name ?? connection?.name ?? '')
  const [provider, setProvider] = useState(draft?.provider ?? connection?.provider ?? 'opencode-go')
  const [baseUrl, setBaseUrl] = useState(draft?.baseUrl ?? connection?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState(draft?.apiKey ?? '')
  const [models, setModels] = useState<string[]>(draft?.models ?? connection?.models ?? [])
  const [showModels, setShowModels] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [enabled, setEnabled] = useState(draft?.enabled ?? connection?.enabled ?? true)
  const [state, setState] = useState<TestState>(undefined)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const isNew = !connection

  function changeProvider(next: string) {
    const currentDefault = DEFAULT_BASE[provider] ?? ''
    const nextDefault = DEFAULT_BASE[next] ?? ''
    setProvider(next)
    // 用户没手动改过端点时，跟着协议一起换成新协议的默认地址
    if (!baseUrl.trim() || baseUrl.trim() === currentDefault) {
      setBaseUrl(nextDefault)
    }
  }

  async function save() {
    setBusy(true)
    setError('')
    try {
      await window.kg.saveConnection({
        id: connection?.id,
        name,
        provider,
        baseUrl,
        apiKey: apiKey.trim() || undefined,
        models,
        enabled,
      })
      onSaved()
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err).slice(0, 200))
    } finally {
      setBusy(false)
    }
  }

  async function test() {
    if (!connection) {
      setError('先保存连接再测试')
      return
    }
    setState('testing')
    setError('')
    const firstModel = models[0]
    try {
      const result = await window.kg.testConnection(
        connection.id,
        apiKey.trim() || undefined,
        firstModel ? `${connection.name}:${firstModel}` : undefined,
      )
      setState(result)
    } catch (err) {
      setState(undefined)
      setError(String(err instanceof Error ? err.message : err).slice(0, 200))
    }
  }

  return (
    <div className="connection-card">
      <div className="connection-head">
        <TextField
          className="conn-name"
          value={name}
          onChange={setName}
          placeholder="连接名（模型前缀）"
        />
        <span className={connection?.hasKey ? 'key-dot on' : 'key-dot'} />
        <button
          className={enabled ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={enabled}
          onClick={() => setEnabled((value) => !value)}
          aria-label="enable connection"
        />
      </div>

      <div className="conn-grid">
        <label>
          <span>协议</span>
          <Select
            value={provider}
            options={providers.map((item) => ({ value: item.id, label: item.label }))}
            onChange={changeProvider}
          />
        </label>

        <label>
          <span>Base URL</span>
          <TextField
            value={baseUrl}
            onChange={setBaseUrl}
            placeholder={DEFAULT_BASE[provider] ?? 'https://…/v1'}
          />
        </label>

        <label>
          <span>API Key</span>
          <TextField
            type="password"
            value={apiKey}
            onChange={setApiKey}
            placeholder={connection?.hasKey ? '已保存（留空不修改）' : '粘贴 Key'}
          />
        </label>
      </div>

      <div className="conn-models-head">
        <button
          type="button"
          className="btn btn-small"
          onClick={() => setShowModels((value) => !value)}
        >
          {showModels ? '收起补充模型' : `补充模型${models.length > 0 ? `（${models.length}）` : ''}`}
        </button>
        <span className="hint">可选；不填就只用内置目录</span>
      </div>
      {showModels && (
        <div style={{ marginTop: 8 }}>
          <ChipInput
            value={models}
            onChange={setModels}
            placeholder="输入模型名，回车添加"
          />
        </div>
      )}

      <div className="conn-actions">
        <button className="btn btn-primary btn-small" onClick={() => void save()} disabled={busy}>
          {isNew ? '创建' : '保存'}
        </button>
        {!isNew && (
          <button className="btn btn-small" onClick={() => void test()} disabled={state === 'testing'}>
            {state === 'testing' ? '测试中…' : '测试连接'}
          </button>
        )}
        {onCancel && (
          <button className="btn btn-small" onClick={onCancel}>
            取消
          </button>
        )}
        {onDeleted && !confirmDelete && (
          <button className="btn btn-small btn-danger" onClick={() => setConfirmDelete(true)}>
            删除
          </button>
        )}
        {onDeleted && confirmDelete && (
          <span className="inline-confirm">
            <span>删除连接「{connection?.name}」？</span>
            <button
              className="btn btn-small btn-danger"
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

      {error && <div className="error">{error}</div>}
    </div>
  )
}

export function TestChip({ state }: { state: TestState }) {
  if (!state) return null
  if (state === 'testing') return <span className="test-chip testing">测试中…</span>
  return (
    <span className={state.ok ? 'test-chip ok' : 'test-chip fail'} title={state.message}>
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
  const selectOptions = [
    ...grouped.flatMap(([group, items]) =>
      items.map((item) => ({ value: item.value, label: item.label, group })),
    ),
    { value: '__custom__', label: isCustom ? `自定义（${value || '未填写'}）` : '自定义 id…' },
  ]

  return (
    <div className="model-row">
      <div className="model-label">{title}</div>
      <div className="model-controls">
        <Select
          value={isCustom ? '__custom__' : value}
          options={selectOptions}
          placeholder="选择一个模型…"
          onChange={(next) => {
            if (next === '__custom__') {
              if (!isCustom) onChange('')
            } else {
              onChange(next)
            }
          }}
        />

        {isCustom && (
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
        <div className="hint" style={{ color: 'var(--warn)', marginTop: 6 }}>
          {warning}
        </div>
      )}
    </div>
  )
}

