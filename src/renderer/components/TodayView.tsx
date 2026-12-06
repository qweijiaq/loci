import { useCallback, useEffect, useState } from 'react'

import type {
  AskScope,
  DailyReading,
  NoteSummary,
  ThreadSummary,
  TodayOverview,
} from '../../shared/models.js'
import { TextArea } from './controls.js'
import { relativeTime } from '../lib.js'

type TodayMode = 'read' | 'research'


export function TodayView({
  refreshKey,
  onAsk,
  onResearch,
  onOpenItem,
  onStartReading,
  onOpenThread,
  onOpenThreads,
  onOpenNote,
  onOpenLibrary,
  onOpenWeekly,
  onChanged,
}: {
  refreshKey: number
  onAsk: (question: string, scope?: AskScope) => void
  onResearch: (question: string) => void
  onOpenItem: (id: string, passageId?: string) => void
  onStartReading: (id: string) => void
  onOpenThread: (id: string) => void
  onOpenThreads: () => void
  onOpenNote: (id: string) => void
  onOpenLibrary: (mode: 'list' | 'topics') => void
  onOpenWeekly: () => void
  onChanged: () => void
}) {
  const [mode, setMode] = useState<TodayMode>(() =>
    localStorage.getItem('kg.todayMode') === 'research' ? 'research' : 'read',
  )
  const [overview, setOverview] = useState<TodayOverview | null>(null)
  const [threads, setThreads] = useState<ThreadSummary[]>([])
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [question, setQuestion] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rotation, setRotation] = useState(0)
  const [secondaryOpen, setSecondaryOpen] = useState(false)

  const load = useCallback(async () => {
    try {
      const [today, threadList, noteList] = await Promise.all([
        window.kg.todayOverview({ offset: rotation }),
        window.kg.threads(),
        window.kg.notes(),
      ])
      setOverview(today)
      setThreads(threadList)
      setNotes(noteList)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [rotation])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  useEffect(() => {
    localStorage.setItem('kg.todayMode', mode)
  }, [mode])

  async function notInterested(reading: DailyReading) {
    setBusyId(reading.sourceId)
    setError('')
    setNotice('')
    try {
      await window.kg.saveFeedback('source', reading.sourceId, -1)
      setNotice('已减少这类推荐')
      onChanged()
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  function rotate() {
    setRotation((value) => value + 1)
  }

  const readings = overview?.readings ?? []
  const lead = readings[0]
  const secondary = readings.slice(1)
  const continueReading = overview?.continueReading ?? []
  const weekly = overview?.weekly ?? null
  const empty = overview !== null && readings.length === 0
  const libraryEmpty = overview !== null && (overview.totalSources ?? 0) === 0
  const encounter = overview?.encounter ?? null

  return (
    <div className="main-inner today-view">
      <div className="page-head today-head">
        <div>
          <h1 className="page-title">今天</h1>
          <div className="page-sub">
            {new Date().toLocaleDateString('zh-CN', {
              month: 'long',
              day: 'numeric',
              weekday: 'long',
            })}
            。读一篇深的，或者研究一个问题。
          </div>
        </div>
        <div className="head-actions">
          <button className="btn btn-small btn-ghost" onClick={onOpenWeekly}>
            本周
          </button>
          <button className="btn btn-small btn-ghost" onClick={() => onOpenLibrary('list')}>
            全部资料
          </button>
        </div>
      </div>

      <div className="today-mode-switch library-switch">
        <button className={mode === 'read' ? 'active' : ''} onClick={() => setMode('read')}>
          阅读
        </button>
        <button
          className={mode === 'research' ? 'active' : ''}
          onClick={() => setMode('research')}
        >
          研究
        </button>
      </div>

      {notice && <div className="inbox-notice">{notice}</div>}
      {error && <div className="error">{error}</div>}
      {!overview && !error && (
        <div className="panel item-loading">正在准备今天的内容…</div>
      )}

      {mode === 'read' ? (
        <>
          <QuickCapture
            onSaved={(message) => {
              setNotice(message)
            }}
          />
          {libraryEmpty ? (
            <div className="panel today-day0">
              <div className="today-day0-kicker">这是你会慢慢长出来的样子</div>
              <div className="today-day0-lead">
                先存点东西——一个链接、一段摘抄、一句突然想到的话都行。存完不用管，
                它们会自己长成脉络、连上旧想法。
              </div>
              <div className="today-day0-sample">
                <div className="today-day0-sample-label">举个例子，一条脉络长这样</div>
                <div className="today-day0-sample-thread">
                  团队一扩张新人就卡住——问题不在文档不够，而在交接的是步骤而不是判断标准。
                </div>
                <div className="today-day0-sample-points">
                  <span>要点 · 先交接"什么算做对了"</span>
                  <span>要点 · 让新人复述判断，而非流程</span>
                </div>
                <div className="today-day0-sample-note">我暂时认为：标准比步骤更值得写下来。</div>
              </div>
            </div>
          ) : encounter ? (
            <button
              className="panel today-encounter"
              onClick={() => onOpenItem(encounter.sourceId)}
            >
              <div className="today-encounter-kicker">
                你 {encounter.ageDays} 天前存过这个
              </div>
              <div className="today-encounter-title">{encounter.title}</div>
              <div className="today-encounter-tldr">{encounter.tldr}</div>
            </button>
          ) : null}
          {empty ? (
            <div className="panel today-empty-hero">
              <div className="today-empty-kicker">今天没有新的推荐</div>
              <div className="today-empty-title">
                {continueReading[0]
                  ? '先读一篇你存过但还没读的。'
                  : '去存一篇你真正想读的，明天再来。'}
              </div>
              <div className="today-empty-sub">
                发现不是每天都有好内容。你存下来的，才是稳定的那一份。
              </div>
              <div className="today-empty-actions">
                {continueReading[0] && (
                  <button
                    className="btn btn-primary"
                    onClick={() => onStartReading(continueReading[0]!.sourceId)}
                  >
                    开始读这篇
                  </button>
                )}
                <button className="btn" onClick={() => onOpenLibrary('list')}>
                  去存一篇
                </button>
                <button className="btn btn-small btn-ghost" onClick={rotate}>
                  换一批
                </button>
              </div>
            </div>
          ) : lead ? (
            <>
              <div className="today-section-head">
                <span className="section-label">今天值得读</span>
                <span className="hint">只挑能读完的长文，不追新闻和论文</span>
              </div>

              <article className="panel today-lead today-read-card">
                <div className="today-read-meta">
                  <span className="today-read-index">01</span>
                  <span>{lead.origin}</span>
                  <span>·</span>
                  <span>{lead.readingMinutes} 分钟</span>
                  {lead.isNew && <span className="today-pill">新发现</span>}
                </div>
                <h2
                  className="today-read-title clickable"
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenItem(lead.sourceId)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') onOpenItem(lead.sourceId)
                  }}
                >
                  {lead.titleZh || lead.title}
                </h2>
                {lead.titleZh && lead.title !== lead.titleZh && (
                  <div className="today-read-original">{lead.title}</div>
                )}
                <p className="today-read-summary">
                  {lead.tldr || lead.summaryZh || lead.summary || '还没有中文导读，打开原文看看。'}
                </p>
                <div className="today-why">{lead.reason}</div>
                <div className="today-read-actions">
                  <button
                    className="btn btn-primary"
                    onClick={() => onStartReading(lead.sourceId)}
                  >
                    开始阅读
                  </button>
                  <button className="btn btn-small btn-ghost" onClick={rotate}>
                    换一篇
                  </button>
                  <button
                    className="btn btn-small btn-ghost"
                    disabled={busyId === lead.sourceId}
                    onClick={() => void notInterested(lead)}
                  >
                    不太想读
                  </button>
                </div>
              </article>

              {secondary.length > 0 && !secondaryOpen && (
                <button className="today-link secondary-toggle" onClick={() => setSecondaryOpen(true)}>
                  还有 {secondary.length} 篇备选，想多看两眼再展开
                </button>
              )}
              {secondary.length > 0 && secondaryOpen && (
                <div className="today-secondary">
                  {secondary.map((reading, index) => (
                    <article className="panel today-secondary-card" key={reading.sourceId}>
                      <div className="today-read-meta">
                        <span className="today-read-index">
                          {String(index + 2).padStart(2, '0')}
                        </span>
                        <span>{reading.origin}</span>
                        <span>·</span>
                        <span>{reading.readingMinutes} 分钟</span>
                      </div>
                      <button
                        className="today-secondary-title"
                        onClick={() => onStartReading(reading.sourceId)}
                      >
                        {reading.titleZh || reading.title}
                      </button>
                      <p className="today-secondary-summary">
                        {reading.tldr || reading.summaryZh || reading.summary || '打开原文看看。'}
                      </p>
                      <button
                        className="today-link"
                        onClick={() => onOpenItem(reading.sourceId)}
                      >
                        看导读 →
                      </button>
                    </article>
                  ))}
                  <button
                    className="today-link secondary-toggle"
                    onClick={() => setSecondaryOpen(false)}
                  >
                    收起备选
                  </button>
                </div>
              )}
            </>
          ) : null}

          {continueReading.length > 0 && (
            <section className="today-saved">
              <div className="today-section-head">
                <span className="section-label">你存过的</span>
                <span className="hint">不用等推荐，接着读</span>
              </div>
              <div className="today-saved-list">
                {continueReading.map((reading) => (
                  <button
                    className="today-saved-row"
                    key={reading.sourceId}
                    onClick={() => onStartReading(reading.sourceId)}
                  >
                    <span className="today-saved-main">
                      <span className="today-saved-title">
                        {reading.titleZh || reading.title}
                      </span>
                      <span className="today-saved-meta">
                        {reading.origin} · {reading.readingMinutes} 分钟
                        {reading.lastReadAt
                          ? ` · 上次读到 ${relativeTime(reading.lastReadAt)}`
                          : ' · 还没读'}
                      </span>
                    </span>
                    <span className="today-saved-action">继续 →</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {weekly && (
            <button className="panel today-weekly" onClick={onOpenWeekly}>
              <div className="today-weekly-head">
                <span className="today-weekly-kicker">本周</span>
                <span className="today-weekly-arrow">看看这周 →</span>
              </div>
              {weekly.takeaways[0] ? (
                <div className="today-weekly-line">
                  「{weekly.takeaways[0].text}」
                </div>
              ) : (
                <div className="today-weekly-line muted">
                  这一周先放着，读到的东西会自己长成脉络。
                </div>
              )}
              {weekly.concept && (
                <div className="today-weekly-topic">
                  正在形成的一条线：{weekly.concept.name}
                </div>
              )}
            </button>
          )}

          <div className="today-footer-links">
            <button className="today-link" onClick={() => onOpenLibrary('topics')}>
              浏览主题
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="panel today-research">
            <div className="today-research-kicker">研究一个问题</div>
            <h2 className="today-research-title">你现在想搞清楚什么？</h2>
            <div className="hint" style={{ marginBottom: 12 }}>
              AI 会先检索你存过的资料；证据不够时再去公开来源补料，答案会带原文依据。
            </div>
            <TextArea
              value={question}
              onChange={setQuestion}
              minHeight={88}
              placeholder="例如：为什么分布式系统里「不能出错」的边界这么难定义？"
            />
            <div className="today-research-actions">
              <button
                className="btn btn-primary"
                disabled={!question.trim()}
                onClick={() => {
                  if (!question.trim()) return
                  onResearch(question.trim())
                  setQuestion('')
                }}
              >
                开始研究
              </button>
              <button
                className="btn btn-small btn-ghost"
                disabled={!question.trim()}
                onClick={() => {
                  if (!question.trim()) return
                  onAsk(question.trim())
                  setQuestion('')
                }}
              >
                只查已存资料
              </button>
            </div>
          </div>

          <div className="today-research-suggestions">
            <button className="today-suggestion" onClick={onOpenWeekly}>
              总结我最近一周存了什么
            </button>
            {['这些资料之间有哪些分歧？', '最近我存的内容里，最值得读的是什么？'].map(
              (item) => (
                <button
                  key={item}
                  className="today-suggestion"
                  onClick={() => onAsk(item)}
                >
                  {item}
                </button>
              ),
            )}
          </div>

          <div className="today-grid">
            <section className="panel today-card">
              <div className="today-card-head">
                <div className="section-label">最近研究</div>
                <button className="today-link" onClick={onOpenThreads}>
                  全部
                </button>
              </div>
              {threads.length === 0 ? (
                <div className="today-empty">研究过的问题会留在这里，可以继续追问。</div>
              ) : (
                <div className="today-list">
                  {threads.slice(0, 4).map((thread) => (
                    <button
                      className="today-row"
                      key={thread.id}
                      onClick={() => onOpenThread(thread.id)}
                    >
                      <span className="today-row-main">{thread.title}</span>
                      <span className="today-row-meta">{relativeTime(thread.updatedAt)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="panel today-card">
              <div className="today-card-head">
                <div className="section-label">最近产出</div>
                <button className="today-link" onClick={() => onOpenLibrary('list')}>
                  从资料开始写
                </button>
              </div>
              {notes.length === 0 ? (
                <div className="today-empty">研究之后保存的结论和文章会放在这里。</div>
              ) : (
                <div className="today-list">
                  {notes.slice(0, 4).map((note) => (
                    <button className="today-row" key={note.id} onClick={() => onOpenNote(note.id)}>
                      <span className="today-row-main">{note.title}</span>
                      <span className="today-row-meta">{relativeTime(note.updatedAt)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  )
}

/** 一句话速记：想到就存，不问标题、分类、去处。 */
function QuickCapture({ onSaved }: { onSaved: (message: string) => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function capture() {
    const value = text.trim()
    if (!value || busy) return
    setBusy(true)
    setError('')
    try {
      const url = /^https?:\/\/\S+$/i.test(value) ? value.match(/https?:\/\/\S+/i)?.[0] : undefined
      if (url) {
        await window.kg.ingest({ kind: 'url', url })
        setText('')
        onSaved('已收好，正在抓正文。')
      } else {
        if (value.length < 2) {
          setError('至少写两个字')
          setBusy(false)
          return
        }
        await window.kg.ingest({ kind: 'text', text: value })
        setText('')
        onSaved('已收好，理好了会安静地出现在资料里。')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="quick-capture">
      <input
        className="quick-capture-input"
        type="text"
        value={text}
        placeholder="想到什么了？写一句存进来——不用想放哪儿"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void capture()
        }}
        aria-label="一句话速记"
      />
      <button
        className="btn btn-small"
        disabled={busy || text.trim().length === 0}
        onClick={() => void capture()}
      >
        {busy ? '收着中…' : '存'}
      </button>
      {error && <span className="hint error-text">{error}</span>}
    </div>
  )
}
