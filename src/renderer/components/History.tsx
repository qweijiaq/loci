import { useState } from 'react'
import type { Work, Version } from '../../shared/desk.js'
import { relativeTime, readError } from '../lib.js'

function describe(version: Version) {
  const row = JSON.parse(version.payload)
  return (
    row.body ||
    row.draft?.markdown ||
    row.outline?.title ||
    row.text ||
    [row.title, row.goal, row.conclusion, row.disputes, row.questions].filter(Boolean).join(' · ') ||
    '空白版本'
  )
}

export function History({
  kind,
  target,
  onUse,
}: {
  kind: Work['versions'][0]['kind']
  target: string
  onUse: (raw: string) => void
}) {
  const [rows, setRows] = useState<Version[]>()
  const [error, setError] = useState('')
  if (!target) return null
  return (
    <div className="version-list">
      <button
        className="today-link"
        aria-expanded={!!rows}
        onClick={() => {
          if (rows) {
            setRows(undefined)
            return
          }
          setError('')
          void window.kg
            .work('versions', { kind, key: target })
            .then(setRows)
            .catch((e) => setError(readError(e)))
        }}
      >
        {rows ? '收起历史' : kind === 'project' ? '进展记录' : '历史版本'}
      </button>
      {error && <p role="alert">{error}</p>}
      {rows?.length === 0 && <p className="hint">还没有历史版本</p>}
      {rows?.map((r) => (
        <div className="desk-row" key={r.id}>
          <span>
            <small title={new Date(r.saved).toLocaleString()}>{relativeTime(r.saved)}</small>
            <span className="version-copy">{describe(r)}</span>
          </span>
          <button
            className="btn btn-small"
            onClick={() => {
              onUse(r.payload)
              setRows(undefined)
            }}
          >
            载入此版
          </button>
        </div>
      ))}
    </div>
  )
}
