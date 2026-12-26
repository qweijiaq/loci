import { jobStatus, jobResult, useJobs } from '../activity.js'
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
  sourceLabel,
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
  const [totalHits, setTotalHits] = useState<number | null>(null)
  const [loadError, setLoadError] = useState('')
  const removeTrigger = useRef<HTMLButtonElement>(null)
  const cancelRemoval = useRef<HTMLButtonElement>(null)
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
  const jobState = useJobs()
  const [recentJob, setRecentJob] = useState('')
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
    setLoadError('')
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
          setTotalHits(page.total)
          setMore(page.total > (i+1)*pageSize)
          if(page.total <= (i+1)*pageSize) break
        }
        if (cancelled) return
        previous.current = { key: requestKey, pages }
        setItems(old => append ? [...new Map([...old, ...found].map(i => [i.id, i])).values()] : found)
      } catch (err) {
        if (!cancelled) setLoadError(readError(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, trimmed || filters.origin ? 180 : 0)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [requestKey, query, status, filters, pages])

  useEffect(() => {
    const latest = jobState?.finished[0]
    if (latest) {
      const stamp = latest.id + ':' + latest.finishedAt
      if (stamp !== lastFinishedId.current) {
        lastFinishedId.current = stamp
        setLoadTick(value => value + 1)
      }
    }
    if (!recentJob) return
    const job = jobStatus(recentJob, jobState)
    if (job === 'cancelled') {
      setNotice('已取消排队')
      setRecentJob('')
    } else if (job?.status === 'done' || job?.status === 'failed') {
      setNotice(job.status === 'done' ? jobResult(job) : '')
      setRecentJob('')
    } else if (job?.status === 'running') setNotice('')
  }, [jobState, recentJob])

  useEffect(() => {
    if (loading) return
    setSelected((current) => {
      const ids = new Set(items.map((item) => item.id))
      const next = new Set([...current].filter((id) => ids.has(id)))
      return next.size === current.size ? current : next
    })
  }, [items, loading])

  async function runIngest(input: IngestInput): Promise<boolean> {
    if (ingesting) return false
    setError('')
    setNotice('')
    setIngesting(true)
    try {
      const { jobId } = await window.kg.ingest(input)
      setRecentJob(jobId)
      setNotice('已加入采集队列')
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
    )
    if (ok) setDraft(current => current === draft ? '' : current)
  }

  function askDraft() {
    const value = draft.trim()
    if (!value) return
    setError('')
    onAsk(value)
  }

  async function pick(folder = false) {
    setError('')
    try {
      if (folder) {
        const path = await window.kg.pickFolder()
        if (path) await runIngest({ kind: 'folder', path })
      } else {
        const paths = await window.kg.pickFiles()
        if (paths.length) await runIngest({ kind: 'paths', paths })
      }
    } catch (err) { setError(readError(err)) }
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
    if (paths.length !== files.length) {
      setError('部分文件的路径无法读取，请重新选择文件后导入')
      return
    }
    void runIngest({ kind: 'paths', paths })
  }

  async function retry(id: string) {
    setError('')
    setNotice('')
    try {
      const { jobId } = await window.kg.retrySource(id)
      setRecentJob(jobId)
      setNotice('已重新加入处理队列')
    } catch (err) {
      setError(readError(err))
    }
  }

  useEffect(() => {
    if (confirmDeleteSelected) cancelRemoval.current?.focus({ preventScroll: true })
  }, [confirmDeleteSelected])

  function cancelDeleteSelected() {
    if (deletingSelected) return
    setConfirmDeleteSelected(false)
    requestAnimationFrame(() => removeTrigger.current?.focus({ preventScroll: true }))
  }

  function toggleSelected(id: string) {
    if (deletingSelected) return
    setConfirmDeleteSelected(false)
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function deleteSelected() {
    if (!confirmDeleteSelected || !selectedCount || deletingSelected || loading || loadError) return
    setDeletingSelected(true)
    setError('')
    const failed = new Set<string>()
    const removed: string[] = []
    for (const { id } of visibleItems.filter(item => selected.has(item.id))) {
      try {
        if ((await window.kg.deleteResource(id)).ok) removed.push(id)
        else failed.add(id)
      } catch { failed.add(id) }
    }
    if (removed.length) onRemoved(removed)
    if (failed.size) setError(`已移走 ${removed.length} 条，${failed.size} 条未移走，请检查资料状态后重试`)
    setSelected(failed)
    setConfirmDeleteSelected(false)
    setDeletingSelected(false)
    setLoadTick(value => value + 1)
    onChanged?.()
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
            {loadError ? '列表未更新' : loading ? '查询中…' : query.trim() || filtered
              ? `${totalHits ?? visibleItems.length} 条命中`
              : `共 ${totalHits ?? totalSources ?? visibleItems.length} 条`}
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
          disabled={ingesting}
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
            {ingesting ? '提交中…' : isUrl ? '抓取并存下' : '存下'}
          </button>
          {!isUrl && (
            <button className="btn btn-small btn-ghost" disabled={!draft.trim()} onClick={askDraft}>
              用这段提问
            </button>
          )}
          <span className="inbox-divider" />
          <button className="btn btn-small btn-ghost" disabled={ingesting} onClick={() => void pick()}>
            <Icon name="file" />选择文件
          </button>
          <button className="btn btn-small btn-ghost" disabled={ingesting} onClick={() => void pick(true)}>
            <Icon name="folder" />选择文件夹
          </button>
          <button className="btn btn-small btn-ghost" disabled={ingesting} onClick={() => void pasteClipboard()}>
            <Icon name="paste" />从剪贴板
          </button>
          <span className="hint inbox-shortcut">
            {isUrl ? '回车存入链接' : '⌘ + Enter 存入'}
          </span>
        </div>

      </div>
      <Feedback message={notice} />
      {error && <div className="error" role="alert">{error}</div>}
      {loadError && <div className="error" role="alert">{loadError}
        <button className="btn btn-small" onClick={() => setLoadTick(value => value + 1)}>重新加载</button>
      </div>}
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
                  disabled={deletingSelected}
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
                      <span data-tip={item.titleZh ? item.title ?? undefined : !item.title ? sourceLabel(item.uri) : undefined}>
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
        <div className="compare-bar" role="group" aria-label={confirmDeleteSelected ? '确认移走' : '批量操作'}
          data-confirming={confirmDeleteSelected || deletingSelected}
          onKeyDown={event => {
            if (event.key === 'Escape' && confirmDeleteSelected) {
              event.stopPropagation()
              cancelDeleteSelected()
            }
          }}>
          {confirmDeleteSelected || deletingSelected ? (
            <>
              <span className="compare-count" role="status">移走选中的 {selectedCount} 条资料？30 天内可恢复。</span>
              <button className="btn btn-small btn-danger" disabled={deletingSelected || loading || !!loadError}
                onClick={() => void deleteSelected()}>{deletingSelected ? '移走中…' : '先移走'}</button>
              <button ref={cancelRemoval} className="btn btn-small" disabled={deletingSelected}
                onClick={cancelDeleteSelected}>取消</button>
            </>
          ) : (
            <>
              <span className="compare-count" role="status">已选 {selectedCount} 条</span>
              <button className="btn btn-small btn-ghost" disabled={selectedCount === items.length || loading || !!loadError}
                onClick={() => setSelected(new Set(items.map(i => i.id)))}>全选当前列表</button>
              <button className="btn btn-small"
                disabled={selectedCount < 2 || loading || !!loadError}
                data-tip={selectedCount < 2 ? '至少选 2 篇才能写成文章' : undefined}
                onClick={() => {
                  const ids = visibleItems.filter(item => selected.has(item.id)).map(item => item.id)
                  if (ids.length >= 2) onAskWrite(ids)
                }}>写成文章</button>
              <button className="btn btn-small btn-primary"
                disabled={selectedCount < 2 || loading || !!loadError}
                data-tip={selectedCount < 2 ? '至少选 2 篇才能对比' : undefined}
                onClick={() => void compareSelected()}>对比</button>
              <button ref={removeTrigger} className="btn btn-small btn-ghost" disabled={loading || !!loadError}
                onClick={() => setConfirmDeleteSelected(true)}>移走</button>
              <button className="btn btn-small btn-ghost" onClick={() => setSelected(new Set())}>取消</button>
            </>
          )}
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
    let current = true
    void window.kg.deletedList()
      .then(list => { if (current) setItems(list) })
      .catch(err => { if (current) setError(readError(err)) })
    return () => { current = false }
  }, [refreshKey])

  if (!items.length && !error) return null

  async function refresh() {
    setItems(await window.kg.deletedList())
  }

  async function restore(id: string) {
    setBusy(true)
    setError('')
    try {
      const { ok } = await window.kg.restoreDeleted(id)
      if (!ok) setError('该资料已不在最近移走中，请检查资料库')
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
      const { ok } = await window.kg.purgeDeleted(id)
      if (!ok) setError('该资料已恢复或不存在，未执行删除')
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
      {error && <div className="error" role="alert">{error}
        <button className="btn btn-small" onClick={() => { setError(''); void refresh().catch(err => setError(readError(err))) }}>刷新</button>
      </div>}
      {!!items.length && <button className="trash-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>最近移走</span>
        <span className="hint">原文保留 30 天，随时可以拿回来</span>
      </button>}
      {open && (
        <div className="trash-list">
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
  const [limit, setLimit] = useState(6)
  const [finishedLimit, setFinishedLimit] = useState(20)
  const [confirmCancel,setConfirmCancel]=useState(false)
  const pendingIds = confirmCancel ? state?.pending.map(job => job.id).join() : undefined
  const confirmed = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (confirmCancel && pendingIds !== confirmed.current) setConfirmCancel(false)
  }, [confirmCancel, pendingIds])
  useEffect(() => { if (!state?.pending.length) setLimit(6) }, [state?.pending.length])
  const [busy, setBusy] = useState(false)
  async function control(action: import('../../shared/desk.js').TaskAction, id?: string) {
    if (busy) return
    setBusy(true)
    setIssue('')
    try {
      const { skipped } = await window.kg.work('tasks', { action, id })
      if (skipped) setIssue(`有 ${skipped} 条任务记录无法重试，请重新导入`)
    } catch (err) { setIssue(readError(err)) }
    finally { setBusy(false) }
  }
  const [collapsed, setCollapsed] = useState<boolean>()
  const hasWork = Boolean(state?.running || state?.pending.length)

  // A queue of files is one batch. Expanding on every new file would move the list under the pointer.
  useEffect(() => {
    if (hasWork) setCollapsed(false)
  }, [hasWork])

  if (!state) return null
  const hasJobs = state.running || state.pending.length > 0 || state.finished.length > 0
  if (!hasJobs && !state.paused && !issue) return null

  const failures = state.finished.filter(job => job.status === 'failed').length
  const idle = !hasWork && !state.paused
  if (collapsed ?? (idle && !failures && !issue)) {
    return (
      <div className="panel job-panel" tabIndex={-1}
        onFocus={event => { if (event.target === event.currentTarget) setCollapsed(false) }}>
        <div className="job-head">
          <h3>后台任务</h3>
          <span className="hint">{state.running ? '处理中' : state.paused ? '队列已暂停' : failures ? '处理结束' : '已完成'}
            {state.pending.length ? `，${state.pending.length} 项排队` : ''}
            {failures ? `，${failures} 项失败` : ''}</span>
          <button disabled={busy} className="btn btn-small btn-ghost" onClick={() => setCollapsed(false)}>
            展开
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="panel job-panel" tabIndex={-1}>
      <div className="job-head">
        <h3>后台任务</h3>
        <span className="hint">
          {state.paused ? '已暂停后续任务' : state.running ? '处理中，可以继续存' : '空闲'}
          {state.pending.length > 0 ? ` · ${state.pending.length} 个排队` : ''}
        </span>
        <div className="desk-flex job-actions">
          <button disabled={busy} className="btn btn-small" onClick={() => control(state.paused ? 'resume' : 'pause')}>
            {state.paused ? '继续队列' : '暂停队列'}
          </button>
          {state.finished.some((j) => j.persistent && j.status === 'failed') && (
            <button disabled={busy} className="btn btn-small" onClick={() => control('retryAll')}>
              重试全部失败项
            </button>
          )}
          {state.pending.length > 0 && (
            <button
              disabled={busy}
              className="btn btn-small btn-ghost"
              onClick={() => {
                if (confirmCancel) {
                  if (pendingIds !== confirmed.current) setIssue('队列已变化，请重新确认')
                  else void control('cancelPending')
                } else confirmed.current = state.pending.map(job => job.id).join()
                setConfirmCancel(!confirmCancel)
              }}
            >
              {confirmCancel ? '确认取消全部待采集资料' : '取消排队'}
            </button>
          )}
          {confirmCancel && (
            <button disabled={busy} className="btn btn-small" onClick={() => setConfirmCancel(false)}>
              保留
            </button>
          )}
          {state.finished.length > 5 && (
            <button disabled={busy} className="btn btn-small btn-ghost" onClick={() => setShowAll(!showAll)}>
              {showAll ? '仅最近五项' : '全部记录'}
            </button>
          )}
          <button disabled={busy} className="btn btn-small btn-ghost" onClick={() => setCollapsed(true)}>
            收起
          </button>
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

      {state.pending.slice(0,limit).map((job) => (
        <div className="job-row" key={job.id}>
          <span className="job-dot pending" />
          <span className="job-label">{job.label}</span>
          <span className="job-meta">{job.attempts ? '等待重试' : '排队中'}</span>
          <button disabled={busy} className="btn btn-small btn-ghost" onClick={() => control('cancel', job.id)}>
            取消
          </button>
        </div>
      ))}

      {state.pending.length > limit && <button className="btn btn-ghost btn-small"
        onClick={() => setLimit(value => value+20)}>查看更多排队任务（剩余 {state.pending.length-limit} 项）</button>}
      {limit > 6 && <button className="btn btn-ghost btn-small" onClick={() => setLimit(6)}>仅显示前六项</button>}
      {state.finished.slice(0, showAll ? finishedLimit : 5).map((job) => (
        <div className="job-row" key={job.id}>
          <span className={job.status === 'failed' ? 'job-dot failed' : 'job-dot done'} />
          <span className="job-label">{job.label}</span>
          <span className={job.status === 'failed' ? 'job-meta error-text' : 'job-meta'}>
            {jobResult(job)}
          </span>
          {job.persistent && job.status === 'failed' && (
            <>
              <button disabled={busy} className="btn btn-small" onClick={() => control('retry', job.id)}>
                重试
              </button>
              <button disabled={busy} className="btn btn-small btn-ghost" onClick={() => control('cancel', job.id)}>
                忽略
              </button>
            </>
          )}
          {job.status === 'failed' && job.quota ? (
            <span className="job-quota hint">
              {job.quota.message}
              {job.quota.suggestion ? ` · ${job.quota.suggestion}` : ''}
            </span>
          ) : job.status === 'failed' && !job.error?.startsWith('平台拒绝请求') ? (
            <span className="job-quota hint">
              {job.error?.startsWith('文件不可用')
                ? '请检查原文件的位置，再重试。'
                : '网页抓取失败时，可用扩展收录或粘贴正文。'}
            </span>
          ) : null}
        </div>
      ))}
      {showAll && state.finished.length > finishedLimit && <button className="btn btn-ghost btn-small"
        onClick={() => setFinishedLimit(value => value+20)}>查看更多任务记录</button>}
    </div>
  )
}


function displayTitle(item: InboxItem): string {
  const translated = item.titleZh?.trim()
  if (translated) return translated
  const title = item.title?.trim()
  if (title) return title
  if (item.kind === 'text') return '未命名的文字'
  return middleEllipsis(sourceLabel(item.uri), 56)
}

function firstSentence(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  const index = normalized.search(/[。！？!?]/)
  return index >= 0 ? normalized.slice(0, index + 1) : normalized
}


