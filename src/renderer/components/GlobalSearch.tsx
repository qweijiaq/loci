import { useEffect, useState } from 'react'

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
import { EvidenceDrawer } from './ui.js'
import { readError, Highlight } from '../lib.js'

export function GlobalSearch({
  open,
  onClose,
  onOpenSource,
  onAsk,
}: {
  open: boolean
  onClose: () => void
  onOpenSource: (id: string, passageId?: string) => void
  onAsk: (question: string, scope?: AskScope) => void
}) {
  const [query, setQuery] = useState('')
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
    setSources([])
    setNotes([])
    setThreads([])
    setNote(null)
    setThreadPreview(null)
    setFollowUp('')
    setError('')
    setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>('.palette-input')
      input?.focus()
    }, 30)
  }, [open])

  useEffect(() => {
    if (!open) return
    const trimmed = query.trim()
    if (!trimmed) {
      setSources([])
      setNotes([])
      setThreads([])
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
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
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, query])

  async function openThread(id: string) {
    try {
      const result = await window.kg.thread(id)
      if (result) {
        setThreadPreview(result)
        setFollowUp('')
      }
    } catch (err) {
      setError(readError(err))
    }
  }

  const inWindow = (timestamp: number) => {
    if (timeFilter === 'all') return true
    const age = Date.now() - timestamp
    if (timeFilter === 'today') return age <= 24 * 60 * 60 * 1000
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
      if (event.key === 'Escape') {
        if (threadPreview) setThreadPreview(null)
        else if (note) setNote(null)
        else onClose()
        return
      }
      if (note || threadPreview) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (flat.length === 0) return
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const next = (activeIndex + delta + flat.length) % flat.length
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
          if (selected) setNote(selected)
        } else {
          void openThread(item.id)
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [open, note, threadPreview, onClose, onOpenSource, activeIndex, flat, notes])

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
  const trimmed = query.trim()

  return (
    <div
      className="palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全局搜索"
      onClick={onClose}
    >
      <div className="palette" onClick={(event) => event.stopPropagation()}>
        <div className="palette-search">
          <span className="palette-icon">⌕</span>
          <TextField
            className="palette-input"
            value={query}
            onChange={(value) => {
              setQuery(value)
              setNote(null)
              setThreadPreview(null)
            }}
            placeholder="搜索资料、笔记…"
          />
          <span className="palette-key">esc</span>
        </div>

        <div className="palette-filters palette-type-filters">
          <span className="palette-filter-label">类型</span>
          {[
            { value: 'all' as const, label: '全部' },
            { value: 'sources' as const, label: `资料 ${sources.length}` },
            { value: 'notes' as const, label: `笔记 ${notes.length}` },
            { value: 'threads' as const, label: `问答 ${threads.length}` },
          ].map((item) => (
            <button
              key={item.value}
              className={filter === item.value ? 'active' : ''}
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
              onClick={() => setTimeFilter(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {error && <div className="error palette-error">{error}</div>}

        {threadPreview ? (
          <div className="palette-thread">
            <div className="palette-note-head">
              <button className="btn btn-small btn-ghost" onClick={() => setThreadPreview(null)}>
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
              <button className="btn btn-small btn-ghost" onClick={() => setNote(null)}>
                ← 返回搜索
              </button>
              <span className="hint">
                {note.sourceIds.length > 0 ? `基于 ${note.sourceIds.length} 篇原文` : '独立笔记'}
              </span>
            </div>
            <h3>{note.title}</h3>
            <div className="palette-note-body">{note.body}</div>
          </div>
        ) : (
          <div className="palette-results">
            {loading && <div className="palette-empty">正在搜索…</div>}

            {!loading &&
              trimmed &&
              visibleSources.length === 0 &&
              visibleNotes.length === 0 &&
              visibleThreads.length === 0 && (
              <div className="palette-empty">没有找到「{trimmed}」相关内容。</div>
            )}

            {!trimmed && (
              <div className="palette-empty">
                输入关键词，搜索已保存的资料和笔记。
                <br />
                <span className="hint">⌘K 随时打开，Enter 打开第一条资料</span>
              </div>
            )}

            {visibleSources.length > 0 && (
              <section className="palette-section">
                <div className="palette-label">资料 · {visibleSources.length}</div>
                {visibleSources.map((source, index) => (
                  <button
                    className={activeIndex === index ? 'palette-result active' : 'palette-result'}
                    key={source.id}
                    data-index={index}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => onOpenSource(source.id, source.matchPassageId)}
                  >
                    <span className="palette-result-title">
                      <span className="kind">{source.kind}</span>
                      {source.matchKind === 'semantic' && (
                        <span className="match-badge">语义</span>
                      )}
                      {source.titleZh || source.title || source.uri}
                    </span>
                    {source.matches && source.matches.length > 1 ? (
                      <span className="palette-result-sub palette-match-list">
                        {source.matches.map((match, matchIndex) => (
                          <span
                            className="palette-match"
                            key={match.passageId}
                            role="button"
                            tabIndex={0}
                            title={`打开第 ${matchIndex + 1} 处`}
                            onClick={(event) => {
                              event.stopPropagation()
                              onOpenSource(source.id, match.passageId)
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.stopPropagation()
                                onOpenSource(source.id, match.passageId)
                              }
                            }}
                          >
                            <Highlight text={match.snippet} query={trimmed} />
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="palette-result-sub">
                        <Highlight
                          text={source.snippet || source.digest?.tldr || source.uri}
                          query={trimmed}
                        />
                      </span>
                    )}
                  </button>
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
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => setNote(item)}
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
                <div className="palette-label">问答 · {visibleThreads.length}</div>
                {visibleThreads.map((thread, index) => {
                  const flatIndex = visibleSources.length + visibleNotes.length + index
                  return (
                    <button
                      className={
                        activeIndex === flatIndex ? 'palette-result active' : 'palette-result'
                      }
                      key={thread.id}
                      data-index={flatIndex}
                      onMouseEnter={() => setActiveIndex(flatIndex)}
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
      <EvidenceDrawer claim={drawer} onClose={() => setDrawer(null)} />
    </div>
  )
}


