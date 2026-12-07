import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { AskScope, InboxItem, SourceKind, SourceStatus } from '../../shared/models.js'
import type { IngestInput, IngestJobState } from '../../shared/protocol.js'
import { Select, TextArea, TextField } from './controls.js'
import { Progress } from './ui.js'
import { Highlight, KIND_LABELS, STATUS_LABELS, readError, relativeTime } from '../lib.js'

const STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'raw', label: '只有原文' },
  { value: 'processing', label: '整理中' },
  { value: 'ready', label: '可读' },
  { value: 'failed', label: '还没整理好' },
]



type StatusFilter = 'all' | SourceStatus

export function InboxView({
  onOpenItem,
  onOpenSettings,
  onAsk,
  onAskCompare,
  onAskWrite,
  refreshKey,
  modeSwitch,
}: {
  onOpenItem: (id: string, passageId?: string) => void
  onOpenSettings: () => void
  onAsk: (question: string, scope?: AskScope) => void
  onAskCompare: (ids: string[]) => void
  onAskWrite: (ids: string[]) => void
  refreshKey: number
  modeSwitch?: ReactNode
}) {
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [items, setItems] = useState<InboxItem[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirmDeleteSelected, setConfirmDeleteSelected] = useState(false)
  const [deletingSelected, setDeletingSelected] = useState(false)
  const [jobState, setJobState] = useState<IngestJobState | null>(null)
  const [ingesting, setIngesting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loadTick, setLoadTick] = useState(0)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const lastFinishedId = useRef('')

  const isUrl = /^https?:\/\/\S+$/i.test(draft.trim())
  const visibleItems = items

  useEffect(() => {
    let cancelled = false
    const trimmed = query.trim()
    const timer = setTimeout(
      () => {
        void (async () => {
          try {
            const fetched = trimmed
              ? await window.kg.searchInbox(trimmed)
              : await window.kg.inbox({
                  status: status === 'all' ? undefined : status,
                })
            if (cancelled) return
            setItems(status === 'all' ? fetched : fetched.filter((item) => item.status === status))
            setError('')
          } catch (err) {
            if (!cancelled) setError(readError(err))
          }
        })()
      },
      trimmed ? 300 : 0,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, status, refreshKey, loadTick])

  useEffect(() => {
    const off = window.kg.onJobs((state) => {
      setJobState(state)
      const latest = state.finished[0]?.id ?? ''
      if (latest && latest !== lastFinishedId.current) {
        lastFinishedId.current = latest
        setLoadTick((value) => value + 1)
      }
    })
    void window.kg
      .jobState()
      .then((state) => {
        lastFinishedId.current = state.finished[0]?.id ?? ''
        setJobState(state)
      })
      .catch(() => {})
    return off
  }, [])

  useEffect(() => {
    setSelected((current) => {
      const ids = new Set(items.map((item) => item.id))
      const next = new Set([...current].filter((id) => ids.has(id)))
      return next.size === current.size ? current : next
    })
  }, [items])

  async function runIngest(input: IngestInput, message: string): Promise<boolean> {
    setError('')
    setNotice('')
    setIngesting(true)
    try {
      await window.kg.ingest(input)
      setNotice(message)
      return true
    } catch (err) {
      setError(readError(err))
      return false
    } finally {
      setIngesting(false)
    }
  }

  async function saveDraft() {
    const value = draft.trim()
    if (!value || ingesting) return
    const url = /^https?:\/\/\S+$/i.test(value)
    const ok = await runIngest(
      url ? { kind: 'url', url: value } : { kind: 'text', text: value },
      url ? '已收好，正在抓正文' : '已收好，正在整理',
    )
    if (ok) setDraft('')
  }

  function askDraft() {
    const value = draft.trim()
    if (!value) return
    setError('')
    onAsk(value)
  }

  async function pickFiles() {
    const paths = await window.kg.pickFiles()
    if (paths.length > 0) await runIngest({ kind: 'paths', paths }, '已收好，正在整理')
  }

  async function pickFolder() {
    const folder = await window.kg.pickFolder()
    if (folder) await runIngest({ kind: 'folder', path: folder }, '已收好，正在整理')
  }

  async function pasteClipboard() {
    try {
      const value = await window.kg.readClipboard()
      if (!value.trim()) {
        setError('剪贴板里没有文本')
        return
      }
      setError('')
      setDraft(value)
      setNotice('已从剪贴板填入，确认后点「存下」')
    } catch (err) {
      setError(readError(err))
    }
  }

  function onDrop(event: React.DragEvent) {
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    const files = Array.from(event.dataTransfer.files)
    if (files.length === 0) return
    const paths: string[] = []
    for (const file of files) {
      try {
        const filePath = window.kg.pathForFile(file)
        if (filePath) paths.push(filePath)
      } catch {
        /* ignore */
      }
    }
    if (paths.length === 0) {
      setError('无法读取文件路径，请改用「选择文件」')
      return
    }
    void runIngest({ kind: 'paths', paths }, '已收好，正在整理')
  }

  async function retry(id: string) {
    setError('')
    setNotice('')
    try {
      await window.kg.retrySource(id)
      setNotice('已重新加入处理队列')
    } catch (err) {
      setError(readError(err))
    }
  }

  function toggleSelected(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function deleteSelected() {
    setDeletingSelected(true)
    setError('')
    try {
      for (const id of selected) await window.kg.deleteResource(id)
      setSelected(new Set())
      setConfirmDeleteSelected(false)
      setLoadTick((value) => value + 1)
    } catch (err) {
      setError(readError(err))
    } finally {
      setDeletingSelected(false)
    }
  }

  async function compareSelected() {
    const ids = visibleItems.filter((item) => selected.has(item.id)).map((item) => item.id)
    if (ids.length < 2) {
      setError('至少选择 2 条资料才能对比')
      return
    }
    setError('')
    setNotice('')
    setSelected(new Set())
    // 对比流由答案页发起：避免 invoke 返回 seq 后事件早于答案页订阅。
    onAskCompare(ids)
  }

  const selectedCount = visibleItems.filter((item) => selected.has(item.id)).length
  const emptyMessage = query.trim()
    ? `没有找到和「${query.trim()}」相关的内容。`
    : status === 'all'
      ? '收件箱还是空的。粘贴链接、拖入文件，或直接写点什么。'
      : '这个状态下还没有内容。'

  return (
    <div className="main-inner">
      <div className="page-head">
        <div>
          <h1 className="page-title">资料</h1>
          <div className="page-sub">存下来的都在这里。先读哪篇，由你决定。</div>
        </div>
        <div className="head-actions">
          {modeSwitch}
          <span className="hint">
            {query.trim()
              ? `${visibleItems.length} 条命中`
              : `共 ${visibleItems.length} 条`}
          </span>
        </div>
      </div>

      <div
        className={dragging ? 'panel inbox-composer drag' : 'panel inbox-composer'}
        onDragEnter={(event) => {
          event.preventDefault()
          dragDepth.current++
          setDragging(true)
        }}
        onDragLeave={(event) => {
          event.preventDefault()
          dragDepth.current--
          if (dragDepth.current <= 0) setDragging(false)
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={onDrop}
      >
        <div>
          <div className="inbox-composer-title">存点东西</div>
          <div className="inbox-composer-sub">
            粘贴链接、拖入文件，或者写一段文字。存下来，之后慢慢读。
          </div>
        </div>

        <TextArea
          className="inbox-input"
          value={draft}
          onChange={setDraft}
          placeholder="https://… · 或者把文章、笔记、会议记录贴在这里"
          minHeight={64}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void saveDraft()
            } else if (event.key === 'Enter' && !event.shiftKey && isUrl) {
              event.preventDefault()
              void saveDraft()
            }
          }}
        />

        <div className="inbox-composer-actions">
          <button
            className="btn btn-primary btn-small"
            disabled={!draft.trim() || ingesting}
            onClick={() => void saveDraft()}
          >
            {ingesting ? '存入中…' : '存下'}
          </button>
          <button className="btn btn-small btn-ghost" disabled={!draft.trim()} onClick={askDraft}>
            用这段提问
          </button>
          <span className="inbox-divider" />
          <button className="btn btn-small btn-ghost" onClick={() => void pickFiles()}>
            选择文件
          </button>
          <button className="btn btn-small btn-ghost" onClick={() => void pickFolder()}>
            选择文件夹
          </button>
          <button className="btn btn-small btn-ghost" onClick={() => void pasteClipboard()}>
            从剪贴板
          </button>
          <span className="hint inbox-shortcut">
            {isUrl ? '回车存入链接' : '⌘ + Enter 存入'}
          </span>
        </div>

        {notice && <div className="inbox-notice">{notice}</div>}
        {error && <div className="error">{error}</div>}
        {jobState?.progress && <Progress event={jobState.progress} />}
      </div>

      <JobPanel state={jobState} />

      <div className="inbox-toolbar">
        <TextField
          className="inbox-search"
          value={query}
          onChange={setQuery}
          placeholder="搜索标题、正文里的关键词…"
        />
        <Select
          className="inbox-filter"
          value={status}
          options={STATUS_OPTIONS}
          onChange={(value) => setStatus(value as StatusFilter)}
        />
      </div>

      {visibleItems.length === 0 ? (
        <div className="panel inbox-empty">
          <div className="inbox-empty-title">{emptyMessage}</div>
          {!query.trim() && status === 'all' && (
            <>
              <div className="inbox-empty-sub">链接、PDF、视频、截图都可以，一次拖很多个也行。</div>
              <button className="btn btn-small" onClick={onOpenSettings}>
                配置模型与采集
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="inbox-list">
          {visibleItems.map((item) => {
            const digestLine =
              (query.trim() ? item.snippet : '') ||
              (item.digest?.tldr ? firstSentence(item.digest.tldr) : '') ||
              (item.summaryZh ? firstSentence(item.summaryZh) : '') ||
              (item.summary ? firstSentence(item.summary) : '') ||
              item.snippet ||
              (item.status === 'processing'
                ? '正在后台消化…'
                : item.status === 'failed'
                  ? item.statusError ?? '处理失败，点开可以重试'
                  : item.status === 'raw'
                    ? '还没生成导读，点开可以重试'
                    : '')
            const checked = selected.has(item.id)
            return (
              <div
                className={checked ? 'inbox-row selected' : 'inbox-row'}
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={() => onOpenItem(item.id, item.matchPassageId)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onOpenItem(item.id, item.matchPassageId)
                  }
                }}
              >
                <button
                  type="button"
                  className={checked ? 'inbox-check on' : 'inbox-check'}
                  aria-label={checked ? '取消选择' : '选择'}
                  aria-checked={checked}
                  role="checkbox"
                  onClick={(event) => {
                    event.stopPropagation()
                    toggleSelected(item.id)
                  }}
                >
                  ✓
                </button>

                <div className="inbox-row-body">
                  <div className="inbox-row-top">
                    <span className="inbox-kind">{KIND_LABELS[item.kind] ?? item.kind}</span>
                    <span className="inbox-row-title">
                      <span title={item.titleZh ? item.title ?? undefined : undefined}>
                        <Highlight text={displayTitle(item)} query={query} />
                      </span>
                    </span>
                    {query.trim() && item.matchKind === 'semantic' && (
                      <span className="match-badge">语义</span>
                    )}
                    {item.unread && <span className="inbox-unread" title="未读" />}
                    <span className={`inbox-status status-${item.status}`}>
                      {STATUS_LABELS[item.status]}
                    </span>
                    <span className="inbox-time">{relativeTime(item.fetchedAt)}</span>
                  </div>
                  {digestLine && (
                    <div className="inbox-row-digest">
                      <Highlight text={digestLine} query={query} />
                    </div>
                  )}
                  {query.trim() && item.matches && item.matches.length > 1 && (
                    <div className="inbox-hit-count">{item.matches.length} 处命中</div>
                  )}
                  {item.status === 'failed' && item.statusError && (
                    <div className="inbox-row-error">{item.statusError}</div>
                  )}
                </div>

                {item.status === 'failed' && (
                  <button
                    className="btn btn-small inbox-row-retry"
                    onClick={(event) => {
                      event.stopPropagation()
                      void retry(item.id)
                    }}
                  >
                    重试
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {selectedCount >= 2 && (
        <div className="compare-bar">
          <span className="compare-count">已选 {selectedCount} 条</span>
          <button
            className="btn btn-small"
            onClick={() => {
              const ids = visibleItems.filter((item) => selected.has(item.id)).map((item) => item.id)
              if (ids.length >= 2) onAskWrite(ids)
            }}
          >
            写成文章
          </button>
          <button
            className="btn btn-small btn-primary"
            onClick={() => void compareSelected()}
          >
            对比
          </button>
          {confirmDeleteSelected ? (
            <span className="inline-confirm">
              <span>把选中的 {selectedCount} 条从脉络里移走？原文会保留 30 天。</span>
              <button
                className="btn btn-small btn-danger"
                disabled={deletingSelected}
                onClick={() => void deleteSelected()}
              >
                {deletingSelected ? '移走中…' : '先移走'}
              </button>
              <button
                className="btn btn-small"
                onClick={() => setConfirmDeleteSelected(false)}
              >
                取消
              </button>
            </span>
          ) : (
            <button
              className="btn btn-small btn-ghost"
              onClick={() => setConfirmDeleteSelected(true)}
            >
              移走
            </button>
          )}
          <button
            className="btn btn-small btn-ghost"
            onClick={() => {
              setSelected(new Set())
              setConfirmDeleteSelected(false)
            }}
          >
            取消
          </button>
        </div>
      )}

      <TrashSection onRestore={() => setLoadTick((value) => value + 1)} />
    </div>
  )
}

function TrashSection({ onRestore }: { onRestore: () => void }) {
  const [items, setItems] = useState<
    Array<{ id: string; title: string | null; removedAt: number }>
  >([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void window.kg
      .deletedList()
      .then(setItems)
      .catch(() => {})
  }, [])

  if (items.length === 0) return null

  async function refresh() {
    setItems(await window.kg.deletedList())
  }

  return (
    <div className="panel trash-panel">
      <button className="trash-head" onClick={() => setOpen((v) => !v)}>
        <span>最近移走</span>
        <span className="hint">原文保留 30 天，随时可以拿回来</span>
      </button>
      {open && (
        <div className="trash-list">
          {items.map((item) => (
            <div className="trash-row" key={item.id}>
              <span className="trash-title">{item.title ?? '未命名'}</span>
              <button
                className="btn btn-small"
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  void window.kg.restoreDeleted(item.id).then(async () => {
                    await refresh()
                    onRestore()
                    setBusy(false)
                  })
                }}
              >
                拿回来
              </button>
              <button
                className="btn btn-small btn-ghost"
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  void window.kg.purgeDeleted(item.id).then(async () => {
                    await refresh()
                    setBusy(false)
                  })
                }}
              >
                彻底删除
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function JobPanel({ state }: { state: IngestJobState | null }) {
  if (!state) return null
  const hasJobs = state.running || state.pending.length > 0 || state.finished.length > 0
  if (!hasJobs) return null

  return (
    <div className="panel job-panel">
      <div className="job-head">
        <h3>后台任务</h3>
        <span className="hint">
          {state.running ? '处理中，可以继续存' : '空闲'}
          {state.pending.length > 0 ? ` · ${state.pending.length} 个排队` : ''}
        </span>
      </div>

      {state.running && (
        <div className="job-row running">
          <span className="job-dot" />
          <span className="job-label">{state.running.label}</span>
          <span className="job-meta">{state.running.message ?? '处理中…'}</span>
        </div>
      )}

      {state.pending.map((job) => (
        <div className="job-row" key={job.id}>
          <span className="job-dot pending" />
          <span className="job-label">{job.label}</span>
          <span className="job-meta">排队中</span>
        </div>
      ))}

      {state.finished.slice(0, 5).map((job) => (
        <div className="job-row" key={job.id}>
          <span className={job.status === 'failed' ? 'job-dot failed' : 'job-dot done'} />
          <span className="job-label">{job.label}</span>
          <span className={job.status === 'failed' ? 'job-meta error-text' : 'job-meta'}>
            {job.status === 'failed' ? job.error ?? '失败' : '完成'}
          </span>
        </div>
      ))}
    </div>
  )
}


function displayTitle(item: InboxItem): string {
  const translated = item.titleZh?.trim()
  if (translated) return translated
  const title = item.title?.trim()
  if (title) return title
  if (item.kind === 'text') return '未命名的文字'
  return item.uri
}

function firstSentence(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  const index = normalized.search(/[。！？!?]/)
  return index >= 0 ? normalized.slice(0, index + 1) : normalized
}


