import { useEffect, useState } from 'react'

import type { WeeklyOverview } from '../../shared/models.js'
import { MarkdownAnswer } from './Markdown.js'

function dayLabel(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
  })
}

export function WeeklyView({
  refreshKey,
  onBack,
  onOpenItem,
  onResearch,
  onWriteArticle,
}: {
  refreshKey: number
  onBack: () => void
  onOpenItem: (id: string) => void
  onResearch: (question: string) => void
  onWriteArticle: (ids: string[]) => void
}) {
  const [weekly, setWeekly] = useState<WeeklyOverview | null>(null)
  const [error, setError] = useState('')
  const [brief, setBrief] = useState<{ title: string; markdown: string } | null>(null)
  const [briefBusy, setBriefBusy] = useState(false)
  const [briefMsg, setBriefMsg] = useState('')

  async function generateBrief() {
    setBriefBusy(true)
    setBriefMsg('')
    try {
      const result = await window.kg.generateWeeklyBrief()
      if (result.ok && result.markdown && result.title) {
        setBrief({ title: result.title, markdown: result.markdown })
      } else {
        setBriefMsg(result.message ?? '这次没有生成成功')
      }
    } catch (err) {
      setBriefMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBriefBusy(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void window.kg
      .todayOverview()
      .then((overview) => {
        if (!cancelled) setWeekly(overview.weekly)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  return (
    <div className="main-inner weekly-view">
      <div className="page-head">
        <div>
          <h1 className="page-title">本周</h1>
          <div className="page-sub">
            {weekly ? `${dayLabel(weekly.from)} – ${dayLabel(weekly.to)}` : '最近 7 天'}
            。先看结论，再决定要不要深挖。
          </div>
        </div>
        <button className="btn btn-small btn-ghost" onClick={onBack}>
          返回今天
        </button>
      </div>

      {error ? (
        <div className="panel item-loading">
          <div className="error">{error}</div>
          <button
            className="btn btn-small"
            onClick={() => {
              setError('')
              setWeekly(null)
              void window.kg
                .todayOverview()
                .then((overview) => setWeekly(overview.weekly))
                .catch((err) => setError(err instanceof Error ? err.message : String(err)))
            }}
          >
            重试
          </button>
        </div>
      ) : !weekly ? (
        <div className="panel item-loading">正在整理这一周…</div>
      ) : (
        <>
          <div className="panel weekly-hero">
            <div className="weekly-numbers">
              <div className="weekly-number">
                <b>{weekly.saved}</b>
                <span>存了</span>
              </div>
              <div className="weekly-number">
                <b>{weekly.read}</b>
                <span>读完</span>
              </div>
              <div className="weekly-number">
                <b>{weekly.reactions}</b>
                <span>次判断 / 提问</span>
              </div>
            </div>
            <div className="weekly-hero-copy">
              {weekly.saved === 0
                ? '这一周没有新存的东西。空着也是状态之一，接着过就行。'
                : weekly.read === 0
                  ? '存了一些，还没展开读。什么时候想读都行，这里不会催。'
                  : '这是你这周真正带走的东西，不是未读清单。'}
            </div>
          </div>

          <section className="weekly-section">
            <div className="section-label">最值得记住的结论</div>
            {weekly.takeaways.length === 0 ? (
              <div className="panel weekly-empty">
                这周还没有形成可回顾的结论。读完两篇再来看看。
              </div>
            ) : (
              <div className="weekly-takeaways">
                {weekly.takeaways.map((item, index) => (
                  <button
                    className="weekly-takeaway"
                    key={`${item.sourceId}-${index}`}
                    onClick={() => onOpenItem(item.sourceId)}
                  >
                    <span className="weekly-takeaway-index">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="weekly-takeaway-main">
                      <span className="weekly-takeaway-text">{item.text}</span>
                      <span className="weekly-takeaway-source">{item.title}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <div className="weekly-grid">
            <section className="panel weekly-card">
              <div className="section-label">正在形成的一条线</div>
              {weekly.concept ? (
                <>
                  <div className="weekly-concept">{weekly.concept.name}</div>
                  <div className="weekly-card-sub">
                    {weekly.concept.sourceCount} 篇资料都碰过它。可以顺着这条线继续读。
                  </div>
                  <button
                    className="btn btn-small"
                    onClick={() => onResearch(`围绕「${weekly.concept!.name}」，我这周存的内容里有哪些值得继续追问的？`)}
                  >
                    顺着问下去
                  </button>
                </>
              ) : (
                <div className="weekly-card-sub">
                  还没有形成稳定的线。再存两三篇，主题会自己浮出来。
                </div>
              )}
            </section>

            <section className="panel weekly-card">
              <div className="section-label">还没有答案的问题</div>
              {weekly.openQuestion ? (
                <>
                  <div className="weekly-question">{weekly.openQuestion}</div>
                  <button
                    className="btn btn-small"
                    onClick={() => onResearch(weekly.openQuestion!)}
                  >
                    去研究
                  </button>
                </>
              ) : (
                <div className="weekly-card-sub">
                  这周没有悬而未决的问题。有问题时，先记下来，周末一起看。
                </div>
              )}
            </section>
          </div>

          <div className="weekly-actions">
            <button
              className="btn btn-small"
              disabled={briefBusy || weekly.sourceIds.length === 0}
              onClick={() => void generateBrief()}
            >
              {briefBusy ? '正在生成…' : '现在生成周报'}
            </button>
            <button
              className="btn btn-primary"
              disabled={weekly.sourceIds.length === 0}
              onClick={() => onWriteArticle(weekly.sourceIds)}
            >
              把这一周写成一篇文章
            </button>
            <span className="hint">
              需要产出时再用；平时看完这一页就够了。
            </span>
          </div>

          {briefMsg && <div className="error">{briefMsg}</div>}

          {brief && (
            <section className="panel weekly-brief">
              <div className="section-label">{brief.title}</div>
              <MarkdownAnswer text={brief.markdown} claims={[]} onCite={() => {}} />
            </section>
          )}
        </>
      )}
    </div>
  )
}
