import { Icon } from './Icon.js'
import { useEffect, useRef, useState } from 'react'

import type { NoteSummary } from '../../shared/models.js'
import { ArticleMarkdown } from './ArticleMarkdown.js'
import { TextArea, TextField } from './controls.js'
import { fullDateTime, readError, relativeTime } from '../lib.js'

export function NotesView({
  modeSwitch,
  refreshKey,
  focusNoteId,
  startEditing = false,
  onStartWriting,
  onOpenItem,
  onOpenThread,
  onBack,
}: {
  modeSwitch: React.ReactNode
  refreshKey: number
  focusNoteId?: string | null
  startEditing?: boolean
  onStartWriting?: () => void
  onOpenItem?: (id: string) => void
  onOpenThread?: (id: string) => void
  onBack?: () => void
}) {
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [titles, setTitles] = useState<Map<string, string>>(new Map())
  const [threadTitles, setThreadTitles] = useState<Map<string, string>>(new Map())
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [expandedSourcesId, setExpandedSourcesId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftBody, setDraftBody] = useState('')
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const focusHandled = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    void Promise.all([window.kg.notes(), window.kg.inbox(), window.kg.threads()])
      .then(([list, inbox, threads]) => {
        if (cancelled) return
        setNotes(list)
        setThreadTitles(
          new Map(threads.map((thread) => [thread.id, thread.title] as const)),
        )
        setTitles(
          new Map(
            inbox.map(
              (item) =>
                [item.id, item.titleZh || item.title || item.uri || item.id] as const,
            ),
          ),
        )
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

  useEffect(() => {
    if (!focusNoteId || focusHandled.current === focusNoteId) return
    const note = notes.find((entry) => entry.id === focusNoteId)
    if (!note) return
    focusHandled.current = focusNoteId
    setExpandedId(note.id)
    if (startEditing) {
      setEditingId(note.id)
      setDraftTitle(note.title)
      setDraftBody(note.body)
      setNotice('已新建笔记，可以继续补充内容')
    } else {
      setEditingId(null)
      setNotice('')
    }
    setConfirmingId(null)
    const timer = window.setTimeout(() => {
      document
        .querySelector(`[data-note-id="${note.id}"]`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 120)
    return () => window.clearTimeout(timer)
  }, [focusNoteId, notes, startEditing])

  function startEdit(note: NoteSummary) {
    setEditingId(note.id)
    setDraftTitle(note.title)
    setDraftBody(note.body)
    setConfirmingId(null)
    setNotice('')
  }

  async function saveEdit(note: NoteSummary) {
    setSaving(true)
    setError('')
    try {
      const ok = await window.kg.updateNote(note.id, {
        title: draftTitle,
        body: draftBody,
      })
      if (!ok) throw new Error('笔记不存在了')
      setNotes((current) =>
        current.map((item) =>
          item.id === note.id
            ? { ...item, title: draftTitle.trim() || item.title, body: draftBody, updatedAt: Date.now() }
            : item,
        ),
      )
      setEditingId(null)
      setNotice('笔记已保存')
    } catch (err) {
      setError(readError(err))
    } finally {
      setSaving(false)
    }
  }

  async function remove(note: NoteSummary) {
    setError('')
    try {
      const ok = await window.kg.deleteNote(note.id)
      if (!ok) throw new Error('笔记不存在了')
      setNotes((current) => current.filter((item) => item.id !== note.id))
      setConfirmingId(null)
      setExpandedId(null)
      setNotice('笔记已删除')
    } catch (err) {
      setError(readError(err))
    }
  }

  async function copy(note: NoteSummary) {
    try {
      await navigator.clipboard.writeText(`# ${note.title}\n\n${note.body}`)
      setNotice('已复制 Markdown')
    } catch {
      setError('复制失败，请手动选择文本')
    }
  }

  async function createBlankNote() {
    setCreating(true)
    setError('')
    try {
      const id = await window.kg.saveNote({ title: '未命名笔记', body: '' })
      const now = Date.now()
      const note: NoteSummary = { id, title: '未命名笔记', body: '', sourceIds: [], threadId: null, updatedAt: now }
      setNotes((current) => [note, ...current])
      setExpandedId(id)
      setEditingId(id)
      setDraftTitle('未命名笔记')
      setDraftBody('')
      setNotice('已新建一条空笔记，写下你的想法')
    } catch (err) {
      setError(readError(err))
    } finally {
      setCreating(false)
    }
  }

  const trimmedSearch = search.trim().toLowerCase()
  const filteredNotes = trimmedSearch
    ? notes.filter(
        (note) =>
          note.title.toLowerCase().includes(trimmedSearch) ||
          note.body.toLowerCase().includes(trimmedSearch),
      )
    : notes

  return (
    <div className="main-inner notes-view">
      <div className="page-head">
        <div>
          <h1 className="page-title">笔记</h1>
          <div className="page-sub">阅读摘录、研究结论和写作草稿</div>
        </div>
        <div className="head-actions">
          {modeSwitch}
          <span className="hint">{loading ? '正在读取…' : `共 ${notes.length} 条`}</span>
        </div>
      </div>

      <div className="notes-toolbar">
        {notes.length > 0 && (
          <TextField
            className="notes-search"
            value={search}
            onChange={setSearch}
            placeholder="搜索笔记标题或正文…"
          />
        )}
        <button
          className="btn btn-small btn-primary"
          disabled={creating}
          onClick={() => void createBlankNote()}
        >
          {creating ? '新建中…' : '新建笔记'}
        </button>
        {notes.length > 0 && onStartWriting && (
          <button className="btn btn-small" onClick={onStartWriting}>
            从资料开始写
          </button>
        )}
        {onBack && (
          <button className="btn btn-small btn-ghost" onClick={onBack}>
            返回
          </button>
        )}
      </div>

      {notice && <div className="inbox-notice">{notice}</div>}
      {error && <div className="error">{error}</div>}

      {!loading && notes.length === 0 && !error && (
        <div className="panel inbox-empty">
          <div className="inbox-empty-title">还没有创作内容。</div>
          <div className="inbox-empty-sub">可以先把答案保存为笔记，或者从资料里开始写一篇文章。</div>
          {onStartWriting && (
            <button className="btn btn-small btn-primary" onClick={onStartWriting}>
              从资料开始写
            </button>
          )}
        </div>
      )}

      {notes.length > 0 && filteredNotes.length === 0 && (
        <div className="panel inbox-empty">
          <div className="inbox-empty-title">没有找到和「{search.trim()}」相关的笔记。</div>
        </div>
      )}

      {filteredNotes.length > 0 && (
        <div className="notes-list">
          {filteredNotes.map((note) => {
            const expanded = expandedId === note.id
            const editing = editingId === note.id
            return (
              <div
                className={expanded ? 'note-row expanded' : 'note-row'}
                key={note.id}
                data-note-id={note.id}
              >
                <button
                  type="button"
                  className="note-row-head"
                  aria-expanded={expanded}
                  onClick={() => {
                    setExpandedId(expanded ? null : note.id)
                    setConfirmingId(null)
                  }}
                >
                  <Icon name="notes" size={18} />
                  <span className="note-title">{note.title}</span>
                  <span className="note-meta" data-tip={fullDateTime(note.updatedAt)}>
                    {relativeTime(note.updatedAt)}
                    {note.sourceIds.length > 0 ? ` · 基于 ${note.sourceIds.length} 篇原文` : ''}
                  </span>
                  <Icon name="down" />
                </button>

                {expanded && (
                  <div className="note-detail">
                    {editing ? (
                      <div className="note-edit">
                        <TextField
                          value={draftTitle}
                          onChange={setDraftTitle}
                          placeholder="笔记标题"
                        />
                        <TextArea
                          value={draftBody}
                          onChange={setDraftBody}
                          minHeight={180}
                          placeholder="写下你的理解…"
                        />
                        <div className="note-actions">
                          <button
                            className="btn btn-primary btn-small"
                            disabled={saving}
                            onClick={() => void saveEdit(note)}
                          >
                            {saving ? '保存中…' : '保存'}
                          </button>
                          <button
                            className="btn btn-small"
                            onClick={() => setEditingId(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <ArticleMarkdown
                          text={note.body}
                          onOpenLink={(url) => void window.kg.openExternal(url)}
                        />
                        <div className="note-sources">
                          <span className="note-sources-label">引用</span>
                          {note.sourceIds.length > 0 ? (
                            <div className="tag-row">
                              {(expandedSourcesId === note.id
                                ? note.sourceIds
                                : note.sourceIds.slice(0, 3)
                              ).map((sourceId) => {
                                const title = titles.get(sourceId)
                                return title ? (
                                  <button
                                    type="button"
                                    className="note-source-chip clickable"
                                    key={sourceId}
                                    data-tip={`打开《${title}》`}
                                    onClick={() => onOpenItem?.(sourceId)}
                                  >
                                    {title}
                                  </button>
                                ) : (
                                  <span
                                    className="note-source-chip missing"
                                    key={sourceId}
                                    data-tip="原资料已移走"
                                  >
                                    原资料已移走
                                  </span>
                                )
                              })}
                              {note.sourceIds.length > 3 && expandedSourcesId !== note.id && (
                                <button
                                  type="button"
                                  className="tag-more"
                                  onClick={() => setExpandedSourcesId(note.id)}
                                >
                                  +{note.sourceIds.length - 3}
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="hint">没有关联原文</span>
                          )}
                        </div>
                        {note.threadId && (
                          <div className="note-thread">
                            <span className="note-sources-label">来自研究</span>
                            <button
                              type="button"
                              className="note-thread-title clickable"
                              onClick={() => onOpenThread?.(note.threadId!)}
                            >
                              {threadTitles.get(note.threadId) ?? '一次研究记录'}
                            </button>
                          </div>
                        )}
                        <div className="note-actions">
                          <button
                            className="btn btn-small"
                            onClick={() => startEdit(note)}
                          >
                            编辑
                          </button>
                          <button className="btn btn-small" onClick={() => void copy(note)}>
                            复制 Markdown
                          </button>
                          {confirmingId === note.id ? (
                            <span className="inline-confirm">
                              <span>删除这条笔记？</span>
                              <button
                                className="btn btn-small btn-danger"
                                onClick={() => void remove(note)}
                              >
                                确认删除
                              </button>
                              <button
                                className="btn btn-small"
                                onClick={() => setConfirmingId(null)}
                              >
                                取消
                              </button>
                            </span>
                          ) : (
                            <button
                              className="btn btn-small btn-danger"
                              onClick={() => setConfirmingId(note.id)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}


