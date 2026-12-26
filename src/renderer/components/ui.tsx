import { useModalFocus } from './useModalFocus.js'

import type { ClaimEvidence } from '../../shared/models.js'
import type { ProgressEvent } from '../../shared/protocol.js'
import { middleEllipsis, sourceLabel } from '../lib.js'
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
  onOpenSource,
}: {
  claim: ClaimEvidence | null
  onClose: () => void
  onOpenSource?: (sourceId: string, passageId?: string) => void
}) {
  const backdropRef = useModalFocus(Boolean(claim), '.drawer-head button')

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
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
      ref={backdropRef}
      onClick={(event) => {
        // 阻止冒泡：抽屉常嵌在别的浮层里，点遮罩只该关抽屉，不该连底层搜索框一起关
        event.stopPropagation()
        onClose()
      }}
    >
      <div className="drawer" onClick={(event) => event.stopPropagation()}>
        <div className="drawer-head">
          <h3>来源追溯</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            {onOpenSource && claim.sourceId && (
              <button
                type="button"
                className="btn btn-small btn-primary"
                onClick={() => {
                  onOpenSource(claim.sourceId, claim.passageId)
                  onClose()
                }}
              >
                在原文中打开该段 →
              </button>
            )}
            <button type="button" className="btn btn-small btn-ghost" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
        <dl className="kv-grid drawer-meta">
          <div className="kv-row">
            <dt>来源</dt>
            <dd data-tip={claim.sourceTitle ?? '未命名来源'}>{claim.sourceTitle ?? '未命名来源'}</dd>
          </div>
          <div className="kv-row">
            <dt>位置</dt>
            <dd className="mono" data-tip={/^https?:/i.test(claim.sourceUri) ? claim.sourceUri.split(/[?#]/)[0] : sourceLabel(claim.sourceUri)}>
              {middleEllipsis(sourceLabel(claim.sourceUri), 44)}
              {claim.page ? ` · 第 ${claim.page} 页` : ''}
              {claim.startMs !== null ? ` · ${formatTime(claim.startMs)}` : ''}
            </dd>
          </div>
          <div className="kv-row">
            <dt>可靠度</dt>
            <dd className="tabular">
              出处可靠度 {Math.round(claim.confidence * 100)}% · {claim.corroborationCount} 篇佐证
            </dd>
          </div>
        </dl>
        <div className="passage">
          {claim.passageText.slice(0, start)}
          <mark>{claim.passageText.slice(start, end)}</mark>
          {claim.passageText.slice(end)}
        </div>
        {claim.evidence.length > 1 && (
          <div className="drawer-section">
            <div className="section-label">合并前的原文依据（{claim.evidence.length} 条）</div>
            {claim.evidence.slice(1).map((item, index) => (
              <div key={index} className="evidence-item evidence-item-static">
                <div className="evidence-quote"><InlineText text={item.text ?? item.quote ?? ''} /></div>
              </div>
            ))}
          </div>
        )}

        <div className="drawer-section">
          <div className="section-label">抽取出的断言</div>
          <div className="evidence-item evidence-item-static">
            <div className="drawer-claim-text">{claim.text}</div>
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
