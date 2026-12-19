import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { InboxItem, ItemDetail } from '../../shared/models.js'
import { KIND_LABELS, relativeTime, readError } from '../lib.js'
import { Skeleton } from '../workspace.js'

export function Preview({ item, close, open }: {
  item: InboxItem
  close: () => void
  open: (id: string, passage?: string) => void
}) {
  const showUri = !/^(paste|starter):/.test(item.uri)
  const panel = useRef<HTMLDivElement>(null)
  const [detail, setDetail] = useState<ItemDetail>()
  const [error, setError] = useState('')
  useEffect(() => {
    const previous = document.activeElement
    const app = document.querySelector<HTMLElement>('.app')!
    app.inert = true
    panel.current?.querySelector('button')?.focus()
    let live = true
    void window.kg.itemDetail(item.id, true).then(value => {
      if (live) setDetail(value)
    }).catch(err => { if (live) setError(readError(err)) })
    return () => {
      live = false
      app.inert = false
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [item.id])
  return createPortal(
    <div className="peek-shade" onClick={close} onKeyDown={event => {
      if (!event.nativeEvent.isComposing && event.key === 'Escape') close()
    }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label="资料预览" className="peek"
        onClick={event => event.stopPropagation()}>
        <div className="peek-head">
          <button className="btn btn-small" onClick={close}>关闭预览</button>
          <button className="btn btn-small btn-primary" onClick={() => open(item.id, item.matchPassageId)}>打开全文</button>
        </div>
        <div className="hint">{KIND_LABELS[item.kind]} · {relativeTime(item.fetchedAt)}</div>
        <h2>{item.titleZh || item.title || item.uri}</h2>
        {(item.author || showUri) && (
          <div className="hint">{item.author} {showUri && item.uri}</div>
        )}
        <p>{item.digest?.tldr || item.summaryZh || item.summary}</p>
        {error ? <div className="error">{error}</div> : !detail ? <Skeleton /> : <>
          <div className="section-label">原文节选</div>
          {detail.bodyOverride || detail.transcriptClean
            ? <p>{(detail.bodyOverride || detail.transcriptClean)?.slice(0, 2200)}</p>
            : detail.passages.length ? detail.passages.slice(0, 6).map(p =>
              <button key={p.id} className="peek-text" onClick={() => open(item.id, p.id)}>{p.text}</button>
            ) : <p>暂时没有可预览的正文。</p>}
          {!!detail.related.length && <div className="section-label">关联资料</div>}
          {detail.related.map(r => <button className="peek-text" key={r.id} onClick={() => open(r.id)}>
            {r.title}<div className="hint">{r.reason}</div>
          </button>)}
        </>}
      </div>
    </div>, document.body)
}
