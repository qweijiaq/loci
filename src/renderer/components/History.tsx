import { useState } from 'react'
import type { Work, Version } from '../../shared/desk.js'
import { relativeTime, readError } from '../lib.js'

function describe(version: Version) {
  let row
  try { row = JSON.parse(version.payload) } catch { return '版本内容无法读取' }
  if (!row || typeof row !== 'object') return '版本内容无法读取'
  return (
    row.body ||
    row.draft?.markdown ||
    row.outline?.title ||
    row.text ||
    [row.title, row.goal, row.conclusion, row.disputes, row.questions].filter(Boolean).join(' · ') ||
    '空白版本'
  )
}

interface HistoryProps {
  kind: Work['versions'][0]['kind']
  target: string
  onUse: (raw: string) => void
}

export function History(props: HistoryProps) {
  return props.target ? <VersionList key={props.kind + ':' + props.target} {...props} /> : null
}

function VersionList({ kind, target, onUse }: HistoryProps) {
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<Version[]>()
  const [error, setError] = useState('')
  return (
    <div className="version-list">
      <button
        className="today-link"
        aria-expanded={!!rows}
        disabled={busy}
        onClick={() => {
          if (rows) {
            setRows(undefined)
            return
          }
          setBusy(true)
          setError('')
          void window.kg
            .work('versions', { kind, key: target })
            .then(setRows)
            .catch((e) => setError(readError(e)))
            .finally(() => setBusy(false))
        }}
      >
        {busy ? '读取中…' : rows ? '收起历史' : kind === 'project' ? '进展记录' : '历史版本'}
      </button>
      {error && <p role="alert">{error}</p>}
      {rows?.length === 0 && <p className="hint">还没有历史版本</p>}
      {rows?.map((r) => (
        <div className="desk-row" key={r.id}>
          <span>
            <small data-tip={new Date(r.saved).toLocaleString()}>{relativeTime(r.saved)}</small>
            <span className="version-copy">{describe(r)}</span>
          </span>
          <button
            className="btn btn-small"
            onClick={() => {
              try {
                onUse(r.payload)
                setRows(undefined)
              } catch { setError('此版本无法载入，请选择其他版本') }
            }}
          >
            载入此版
          </button>
        </div>
      ))}
    </div>
  )
}
