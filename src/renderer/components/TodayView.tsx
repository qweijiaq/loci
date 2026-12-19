import { Feedback } from './Feedback.js'
import { ReviewPrompt } from './DeskView.js'
import { useStarterPack } from './useStarterPack.js'
import { Skeleton } from '../workspace.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import type {
  AskScope,
  DailyReading, JudgmentTimelineItem, SourceLinkView, RelatedSource, Thesis,
  NoteSummary,
  ThreadSummary,
  TodayOverview,
} from '../../shared/models.js'
import { Icon } from './Icon.js'
import { Landscape } from './Landscape.js'
import { TextArea, TextField } from './controls.js'
import { fullDateTime, relativeTime } from '../lib.js'

type TodayMode = 'read' | 'research'


export function TodayView({
  refreshKey,
  onAsk,
  onResearch,
  onOpenItem,
  onStartReading,
  onOpenThread,
  onOpenThreads,
  onReview,
  onOpenNote,
  onOpenNotes,
  onOpenLibrary,
  onOpenWeekly,
  onChanged,
  hasConnection,
  onOpenSettings,
  onLoadStarterPack,
}: {
  refreshKey: number
  onAsk: (question: string, scope?: AskScope) => void
  onResearch: (question: string) => void
  onOpenItem: (id: string, passageId?: string) => void
  onStartReading: (id: string) => void
  onOpenThread: (id: string) => void
  onOpenThreads: () => void
  onReview: ()=>void
  onOpenNote: (id: string) => void
  onOpenNotes: () => void
  onOpenLibrary: (mode: 'list' | 'topics') => void
  onOpenWeekly: () => void
  onChanged: () => void
  hasConnection: boolean
  onOpenSettings: () => void
  onLoadStarterPack?: () => Promise<void>
}) {
  const starter = useStarterPack(onLoadStarterPack)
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
  const [thought, setThought] = useState<JudgmentTimelineItem>()
  const [thesis, setThesis] = useState<Thesis>()
  const [clock, setClock] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 60000)
    return () => clearInterval(timer)
  }, [])
  const day = clock.toDateString()
  useEffect(() => {
    let live = true
    void window.kg.judgmentTimeline().then(rows => { if (live) setThought(rows[0]) }).catch(() => {})
    void window.kg.thesisList().then(rows => {
      if (live) setThesis(rows.find(t => t.status !== 'rejected' && t.evidence.length))
    }).catch(() => {})
    return () => { live = false }
  }, [refreshKey, day])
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
  }, [load, refreshKey, day])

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
      <header className="today-head">
        <Landscape />
        <div className="today-date">
          {clock.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}
        </div>
        <h1 className="page-title">{clock.getHours() < 6 ? '夜深了' : clock.getHours() < 12 ? '早上好' : clock.getHours() < 18 ? '下午好' : '晚上好'}</h1>
        <div className="today-mode-switch library-switch" role="group" aria-label="今日模式">
          <button aria-pressed={mode === 'read'} className={mode === 'read' ? 'active' : ''} onClick={() => setMode('read')}>
            <Icon name="read" />阅读
          </button>
          <button aria-pressed={mode === 'research'} className={mode === 'research' ? 'active' : ''} onClick={() => setMode('research')}>
            <Icon name="research" />研究
          </button>
        </div>
      </header>

      {error && <div className="error">{error}</div>}
      {!hasConnection && (
        <div className="panel today-model-banner">
          <span>连接模型后，即可生成中文导读、精读报告和跨篇问答。</span>
          <button className="btn btn-small btn-primary" onClick={onOpenSettings}>
            去连接模型
          </button>
        </div>
      )}
      {!overview && !error && (
        <Skeleton />
      )}

      {mode === 'read' ? (
        <>
          <QuickCapture
            onSaved={(message) => {
              setNotice(message)
            }}
            onRefresh={() => {
              void load()
              onChanged()
            }}
          />
          <Feedback message={notice} />
          <ReviewPrompt onOpen={onReview}/>
          {libraryEmpty ? (
            <div className="panel today-day0">
              <div className="today-intro">
                <div className="today-day0-kicker">从第一条收藏开始</div>
                <p className="today-day0-lead">
                  存下链接、摘抄或灵感。随着收藏增多，相关的内容会在「主题」里汇聚。
                </p>
                {starter.error && <p className="error" role="alert">{starter.error}</p>}
                <div className="today-empty-actions">
                  <button className="btn btn-primary" onClick={() => onOpenLibrary('list')}>
                    <Icon name="folder" />添加资料
                  </button>
                  {onLoadStarterPack && (
                    <button
                      className="btn"
                      ref={starter.button}
                      disabled={starter.busy}
                      aria-busy={starter.busy}
                      onClick={starter.start}
                    >
                      {starter.busy ? '加载中…' : starter.error ? '重新加载示例' : '体验内置示例（3 篇）'}
                    </button>
                  )}
                </div>
              </div>
              <div className="today-day0-sample">
                <div className="today-day0-sample-label">主题示例 · 团队协作</div>
                <div className="today-day0-sample-thread">
                  团队扩张时，怎样帮新人掌握判断标准？
                </div>
                <div className="today-day0-sample-points">
                  <span>01　先说清楚「什么算做对了」</span>
                  <span>02　请新人解释做决定的理由</span>
                </div>
                <div className="today-day0-sample-note">我暂时认为：标准比步骤更值得写下来。</div>
              </div>
            </div>
          ) : null}
          {!libraryEmpty && empty ? (
            <div className="panel today-empty-hero">
              <div className="today-empty-kicker">今天没有新的推荐</div>
              <div className="today-empty-title">
                {continueReading[0]
                  ? '先读一篇你存过但还没读的。'
                  : '去存一篇你真正想读的，明天再来。'}
              </div>
              <div className="today-empty-sub">
                {continueReading[0]
                  ? '先把你存过、还没读的读掉；读完可以留下判断。'
                  : '存一篇你真正想读的，明天再来看看。'}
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
                <button className="btn btn-ghost" onClick={rotate}>
                  换一批
                </button>
              </div>
            </div>
          ) : lead ? (
            <>
              <div className="today-section-head">
                <span className="section-label">今天值得读</span>
                <span className="hint">精选长文</span>
              </div>

              <article key={lead.sourceId} className="panel today-lead today-read-card">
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
                    {progressLabel(lead.sourceId)}
                  </button>
                  <button className="btn btn-ghost" onClick={rotate}>
                    换一篇
                  </button>
                  <button
                    className="btn btn-ghost"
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
                      <div className="today-secondary-foot">
                        <button
                          className="today-link"
                          onClick={() => onOpenItem(reading.sourceId)}
                        >
                          看导读 →
                        </button>
                      </div>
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

          {lead && <Connections key={lead.sourceId} id={lead.sourceId} open={onOpenItem} ask={onAsk} />}
          {!libraryEmpty && (thought || weekly?.openQuestion || thesis) && <div className="journal-grid">
            {thought && <button className="journal-entry" onClick={() => onOpenItem(thought.sourceId)}>
              <span>最近的想法 · {relativeTime(thought.judgment.writtenAt)}</span>
              <b>{thought.judgment.text}</b>
              <small>{thought.previousText ? '之前的判断 · ' + thought.previousText : thought.sourceTitle}</small>
            </button>}
            {weekly?.openQuestion && <button className="journal-entry" onClick={() => {
              setQuestion(weekly.openQuestion!); setMode('research')
              requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.today-research textarea')?.focus())
            }}>
              <span>尚未解决的问题</span><b>{weekly.openQuestion}</b><small>继续研究 →</small>
            </button>}
            {thesis && <div className="journal-entry">
              <span>{{tension:'不同观点',converge:'多篇共识',gap:'知识缺口'}[thesis.kind]} · {thesis.status === 'candidate' ? '待核实' : '查看依据'}</span>
              <b>{thesis.statement}</b>
              {thesis.evidence.slice(0,3).map(e => <button key={e.claimId} className="today-link"
                onClick={() => onOpenItem(e.sourceId)}>{e.sourceTitle || e.quote}</button>)}
            </div>}
          </div>}
          {!libraryEmpty && encounter && (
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
          )}
          {continueReading.length > 0 && (
            <section className="today-saved">
              <div className="today-section-head">
                <span className="section-label">继续阅读</span>
                <span className="hint">最近阅读与未读收藏</span>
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
                        {reading.lastReadAt ? (
                          <span data-tip={fullDateTime(reading.lastReadAt)}>
                            {' '}· 上次读到 {relativeTime(reading.lastReadAt)}
                          </span>
                        ) : (
                          ' · 还没读'
                        )}
                      </span>
                    </span>
                    <span className="today-saved-action">{progressLabel(reading.sourceId)} →</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {!libraryEmpty && weekly && (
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
            <h2 className="today-research-title">想深入了解什么？</h2>
            <div className="hint today-research-sub">
              优先检索你的资料，必要时补充公开来源。答案会标明出处。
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
                disabled={!question.trim() || !hasConnection}
                onClick={() => {
                  if (!question.trim() || !hasConnection) return
                  onResearch(question.trim())
                  setQuestion('')
                }}
              >
                开始研究
              </button>
              <button
                className="btn btn-small btn-ghost"
                disabled={!question.trim() || !hasConnection}
                onClick={() => {
                  if (!question.trim() || !hasConnection) return
                  onAsk(question.trim())
                  setQuestion('')
                }}
              >
                只查已存资料
              </button>
            </div>
            {!hasConnection && (
              <div className="hint" style={{ marginTop: 'var(--space-2)' }}>
                发起研究或问答需要先连接 AI 模型，可点击上方「去连接模型」完成配置。
              </div>
            )}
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
                      <span className="today-row-meta" data-tip={fullDateTime(thread.updatedAt)}>
                        {relativeTime(thread.updatedAt)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="panel today-card">
              <div className="today-card-head">
                <div className="section-label">最近产出</div>
                <button className="today-link" onClick={onOpenNotes}>
                  查看全部笔记 →
                </button>
              </div>
              {notes.length === 0 ? (
                <div className="today-empty">研究之后保存的结论和文章会放在这里。</div>
              ) : (
                <div className="today-list">
                  {notes.slice(0, 4).map((note) => (
                    <button className="today-row" key={note.id} onClick={() => onOpenNote(note.id)}>
                      <span className="today-row-main">{note.title}</span>
                      <span className="today-row-meta" data-tip={fullDateTime(note.updatedAt)}>
                        {relativeTime(note.updatedAt)}
                      </span>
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
function progressLabel(id: string) {
  const percent = Number(localStorage.getItem('kg.progress.' + id))
  return percent >= 100 ? '重新阅读' : percent ? '继续阅读 · ' + percent + '%' : '开始阅读'
}

function Connections({ id, open, ask }: {
  id: string
  open: (id: string, passage?: string) => void
  ask: (question: string, scope: AskScope) => void
}) {
  const [link, setLink] = useState<SourceLinkView>()
  const [related, setRelated] = useState<RelatedSource>()
  useEffect(() => {
    let active = true
    void window.kg.sourceLinks(id).then(rows => { if (active) setLink(rows[0]) }).catch(() => {})
    void window.kg.itemDetail(id, true).then(d => {
      if (active) setRelated(d.related[0])
    }).catch(() => {})
    return () => { active = false }
  }, [id])
  const target = link?.other.sourceId || related?.id
  if (!target) return null
  return <div className="connection-line">
    <Icon name="topics" size={22} />
    <div>
      <span className="hint">{link ? '可能的分歧' : '关联阅读'} · {link?.reason || related?.reason}</span>
      <button className="peek-text" onClick={() => open(target)}>
        {link ? link.other.sourceTitle || link.other.text : related?.title}
      </button>
    </div>
    <button className="btn btn-small" onClick={() => ask('对照两篇原文，哪些判断相互印证，哪些存在分歧？请逐条引用证据。', { sourceIds: [id, target] })}>
      对照两篇
    </button>
  </div>
}

function QuickCapture({
  onSaved,
  onRefresh,
}: {
  onSaved: (message: string) => void
  onRefresh: () => void
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const pendingJobsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    const off = window.kg.onJobs((state) => {
      const pending = pendingJobsRef.current
      if (pending.size === 0) return

      let finishedAny = false
      for (const job of state.finished) {
        if (!pending.has(job.id)) continue
        pending.delete(job.id)
        finishedAny = true
        if (job.status === 'done') {
          setError('')
          onSaved('整理好了，已经放进资料里')
          onRefresh()
        } else {
          setError(job.error ?? '抓取或整理失败，请稍后重试')
        }
      }

      if (state.running && pending.has(state.running.id)) {
        const suffix = pending.size > 1 ? `（还有 ${pending.size - 1} 条排队）` : ''
        setProgress(`${state.running.message ?? '正在整理…'}${suffix}`)
      } else if (pending.size === 0 && finishedAny) {
        setProgress('')
      }
    })
    return off
  }, [onSaved, onRefresh])

  async function capture() {
    const value = text.trim()
    if (!value || busy) return
    setBusy(true)
    setError('')
    onSaved('')
    try {
      const url = /^https?:\/\/\S+$/i.test(value) ? value.match(/https?:\/\/\S+/i)?.[0] : undefined
      if (url) {
        const { jobId } = await window.kg.ingest({ kind: 'url', url })
        pendingJobsRef.current.add(jobId)
        setText('')
        setProgress(
          pendingJobsRef.current.size > 1
            ? `已收好，正在排队抓取（共 ${pendingJobsRef.current.size} 条）…`
            : '已收好，正在抓正文…',
        )
      } else {
        if (value.length < 2) {
          setError('至少写两个字')
          setBusy(false)
          return
        }
        const { jobId } = await window.kg.ingest({ kind: 'text', text: value })
        pendingJobsRef.current.add(jobId)
        setText('')
        setProgress(
          pendingJobsRef.current.size > 1
            ? `已收好，正在排队整理（共 ${pendingJobsRef.current.size} 条）…`
            : '已收好，正在整理…',
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="quick-capture">
      <Icon name="notes" size={19} />
      <TextField
        className="quick-capture-input"
        type="text"
        value={text}
        placeholder="粘贴链接，或记下一闪而过的想法…"
        onChange={setText}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void capture()
        }}
        label="一句话速记"
      />
      <button
        className="btn btn-primary btn-small"
        disabled={busy || text.trim().length === 0}
        onClick={() => void capture()}
      >
        {busy ? '保存中…' : '存下'}
      </button>
      {error && <span className="hint error-text">{error}</span>}
      {progress && !error && <span className="hint" role="status">{progress}</span>}
    </div>
  )
}
