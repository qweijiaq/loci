import { useEffect } from 'react'

import type { ClaimEvidence } from '../../shared/models.js'
import type { ProgressEvent } from '../../shared/protocol.js'
import { InlineText } from './Markdown.js'

export function Metric({
  value,
  label,
  accent,
}: {
  value: number | string
  label: string
  accent?: boolean
}) {
  return (
    <div className={accent ? 'metric accent' : 'metric'}>
      <b>{value}</b>
      <span>{label}</span>
    </div>
  )
}

export function Progress({ event }: { event: ProgressEvent }) {
  const done = event.stage === 'done'
  const failed = event.stage === 'error'
  const percent = done || failed
    ? 100
    : event.total && event.total > 0
      ? Math.round(((event.done ?? 0) / event.total) * 100)
      : null
  return (
    <div className="progress-wrap">
      <div className="progress-track">
        <div
          className={[
            'progress-fill',
            done ? 'done' : '',
            failed ? 'failed' : '',
            percent === null ? 'indeterminate' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={{ width: `${percent ?? 100}%` }}
        />
      </div>
      <div className="progress-meta">
        <span>{event.message}</span>
        <span>{done ? '100%' : failed ? '失败' : percent === null ? '处理中…' : `${percent}%`}</span>
      </div>
    </div>
  )
}

export function EvidenceDrawer({
  claim,
  onClose,
}: {
  claim: ClaimEvidence | null
  onClose: () => void
}) {
  if (!claim) return null
  const start = Math.max(0, claim.quoteStart)
  const end = Math.min(claim.passageText.length, claim.quoteEnd)
  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="来源追溯"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
      ref={(node) => node?.focus()}
      onClick={onClose}
    >
      <div className="drawer" onClick={(event) => event.stopPropagation()}>
        <h3>来源追溯</h3>
        <div className="meta">
          {claim.sourceTitle ?? '未命名来源'}
          <br />
          {claim.sourceUri}
          {claim.page ? ` · 第 ${claim.page} 页` : ''}
          {claim.startMs !== null ? ` · ${formatTime(claim.startMs)}` : ''}
          <br />
          置信度 {claim.confidence.toFixed(2)} · 独立佐证 {claim.corroborationCount}
        </div>
        <div className="passage">
          {claim.passageText.slice(0, start)}
          <mark>{claim.passageText.slice(start, end)}</mark>
          {claim.passageText.slice(end)}
        </div>
        {claim.evidence.length > 1 && (
          <div style={{ marginTop: 18 }}>
            <div className="section-label">合并前的原文依据（{claim.evidence.length} 条）</div>
            {claim.evidence.slice(1).map((item, index) => (
              <div
                key={index}
                className="evidence-item"
                style={{ cursor: 'default', marginBottom: 8 }}
              >
                <div className="evidence-quote"><InlineText text={item.text ?? item.quote ?? ''} /></div>
              </div>
            ))}
          </div>
        )}

        <div style={{ marginTop: 18 }}>
          <div className="section-label">抽取出的断言</div>
          <div className="evidence-item" style={{ cursor: 'default' }}>
            <div style={{ lineHeight: 1.7 }}>{claim.text}</div>
          </div>
        </div>
      </div>
    </div>
  )
}

function formatTime(ms: number): string {
  const total = Math.floor(ms / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}
