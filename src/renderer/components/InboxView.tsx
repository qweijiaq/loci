import { Feedback } from './Feedback.js'
import { Preview } from './Preview.js'
import { Skeleton } from '../workspace.js'
import { Icon } from './Icon.js'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { AskScope, InboxItem, SourceKind, SourceStatus } from '../../shared/models.js'
import type { IngestInput, IngestJobState } from '../../shared/protocol.js'
import { Select, TextArea, TextField } from './controls.js'
import { Progress } from './ui.js'
import {
  Highlight,
  KIND_LABELS,
  STATUS_LABELS,
  fullDateTime,
  middleEllipsis,
  readError,
  relativeTime,
} from '../lib.js'

const STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'raw', label: '只有原文' },
  { value: 'processing', label: '整理中' },
  { value: 'ready', label: '可读' },
  { value: 'failed', label: '还没整理好' },
]



type StatusFilter = 'all' | SourceStatus
const defaults = { kind: '', opened: '', days: '', origin: '' }
const session = {
  query: '', filters: defaults, status: 'all' as StatusFilter, selected: new Set<string>(),
  draft: '', pages: 1, expanded: false,
}
const pageSize = 100

export function InboxView({
  capture, onCaptured, onRemoved,
  onOpenItem,
  onOpenSettings,
  onAsk,
  onAskCompare,
  onAskWrite,
  onChanged,
  refreshKey,
  totalSources,
  modeSwitch,
}: {
  capture: number
  onCaptured: () => void
  onRemoved: (ids: string[]) => void
  onOpenItem: (id: string, passageId?: string) => void
  onOpenSettings: () => void
  onAsk: (question: string, scope?: AskScope) => void
  onAskCompare: (ids: string[]) => void
  onAskWrite: (ids: string[]) => void
  onChanged?: () => void
  refreshKey: number
  totalSources?: number
  modeSwitch?: ReactNode
}) {
  const [draft, setDraft] = useState(session.draft)
  const [query, setQuery] = useState(session.query)
  const [status, setStatus] = useState<StatusFilter>(session.status)
  const [items, setItems] = useState<InboxItem[]>([])
  const [selected, setSelected] = useState(session.selected)
  const [filters, setFilters] = useState(session.filters)
  const filtered = status !== 'all' || Object.values(filters).some(Boolean)
  const [showFilters, setShowFilters] = useState(filtered)
  const [layout, setLayout] = useState(() => localStorage.getItem('kg.layout') || '舒适')
  const [preview, setPreview] = useState<InboxItem>()
  const [expanded, setExpanded] = useState(session.expanded || !!capture || totalSources === 0)
  const [pages, setPages] = useState(session.pages)
  const [loading, setLoading] = useState(true)
  const [totalHits,setTotalHits]=useState(0)
  const [more, setMore] = useState(false)
  const composer = useRef<HTMLDivElement>(null)
  function compose() {
    setExpanded(true)
    requestAnimationFrame(() => composer.current?.querySelector('textarea')?.focus())
  }
  useEffect(() => {
    if (capture) { compose(); onCaptured() }
  }, [capture, onCaptured])
  useEffect(() => {
    Object.assign(session, { filters, status, query, selected, draft, expanded, pages })
    localStorage.setItem('kg.layout', layout)
  }, [filters, status, query, selected, draft, expanded, pages, layout])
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
  const requestKey = JSON.stringify([query, filters, status, refreshKey, loadTick])
  const previous = useRef({ key: '', pages: 0 })

  useEffect(() => {
    let cancelled = false
    const trimmed = query.trim()
    const append = requestKey === previous.current.key && pages === previous.current.pages + 1
    setLoading(true)
    setConfirmDeleteSelected(false)
    const timer = setTimeout(async () => {
      try {
        const origin = filters.origin.trim().toLowerCase()
        const since = filters.days ? Date.now() - Number(filters.days) * 86400000 : 0
        const found: InboxItem[] = []
        for (let i = append ? pages - 1 : 0; i < pages; i++) {
          const page = await window.kg.work('search', {
            query: trimmed, status: status === 'all' ? undefined : status, kind: filters.kind, since, origin,
            opened: filters.opened === 'yes' || filters.opened === 'no' ? filters.opened : undefined,
            limit: pageSize, offset: i * pageSize,
          })
          if (cancelled) return
          found.push(...page.items)
          if(page.items.length || !i) setTotalHits(page.total)
          setMore(page.total > (i+1)*pageSize)
          if(page.total <= (i+1)*pageSize) break
        }
        if (cancelled) return
        previous.current = { key: requestKey, pages }
        setItems(old => append ? [...new Map([...old, ...found].map(i => [i.id, i])).values()] : found)
        setError('')
      } catch (err) {
        if (!cancelled) setError(readError(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, trimmed || filters.origin ? 180 : 0)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [requestKey, query, status, filters, pages])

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
    if (loading) return
    setSelected((current) => {
      const ids = new Set(items.map((item) => item.id))
      const next = new Set([...current].filter((id) => ids.has(id)))
      return next.size === current.size ? current : next
    })
  }, [items, loading])

  async function runIngest(input: IngestInput, message: string): Promise<boolean> {
    setError('')
    setNotice('')
    setIngesting(true)
    try {
      await window.kg.ingest(input)
      setNotice(message)
      setExpanded(false)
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
      const removed: string[] = []
      try {
        for (const {id} of visibleItems.filter(i => selected.has(i.id))) {
          if (!(await window.kg.deleteResource(id)).ok) throw new Error('无法移走该资料')
          removed.push(id)
        }
      } finally {
        if (removed.length) onRemoved(removed)
        setLoadTick(v => v + 1)
      }
      setSelected(new Set())
      setConfirmDeleteSelected(false)
      onChanged?.()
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
    : !filtered
      ? '资料库还是空的。粘贴链接、拖入文件，或直接写点什么。'
      : '这个状态下还没有内容。'

  return (
    <div className="main-inner library-desk">
      {preview && <Preview item={preview} close={() => setPreview(undefined)} open={onOpenItem} />}
      <div className="page-head">
        <div>
          <h1 className="page-title">资料</h1>
          <div className="page-sub">收藏的文章、文件与摘录</div>
        </div>
        <div className="head-actions">
          {modeSwitch}
          <button className="btn btn-small btn-primary" aria-expanded={expanded}
            onClick={() => expanded ? setExpanded(false) : compose()}>{expanded ? '收起输入' : '添加资料'}</button>
          <span className="hint">
            {query.trim() || filtered
              ? `${totalHits} 条命中`
              : status === 'all'
                ? `共 ${totalSources ?? visibleItems.length} 条`
                : `已显示 ${visibleItems.length} 条`}
          </span>
        </div>
      </div>

      <div
        ref={composer} hidden={!expanded}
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
          <div className="inbox-composer-title">添加资料</div>
          <div className="inbox-composer-sub">
            支持拖入文件或文件夹
          </div>
        </div>

        <TextArea
          className="inbox-input"
          value={draft}
          onChange={setDraft}
          placeholder="粘贴链接，或在这里写下正文…"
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
            {ingesting ? '存入中…' : isUrl ? '抓取并存下' : '存下'}
          </button>
          {!isUrl && (
            <button className="btn btn-small btn-ghost" disabled={!draft.trim()} onClick={askDraft}>
              用这段提问
            </button>
          )}
          <span className="inbox-divider" />
          <button className="btn btn-small btn-ghost" onClick={() => void pickFiles()}>
            <Icon name="file" />选择文件
          </button>
          <button className="btn btn-small btn-ghost" onClick={() => void pickFolder()}>
            <Icon name="folder" />选择文件夹
          </button>
          <button className="btn btn-small btn-ghost" onClick={() => void pasteClipboard()}>
            <Icon name="paste" />从剪贴板
          </button>
          <span className="hint inbox-shortcut">
            {isUrl ? '回车存入链接' : '⌘ + Enter 存入'}
          </span>
        </div>

      </div>
      <Feedback message={notice} />
      {error && <div className="error">{error}</div>}
      {jobState?.progress && <Progress event={jobState.progress} />}

      <JobPanel state={jobState} />

      <div className="inbox-toolbar">
        <TextField
          className="inbox-search"
          value={query}
          onChange={v => { setQuery(v); setPages(1) }}
          placeholder="搜索标题、正文里的关键词…"
        />
        <button className="btn btn-small" aria-expanded={showFilters} onClick={() => setShowFilters(v => !v)}>
          <Icon name="settings" />筛选{filtered ? ' · 已应用' : ''}
        </button>
        <div role="group" aria-label="资料布局" className="segmented">
          {['紧凑', '舒适', '卡片'].map(name => <button key={name} aria-pressed={layout === name}
            className={layout === name ? 'active' : ''} onClick={() => setLayout(name)}>{name}</button>)}
        </div>
      </div>
      {showFilters && <div className="filter-grid">
        <Select placeholder="处理状态" value={status} options={STATUS_OPTIONS}
          onChange={v => { setPages(1); setStatus(v as StatusFilter) }} />
        <Select placeholder="资料类型" value={filters.kind}
          options={[{value:'',label:'所有类型'}, ...Object.entries(KIND_LABELS).map(([value,label]) => ({value,label}))]}
          onChange={kind => { setPages(1); setFilters({...filters,kind}) }} />
        <Select placeholder="阅读状态" value={filters.opened}
          options={[{value:'',label:'阅读状态'}, {value:'no',label:'未打开'}, {value:'yes',label:'已打开'}]}
          onChange={opened => { setPages(1); setFilters({...filters,opened}) }} />
        <Select placeholder="收藏时间" value={filters.days}
          options={[{value:'',label:'全部时间'}, ...['1','7','30','90'].map(value => ({value,label:'近 '+value+' 天'}))]}
          onChange={days => { setPages(1); setFilters({...filters,days}) }} />
        <TextField placeholder="网站、路径或作者" value={filters.origin}
          onChange={origin => { setPages(1); setFilters({...filters,origin}) }} />
        <button className="btn btn-small btn-ghost" disabled={!filtered} onClick={() => {
          setPages(1); setStatus('all'); setFilters(defaults)
        }}>清除</button>
      </div>}

      {loading && !items.length ? <Skeleton /> : visibleItems.length === 0 ? (
        <div className="panel inbox-empty">
          <div className="inbox-empty-title">{emptyMessage}</div>
          {!query.trim() && !filtered && (
            <>
              <div className="inbox-empty-sub">链接、PDF、视频、截图都可以，一次拖很多个也行。</div>
              <button className="btn btn-small" onClick={onOpenSettings}>
                连接 AI 模型与快捷存入
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="inbox-list" data-layout={layout} aria-busy={loading}>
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
                  if (event.target !== event.currentTarget) return
                  if (event.key === ' ') {
                    event.preventDefault()
                    setPreview(item)
                  } else if (event.key === 'Enter') {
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
                  <Icon name="check" size={14} />
                </button>

                <div className="inbox-row-body">
                  <div className="inbox-row-top">
                    <span className="inbox-kind">{KIND_LABELS[item.kind] ?? item.kind}</span>
                    <span className="inbox-row-title">
                      <span data-tip={item.titleZh ? item.title ?? undefined : !item.title ? item.uri : undefined}>
                        <Highlight text={displayTitle(item)} query={query} />
                      </span>
                    </span>
                    {query.trim() && item.matchKind === 'semantic' && (
                      <span className="match-badge">语义</span>
                    )}
                    {item.unread && <span className="inbox-unread" data-tip="未读" />}
                    <span className={`inbox-status status-${item.status}`}>
                      {STATUS_LABELS[item.status]}
                    </span>
                    <span className="inbox-time" data-tip={fullDateTime(item.fetchedAt)}>
                      {relativeTime(item.fetchedAt)}
                    </span>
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

                <button className="btn btn-small btn-ghost peek-button" onClick={e => {
                  e.stopPropagation()
                  setPreview(item)
                }}>预览</button>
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
          {more && (
            <div className="inbox-load-more">
              <button className="btn btn-small" disabled={loading} onClick={() => setPages(value => value + 1)}>
                加载更多（已显示 {items.length} 条）
              </button>
            </div>
          )}
        </>
      )}

      {selectedCount >= 1 && (
        <div className="compare-bar">
          <span className="compare-count">已选 {selectedCount} 条</span>
          {!confirmDeleteSelected && <button className="btn btn-small btn-ghost" disabled={selectedCount === items.length}
            onClick={() => setSelected(new Set(items.map(i => i.id)))}>全选当前列表</button>}
          <button
            className="btn btn-small"
            disabled={selectedCount < 2}
            data-tip={selectedCount < 2 ? '至少选 2 篇才能写成文章' : undefined}
            onClick={() => {
              const ids = visibleItems.filter((item) => selected.has(item.id)).map((item) => item.id)
              if (ids.length >= 2) onAskWrite(ids)
            }}
          >
            写成文章
          </button>
          <button
            className="btn btn-small btn-primary"
            disabled={selectedCount < 2}
            data-tip={selectedCount < 2 ? '至少选 2 篇才能对比' : undefined}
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

      <TrashSection
        refreshKey={loadTick + refreshKey}
        onRestore={() => {
          setLoadTick((value) => value + 1)
          onChanged?.()
        }}
      />
    </div>
  )
}

function TrashSection({ refreshKey, onRestore }: { refreshKey: number; onRestore: () => void }) {
  const [items, setItems] = useState<
    Array<{ id: string; title: string | null; removedAt: number }>
  >([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmPurgeId, setConfirmPurgeId] = useState<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    void window.kg
      .deletedList()
      .then(setItems)
      .catch(() => {})
  }, [refreshKey])

  if (items.length === 0) return null

  async function refresh() {
    setItems(await window.kg.deletedList())
  }

  async function restore(id: string) {
    setBusy(true)
    setError('')
    try {
      await window.kg.restoreDeleted(id)
      await refresh()
      onRestore()
    } catch (err) {
      setError(readError(err))
    } finally {
      setBusy(false)
    }
  }

  async function purge(id: string) {
    setBusy(true)
    setError('')
    try {
      await window.kg.purgeDeleted(id)
      await refresh()
      setConfirmPurgeId(null)
    } catch (err) {
      setError(readError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel trash-panel">
      <button className="trash-head" onClick={() => setOpen((v) => !v)}>
        <span>最近移走</span>
        <span className="hint">原文保留 30 天，随时可以拿回来</span>
      </button>
      {open && (
        <div className="trash-list">
          {error && <div className="error">{error}</div>}
          {items.map((item) => (
            <div className="trash-row" key={item.id}>
              <span className="trash-title">{item.title ?? '未命名'}</span>
              <button
                className="btn btn-small"
                disabled={busy}
                onClick={() => void restore(item.id)}
              >
                拿回来
              </button>
              {confirmPurgeId === item.id ? (
                <span className="inline-confirm">
                  <span>彻底删除后无法恢复，确定？</span>
                  <button
                    className="btn btn-small btn-danger"
                    disabled={busy}
                    onClick={() => void purge(item.id)}
                  >
                    确认彻底删除
                  </button>
                  <button className="btn btn-small" onClick={() => setConfirmPurgeId(null)}>
                    取消
                  </button>
                </span>
              ) : (
                <button
                  className="btn btn-small btn-ghost"
                  disabled={busy}
                  onClick={() => setConfirmPurgeId(item.id)}
                >
                  彻底删除
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function JobPanel({ state }: { state: IngestJobState | null }) {
  const [issue,setIssue]=useState('')
  const [showAll,setShowAll]=useState(false)
  const [confirmCancel,setConfirmCancel]=useState(false)
  function control(action:import('../../shared/desk.js').TaskAction,id?:string){
    setIssue('')
    void window.kg.work('tasks',{action,id}).catch(e=>setIssue(readError(e)))
  }
  const [collapsed, setCollapsed] = useState(false)
  const lastRunningId = useRef<string | undefined>(undefined)

  useEffect(() => {
    // 有新任务开始跑时自动展开，避免用户收起后错过进度
    const runningId = state?.running?.id
    if (runningId && runningId !== lastRunningId.current) setCollapsed(false)
    lastRunningId.current = runningId
  }, [state?.running?.id])

  if (!state) return null
  const hasJobs = state.running || state.pending.length > 0 || state.finished.length > 0
  if (!hasJobs && !state.paused) return null
  const idle = !state.running && state.pending.length === 0

  if (collapsed) {
    return (
      <div className="panel job-panel">
        <div className="job-head">
          <h3>后台任务</h3>
          <button className="btn btn-small btn-ghost" onClick={() => setCollapsed(false)}>
            展开
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="panel job-panel">
      <div className="job-head">
        <h3>后台任务</h3>
        <span className="hint">
          {state.paused ? '已暂停后续任务' : state.running ? '处理中，可以继续存' : '空闲'}
          {state.pending.length > 0 ? ` · ${state.pending.length} 个排队` : ''}
        </span>
        <div className="desk-flex job-actions">
          <button className="btn btn-small" onClick={() => control(state.paused ? 'resume' : 'pause')}>
            {state.paused ? '继续队列' : '暂停队列'}
          </button>
          {state.finished.some((j) => j.persistent && j.status === 'failed') && (
            <button className="btn btn-small" onClick={() => control('retryAll')}>
              重试全部失败项
            </button>
          )}
          {state.pending.some((j) => j.persistent) && (
            <button
              className="btn btn-small btn-ghost"
              onClick={() => {
                if (confirmCancel) control('cancelPending')
                setConfirmCancel(!confirmCancel)
              }}
            >
              {confirmCancel ? '确认取消全部待采集资料' : '取消排队'}
            </button>
          )}
          {confirmCancel && (
            <button className="btn btn-small" onClick={() => setConfirmCancel(false)}>
              保留
            </button>
          )}
          {state.finished.length > 5 && (
            <button className="btn btn-small btn-ghost" onClick={() => setShowAll(!showAll)}>
              {showAll ? '仅最近五项' : '全部记录'}
            </button>
          )}
          {idle && (
            <button className="btn btn-small btn-ghost" onClick={() => setCollapsed(true)}>
              收起
            </button>
          )}
        </div>
      </div>
      {issue && <span role="alert">{issue}</span>}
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
          <span className="job-meta">{job.attempts ? '等待重试' : '排队中'}</span>
          {job.persistent && (
            <button className="btn btn-small btn-ghost" onClick={() => control('cancel', job.id)}>
              取消
            </button>
          )}
        </div>
      ))}

      {state.finished.slice(0, showAll ? undefined : 5).map((job) => (
        <div className="job-row" key={job.id}>
          <span className={job.status === 'failed' ? 'job-dot failed' : 'job-dot done'} />
          <span className="job-label">{job.label}</span>
          <span className={job.status === 'failed' ? 'job-meta error-text' : 'job-meta'}>
            {job.status === 'failed' ? (job.error ?? '失败') : '完成'}
          </span>
          {job.persistent && job.status === 'failed' && (
            <>
              <button className="btn btn-small" onClick={() => control('retry', job.id)}>
                重试
              </button>
              <button className="btn btn-small btn-ghost" onClick={() => control('cancel', job.id)}>
                忽略
              </button>
            </>
          )}
          {job.status === 'failed' && job.quota ? (
            <span className="job-quota hint">
              {job.quota.message}
              {job.quota.suggestion ? ` · ${job.quota.suggestion}` : ''}
            </span>
          ) : job.status === 'failed' ? (
            <span className="job-quota hint">
              {job.error?.startsWith('文件不可用')
                ? '请检查原文件的位置，再重试。'
                : '网页抓取失败时，可用扩展收录或粘贴正文。'}
            </span>
          ) : null}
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
  return middleEllipsis(item.uri, 56)
}

function firstSentence(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  const index = normalized.search(/[。！？!?]/)
  return index >= 0 ? normalized.slice(0, index + 1) : normalized
}


