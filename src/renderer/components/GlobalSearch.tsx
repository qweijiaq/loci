import { Icon } from './Icon.js'
import { useEffect, useRef, useState } from 'react'
import { useModalFocus } from './useModalFocus.js'

import type {
  AskScope,
  ClaimEvidence,
  InboxItem,
  NoteSummary,
  ThreadMessage,
  ThreadSearchResult,
  ThreadSummary,
} from '../../shared/models.js'
import { TextArea, TextField } from './controls.js'
import { MarkdownAnswer } from './Markdown.js'
import { ArticleMarkdown } from './ArticleMarkdown.js'
import { EvidenceDrawer } from './ui.js'
import { readError, Highlight, KIND_LABELS, sourceLabel } from '../lib.js'

export function GlobalSearch({
  commands,
  open,
  onClose,
  onOpenSource,
  onOpenNote,
  onAsk,
}: {
  commands: Array<{ label: string; key: string; run: () => void }>
  open: boolean
  onClose: () => void
  onOpenSource: (id: string, passageId?: string) => void
  onOpenNote?: (id: string) => void
  onAsk: (question: string, scope?: AskScope) => void
}) {
  const modal = useModalFocus(open, '.palette-input')
  const previewVersion = useRef(0)
  const [threadLoading, setThreadLoading] = useState(false)
  const [query, setQuery] = useState('')
  const trimmed = query.trim()
  const [sources, setSources] = useState<InboxItem[]>([])
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [threads, setThreads] = useState<ThreadSearchResult[]>([])
  const [note, setNote] = useState<NoteSummary | null>(null)
  const [threadPreview, setThreadPreview] = useState<{
    thread: ThreadSummary
    messages: ThreadMessage[]
  } | null>(null)
  const [drawer, setDrawer] = useState<ClaimEvidence | null>(null)
  const [followUp, setFollowUp] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [filter, setFilter] = useState<'all' | 'sources' | 'notes' | 'threads'>('all')
  const [timeFilter, setTimeFilter] = useState<'all' | 'today' | 'week' | 'older'>('all')


  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIndex(0)
    setFilter('all')
    setTimeFilter('all')
    setSources([])
    setNotes([])
    setThreads([])
    setNote(null)
    setThreadPreview(null)
    setDrawer(null)
    setFollowUp('')
    setError('')
    setThreadLoading(false)
    return () => { ++previewVersion.current }
  }, [open])

  useEffect(() => {
    if (!open) return
    ++previewVersion.current
    setThreadLoading(false)
    setError('')
    if (!trimmed || trimmed.startsWith('>')) {
      setSources([])
      setNotes([])
      setThreads([])
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setSources([])
    setThreads([])
    setNotes([])
    const timer = setTimeout(() => {
      void window.kg
        .globalSearch(trimmed)
        .then((result) => {
          if (cancelled) return
          setSources(result.sources)
          setNotes(result.notes)
          setThreads(result.threads)
          setError('')
        })
        .catch((err) => {
          if (!cancelled) setError(readError(err))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 110)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, query])

  async function openThread(id: string) {
    const version = ++previewVersion.current
    setThreadLoading(true)
    setError('')
    try {
      const result = await window.kg.thread(id)
      if (previewVersion.current !== version) return
      if (!result) throw new Error('这条研究记录已不存在，请刷新搜索结果')
      setThreadPreview(result)
      setFollowUp('')
    } catch (err) {
      if (previewVersion.current === version) setError(readError(err))
    } finally {
      if (previewVersion.current === version) setThreadLoading(false)
    }
  }

  function showNote(value: NoteSummary | null) {
    ++previewVersion.current
    setThreadLoading(false)
    setError('')
    setNote(value)
  }

  const now = Date.now()
  const today = new Date(now).setHours(0, 0, 0, 0)
  const inWindow = (timestamp: number) => {
    if (timeFilter === 'all') return true
    if (timestamp > now) return false
    if (timeFilter === 'today') return timestamp >= today
    const age = now - timestamp
    if (timeFilter === 'week') return age <= 7 * 24 * 60 * 60 * 1000
    return age > 7 * 24 * 60 * 60 * 1000
  }
  const visibleSources =
    filter === 'notes' || filter === 'threads'
      ? []
      : sources.filter((source) => inWindow(source.fetchedAt))
  const visibleNotes =
    filter === 'sources' || filter === 'threads'
      ? []
      : notes.filter((item) => inWindow(item.updatedAt))
  const visibleThreads =
    filter === 'sources' || filter === 'notes'
      ? []
      : threads.filter((thread) => inWindow(thread.updatedAt))
  // 类型 tab 的计数按时间筛选后的结果算，避免出现「资料 12」但列表为空
  const sourcesByTime = sources.filter((source) => inWindow(source.fetchedAt))
  const notesByTime = notes.filter((item) => inWindow(item.updatedAt))
  const threadsByTime = threads.filter((thread) => inWindow(thread.updatedAt))
  const actions = !trimmed || trimmed.startsWith('>')
    ? commands.filter(c => c.label.includes(trimmed.slice(1).trim())) : []
  function execute(index: number) {
    const action = actions[index]
    if (!action) return
    onClose()
    action.run()
  }
  const flat = [
    ...visibleSources.map((source) => ({ type: 'source' as const, id: source.id })),
    ...visibleNotes.map((item) => ({ type: 'note' as const, id: item.id })),
    ...visibleThreads.map((thread) => ({ type: 'thread' as const, id: thread.id })),
  ]

  useEffect(() => {
    setActiveIndex(0)
  }, [query, sources, notes, threads, filter, timeFilter])

  useEffect(() => {
    if (!open) return
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
      if (event.key === 'Escape') {
        if (drawer) setDrawer(null)
        else if (threadLoading) { ++previewVersion.current; setThreadLoading(false) }
        else if (threadPreview) setThreadPreview(null)
        else if (note) setNote(null)
        else onClose()
        return
      }
      if (note || threadPreview || threadLoading || !(event.target as HTMLElement)?.matches('.palette-input')) return
      if (actions.length && event.key === 'Enter') {
        event.preventDefault()
        execute(activeIndex)
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const count = actions.length || flat.length
        if (!count) return
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const next = (activeIndex + delta + count) % count
        setActiveIndex(next)
        document
          .querySelector(`.palette-result[data-index="${next}"]`)
          ?.scrollIntoView({ block: 'nearest' })
        return
      }
      if (event.key === 'Enter' && flat[activeIndex]) {
        event.preventDefault()
        const item = flat[activeIndex]
        if (item.type === 'source') {
          const source = sources.find((entry) => entry.id === item.id)
          onOpenSource(item.id, source?.matchPassageId)
        }
        else if (item.type === 'note') {
          const selected = notes.find((entry) => entry.id === item.id)
          if (selected) showNote(selected)
        } else {
          void openThread(item.id)
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [open, note, threadPreview, threadLoading, drawer, onClose, onOpenSource, activeIndex, flat, notes, actions])

  function submitFollowUp() {
    const question = followUp.trim()
    if (!question) return
    const scope = threadPreview?.thread.sourceId
      ? { sourceId: threadPreview.thread.sourceId, includeRelated: true }
      : undefined
    onAsk(question, scope)
    setFollowUp('')
    onClose()
  }

  if (!open) return null

  return (
    <div
      ref={modal}
      tabIndex={-1}
      className="palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全局搜索"
      onClick={onClose}
    >
      <div className="palette" onClick={(event) => event.stopPropagation()}>
        <div className="palette-search">
          <span className="palette-icon"><Icon name="research" size={20} /></span>
          <TextField
            className="palette-input"
            value={query}
            onChange={(value) => {
              setQuery(value)
              setNote(null)
              setThreadPreview(null)
            }}
            placeholder="搜索资料、笔记、研究记录…"
          />
          <span className="palette-key">esc</span>
        </div>

        {trimmed && !trimmed.startsWith('>') && (
          <>
            <div className="palette-filters palette-type-filters">
              <span className="palette-filter-label">类型</span>
              {[
                { value: 'all' as const, label: '全部' },
                { value: 'sources' as const, label: `资料 ${sourcesByTime.length}` },
                { value: 'notes' as const, label: `笔记 ${notesByTime.length}` },
                { value: 'threads' as const, label: `研究 ${threadsByTime.length}` },
              ].map((item) => (
                <button
                  key={item.value}
                  className={filter === item.value ? 'active' : ''}
                  aria-pressed={filter === item.value}
                  onClick={() => setFilter(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="palette-filters palette-time-filters">
              <span className="palette-filter-label">时间</span>
              {[
                { value: 'all' as const, label: '全部时间' },
                { value: 'today' as const, label: '今天' },
                { value: 'week' as const, label: '最近 7 天' },
                { value: 'older' as const, label: '更早' },
              ].map((item) => (
                <button
                  key={item.value}
                  className={timeFilter === item.value ? 'active' : ''}
                  aria-pressed={timeFilter === item.value}
                  onClick={() => setTimeFilter(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </>
        )}

        {threadLoading && <div role="status" className="palette-empty">正在打开研究记录…</div>}
        {error && <div role="alert" className="error palette-error">{error}</div>}

        {threadPreview ? (
          <div className="palette-thread">
            <div className="palette-note-head">
              <button className="btn btn-small btn-ghost" onClick={() => { setThreadPreview(null); modal.current?.querySelector<HTMLInputElement>('.palette-input')?.focus() }}>
                ← 返回搜索
              </button>
              <span className="hint">{threadPreview.messages.length} 条消息</span>
            </div>
            <h3>{threadPreview.thread.title}</h3>
            <div className="palette-thread-messages">
              {threadPreview.messages.map((message) => (
                <div className={`palette-thread-message ${message.role}`} key={message.id}>
                  <div className="palette-thread-role">
                    {message.role === 'user' ? '你' : '回答'}
                  </div>
                  {message.role === 'user' ? (
                    <div>{message.content}</div>
                  ) : (
                    <MarkdownAnswer
                      text={message.content}
                      claims={message.citations}
                      onCite={setDrawer}
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="palette-followup">
              <TextArea
                value={followUp}
                onChange={setFollowUp}
                placeholder="接着这次问答继续问…"
                minHeight={64}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault()
                    submitFollowUp()
                  }
                }}
              />
              <div className="palette-followup-actions">
                <span className="hint">
                  {threadPreview.thread.sourceId ? '这一篇 + 相关篇' : '全部资料'} · ⌘ + Enter
                </span>
                <button
                  className="btn btn-small btn-primary"
                  disabled={!followUp.trim()}
                  onClick={submitFollowUp}
                >
                  继续追问
                </button>
              </div>
            </div>
          </div>
        ) : note ? (
          <div className="palette-note">
            <div className="palette-note-head">
              <button className="btn btn-small btn-ghost" onClick={() => { showNote(null); modal.current?.querySelector<HTMLInputElement>('.palette-input')?.focus() }}>
                ← 返回搜索
              </button>
              <span className="hint">
                {note.sourceIds.length > 0 ? `基于 ${note.sourceIds.length} 篇原文` : '独立笔记'}
              </span>
              {onOpenNote && (
                <button
                  className="btn btn-small"
                  onClick={() => {
                    onOpenNote(note.id)
                    onClose()
                  }}
                >
                  在笔记中打开
                </button>
              )}
            </div>
            <h3>{note.title}</h3>
            <div className="palette-note-body">
              <ArticleMarkdown
                text={note.body}
                onOpenLink={(url) => void window.kg.openExternal(url).catch(() => { /* 操作记录已提示 */ })}
              />
            </div>
          </div>
        ) : (
          <div className="palette-results" aria-busy={loading}>
            {loading && <div className="palette-empty" role="status">正在搜索…</div>}

            {!loading && !error &&
              trimmed && !actions.length &&
              visibleSources.length === 0 &&
              visibleNotes.length === 0 &&
              visibleThreads.length === 0 && (
              <div className="palette-empty">没有找到「{trimmed}」相关内容。</div>
            )}

            {actions.length > 0 && (
              <section className="palette-section">
                <div className="palette-label">快捷命令 · 输入 &gt; 筛选</div>
                {actions.map((action, index) => (
                  <button key={action.key} className="command-row palette-result" data-index={index}
                    aria-current={index === activeIndex} onMouseMove={() => setActiveIndex(index)}
                    onClick={() => execute(index)}>
                    {action.label}<kbd>{action.key}</kbd>
                  </button>
                ))}
              </section>
            )}

            {visibleSources.length > 0 && (
              <section className="palette-section">
                <div className="palette-label">资料 · {visibleSources.length}</div>
                {visibleSources.map((source, index) => (
                  <div
                    className={activeIndex === index ? 'palette-result active' : 'palette-result'}
                    key={source.id}
                    data-index={index}
                    onMouseMove={() => setActiveIndex(index)}
                  >
                    <button
                      className="palette-source-open" type="button"
                      aria-current={activeIndex === index}
                      onFocus={() => setActiveIndex(index)}
                      onClick={() => onOpenSource(source.id, source.matchPassageId)}
                    >
                      <span className="palette-result-title">
                        <span className="kind">{KIND_LABELS[source.kind] ?? source.kind}</span>
                        {source.matchKind === 'semantic' && <span className="match-badge">语义</span>}
                        {source.titleZh || source.title || sourceLabel(source.uri)}
                      </span>
                      {(!source.matches || source.matches.length < 2) && (
                        <span className="palette-result-sub">
                          <Highlight
                            text={source.snippet || source.digest?.tldr || sourceLabel(source.uri)}
                            query={trimmed}
                          />
                        </span>
                      )}
                    </button>
                    {source.matches && source.matches.length > 1 && (
                      <div className="palette-match-list">
                        {source.matches.map((match, matchIndex) => (
                          <button
                            className="palette-match" type="button"
                            key={match.passageId}
                            data-tip={`打开第 ${matchIndex + 1} 处`}
                            onFocus={() => setActiveIndex(index)}
                            onClick={() => onOpenSource(source.id, match.passageId)}
                          >
                            <Highlight text={match.snippet} query={trimmed} />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </section>
            )}

            {visibleNotes.length > 0 && (
              <section className="palette-section">
                <div className="palette-label">笔记 · {visibleNotes.length}</div>
                {visibleNotes.map((item, index) => {
                  const flatIndex = visibleSources.length + index
                  return (
                  <button
                    className={
                      activeIndex === flatIndex ? 'palette-result active' : 'palette-result'
                    }
                    key={item.id}
                    data-index={flatIndex}
                    aria-current={activeIndex === flatIndex}
                    onFocus={() => setActiveIndex(flatIndex)}
                    onMouseMove={() => setActiveIndex(flatIndex)}
                    onClick={() => showNote(item)}
                  >
                    <span className="palette-result-title">{item.title}</span>
                    <span className="palette-result-sub">
                      <Highlight text={item.body.slice(0, 180)} query={trimmed} />
                    </span>
                  </button>
                  )
                })}
              </section>
            )}

            {visibleThreads.length > 0 && (
              <section className="palette-section">
                <div className="palette-label">研究记录 · {visibleThreads.length}</div>
                {visibleThreads.map((thread, index) => {
                  const flatIndex = visibleSources.length + visibleNotes.length + index
                  return (
                    <button
                      className={
                        activeIndex === flatIndex ? 'palette-result active' : 'palette-result'
                      }
                      key={thread.id}
                      data-index={flatIndex}
                      aria-current={activeIndex === flatIndex}
                    onFocus={() => setActiveIndex(flatIndex)}
                    onMouseMove={() => setActiveIndex(flatIndex)}
                      onClick={() => void openThread(thread.id)}
                    >
                      <span className="palette-result-title">{thread.title}</span>
                      <span className="palette-result-sub">
                        <Highlight text={thread.snippet} query={trimmed} />
                      </span>
                    </button>
                  )
                })}
              </section>
            )}
          </div>
        )}

        <div className="palette-footer">
          <span>↑↓ 选择</span>
          <span>Enter 打开</span>
          <span>Esc 关闭</span>
        </div>
      </div>
      <EvidenceDrawer
        claim={drawer}
        onClose={() => setDrawer(null)}
        onOpenSource={(sid, pid) => {
          onOpenSource(sid, pid)
          onClose()
        }}
      />
    </div>
  )
}


