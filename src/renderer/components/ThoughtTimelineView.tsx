import { useEffect, useState } from 'react'

import type { JudgmentTimelineItem } from '../../shared/models.js'
import { readError, relativeTime } from '../lib.js'

export function ThoughtTimelineView({
  refreshKey,
  onOpenItem,
  modeSwitch,
}: {
  refreshKey: number
  onOpenItem: (id: string) => void
  modeSwitch: React.ReactNode
}) {
  const [items, setItems] = useState<JudgmentTimelineItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copiedId, setCopiedId] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void window.kg
      .judgmentTimeline()
      .then((list) => {
        if (!cancelled) setItems(list)
      })
      .catch((err) => {
        if (!cancelled) setError(readError(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  async function share(item: JudgmentTimelineItem) {
    const text = `我暂时认为：${item.judgment.text}\n\n—— 关于《${item.sourceTitle}》`
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(item.sourceId)
      setTimeout(() => setCopiedId((current) => (current === item.sourceId ? '' : current)), 1600)
    } catch {
      setError('复制失败')
    }
  }

  return (
    <div className="main-inner thoughts-view">
      <div className="page-head">
        <div>
          <h1 className="page-title">我的想法</h1>
          <div className="page-sub">你写下过的判断，按时间排。想法会变，变了也留下痕迹。</div>
        </div>
        {modeSwitch}
      </div>

      {error && <div className="error">{error}</div>}

      {loading && items.length === 0 && (
        <div className="panel item-loading">正在整理你的想法…</div>
      )}

      {!loading && items.length === 0 && (
        <div className="panel thoughts-empty">
          还没有写过判断。读点什么，在文章底部写下"我暂时认为……"，这里就会慢慢长出来。
        </div>
      )}

      {items.length > 0 && (
        <div className="thoughts-list">
          {items.map((item) => (
            <div className="panel thought-card" key={item.sourceId}>
              <div className="thought-text">我暂时认为：{item.judgment.text}</div>
              {item.previousText && (
                <div className="thought-prev">你之前认为：{item.previousText}</div>
              )}
              <div className="thought-foot">
                <button className="thought-source" onClick={() => onOpenItem(item.sourceId)}>
                  《{item.sourceTitle}》
                </button>
                <span className="thought-date">{relativeTime(item.judgment.writtenAt)}</span>
                <button className="btn btn-small btn-ghost" onClick={() => void share(item)}>
                  {copiedId === item.sourceId ? '已复制' : '复制成卡片'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
