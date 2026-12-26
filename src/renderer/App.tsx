import { lazy, Suspense, useCallback, useEffect, useState } from 'react'

import type { RepairReport } from '../shared/desk.js'
import type { AskScope } from '../shared/models.js'
import type { PublicSettings } from '../shared/protocol.js'
import { ActivityCenter } from './components/ActivityCenter.js'
import { GlobalSearch } from './components/GlobalSearch.js'
import { Icon, type IconName } from './components/Icon.js'
import { ItemView } from './components/ItemView.js'
import { LibraryView, type LibraryMode } from './components/LibraryView.js'
import { Onboarding } from './components/Onboarding.js'
import { ThreadsView } from './components/ThreadsView.js'
import { DeskView, type DeskMode } from './components/DeskView.js'
import { TodayView } from './components/TodayView.js'
import { Tooltip, SidebarGrip, UndoRemoval, usePosition, Skeleton } from './workspace.js'
import { applyTheme } from './theme.js'

const WeeklyView = lazy(() => import('./components/WeeklyView.js').then(module => ({ default: module.WeeklyView })))
const WriteView = lazy(() => import('./components/WriteView.js').then(module => ({ default: module.WriteView })))
const AnswerView = lazy(() => import('./components/AnswerView.js').then(module => ({ default: module.AnswerView })))
const SettingsView = lazy(async () => {
  const { SettingsView } = await import('./components/SettingsView.js')
  return { default: SettingsView }
})

type Tab = 'desk' | 'today' | 'library' | 'settings'

type AnswerOrigin = 'today' | 'library' | 'item' | 'threads'

type View =
  | { kind: 'item'; id: string; passageId?: string; reading?: boolean }
  | { kind: 'write'; sourceIds: string[]; topic?: string; brief?: boolean }
  | { kind: 'weekly' }
  | { kind: 'threads'; focusId?: string }
  | {
      kind: 'answer'
      question: string
      scope?: AskScope
      compareIds?: string[]
      writeIds?: string[]
      origin: AnswerOrigin
      autoResearch?: boolean
    }

const TABS: Tab[] = ['desk','today', 'library', 'settings']

/** 与 src/core/query/ask.ts 的 compareSources 保持一致。 */
const COMPARE_QUESTION = '请对比这些资料：共同点、关键分歧、各自结论、哪篇更值得读。'

export function App({ initialRepair }: { initialRepair: RepairReport | null }) {
  const [deskMode,setDeskMode] = useState<DeskMode>('专题')
  useEffect(()=>{
    for (const key of Object.keys(localStorage).filter(key=>key.startsWith('kg.writeDraft:'))) {
      const value=localStorage.getItem(key)
      if (value) void window.kg.work('putDraft',{key,value,migrate:true}).then(()=>{
        if(localStorage.getItem(key)===value)localStorage.removeItem(key)
      }).catch(()=>{ /* 原始副本保留到下次启动 */ })
    }
  },[])
  const [tab, setTab] = useState<Tab>(() => {
    const saved = localStorage.getItem('kg.tab')
    if (saved === 'inbox' || saved === 'threads' || saved === 'create') return 'today'
    if (saved === 'discovery' || saved === 'topics' || saved === 'notes') return 'library'
    return TABS.includes(saved as Tab) ? (saved as Tab) : 'today'
  })
  // 视图采用返回栈：无论从哪一层进入子页面，返回都能精确回到上一层
  const [viewStack, setViewStack] = useState<View[]>([])
  const view = viewStack[viewStack.length - 1] ?? null
  const pushView = useCallback((next: View) => {
    setViewStack((stack) => [...stack.slice(-9), next])
  }, [])
  const replaceView = useCallback((next: View) => {
    setViewStack((stack) => (stack.length === 0 ? [next] : [...stack.slice(0, -1), next]))
  }, [])
  const popView = useCallback(() => setViewStack((stack) => stack.slice(0, -1)), [])
  const resetViews = useCallback(() => setViewStack([]), [])
  const [sourceCount, setSourceCount] = useState(0)
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [searchOpen, setSearchOpen] = useState(false)
  const [libraryMode, setLibraryMode] = useState<LibraryMode>('list')
  const [noteFocus, setNoteFocus] = useState<{ id?: string; edit?: boolean } | null>(null)
  const [showOnboarding, setShowOnboarding] = useState(false)

  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('kg.rail') === '1')
  const [width, setWidth] = useState(() => Math.max(200, Math.min(320, Number(localStorage.getItem('kg.width')) || 224)))
  const [removed, setRemoved] = useState<string[]>([])
  const [capture, setCapture] = useState(0)
  const [dragging, setDragging] = useState(false)
  const mainRef = usePosition(view ? view.kind + (view.kind === 'item' ? view.id : viewStack.length)
    : tab === 'library' ? libraryMode : tab)
  const toggleRail = useCallback(() => setCollapsed(v => !v), [])
  useEffect(() => {
    localStorage.setItem('kg.rail', collapsed ? '1' : '0')
    localStorage.setItem('kg.width', String(width))
  }, [collapsed, width])

  const refresh = useCallback(async () => {
    try {
      const health = await window.kg.health()
      setSettings(health.settings)
      setSourceCount(health.stats.sources)
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    localStorage.setItem('kg.tab', tab)
  }, [tab])

  useEffect(() => {
    if (!settings) return
    if (sourceCount > 0) {
      localStorage.setItem('kg.onboarded', '1')
      return
    }
    if (!localStorage.getItem('kg.onboarded')) setShowOnboarding(true)
  }, [settings, sourceCount])

  useEffect(() => {
    const mode = settings?.theme ?? 'system'
    applyTheme(mode)
    if (mode !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = () => applyTheme('system')
    media.addEventListener('change', handler)
    return () => media.removeEventListener('change', handler)
  }, [settings?.theme])

  const onChanged = useCallback(() => {
    setRefreshKey((key) => key + 1)
    void refresh()
  }, [refresh])

  const openItem = useCallback((id: string, passageId?: string) => {
    pushView({ kind: 'item', id, passageId })
  }, [pushView])

  const startReading = useCallback((id: string) => {
    pushView({ kind: 'item', id, reading: true })
  }, [pushView])

  const ask = useCallback(
    (question: string, scope?: AskScope, options?: { autoResearch?: boolean }) => {
      const origin: AnswerOrigin =
        view?.kind === 'item'
          ? 'item'
          : view?.kind === 'threads'
            ? 'threads'
            : view?.kind === 'answer'
              ? view.origin
              : tab === 'today'
                ? 'today'
                : 'library'
      const next: View = {
        kind: 'answer',
        question,
        scope,
        origin,
        autoResearch: options?.autoResearch,
      }
      // 追问不算新一层：替换当前答案页，避免返回栈堆积
      if (view?.kind === 'answer') replaceView(next)
      else pushView(next)
    },
    [view, tab, pushView, replaceView],
  )

  const research = useCallback(
    (question: string) => {
      const origin: AnswerOrigin = tab === 'today' ? 'today' : 'library'
      pushView({ kind: 'answer', question, origin, autoResearch: true })
    },
    [tab, pushView],
  )

  const askWrite = useCallback((ids: string[], topic?: string, brief?: boolean) => {
    pushView({ kind: 'write', sourceIds: ids, topic, brief })
  }, [pushView])

  const askCompare = useCallback((ids: string[]) => {
    pushView({
      kind: 'answer',
      question: COMPARE_QUESTION,
      scope: { sourceIds: ids },
      compareIds: ids,
      origin: 'library',
    })
  }, [pushView])

  const hasConnection =
    Boolean(settings?.demoMode) ||
    (settings?.connections.some((connection) => connection.usable) ?? false)

  const handleLoadStarterPack = useCallback(async () => {
    await window.kg.loadStarterPack()
    onChanged()
  }, [onChanged])

  const openNote = useCallback((id: string, edit = false) => {
    resetViews()
    setNoteFocus({ id, edit })
    setLibraryMode('notes')
    setTab('library')
    setRefreshKey((key) => key + 1)
  }, [resetViews])

  const openLibrary = useCallback((mode: LibraryMode) => {
    resetViews()
    setLibraryMode(mode)
    setTab('library')
  }, [resetViews])

  const openThread = useCallback((id: string) => {
    pushView({ kind: 'threads', focusId: id })
  }, [pushView])

  const openThreads = useCallback(() => {
    pushView({ kind: 'threads' })
  }, [pushView])

  const openNotes = useCallback(() => {
    resetViews()
    setNoteFocus(null)
    setLibraryMode('notes')
    setTab('library')
  }, [resetViews])

  const openWeekly = useCallback(() => {
    pushView({ kind: 'weekly' })
  }, [pushView])

  const [notice, setNotice] = useState(
    !initialRepair ? '' : initialRepair.status === 'blocked' ? '资料库待检查' : '资料库已修复',
  )
  const [restoreLocked, setRestoreLocked] = useState(false)
  const [preference, setPreference] = useState('')
  const openSettings = useCallback((section?: unknown) => {
    if (section === '备份与恢复') setNotice('')
    setPreference(typeof section === 'string' ? section : '')
    resetViews()
    setTab('settings')
  }, [resetViews])

  const closeView = useCallback(() => {
    popView()
    setRefreshKey((key) => key + 1)
  }, [popView])

  const backFromAnswer = useCallback(() => {
    // 返回栈保证回到打开答案页的那一层（文章 / 研究记录 / 今天 / 资料）
    popView()
    setRefreshKey((key) => key + 1)
  }, [popView])

  const finishUndo = useCallback(() => {
    setRemoved([])
    onChanged()
  }, [onChanged])

  const addMaterial = useCallback(() => {
    openLibrary('list')
    setCapture(v => v + 1)
  }, [openLibrary])
  const openDesk = useCallback((mode:DeskMode) => {resetViews();setDeskMode(mode);setTab('desk')},[resetViews])
  const home = useCallback(() => { resetViews(); setTab('today') }, [resetViews])
  const commands = [
    { label: '添加资料', key: '⌘N', run: addMaterial },
    { label: '今天', key: '⌘1', run: home },
    { label: '资料库', key: '⌘2', run: () => openLibrary('list') },
    { label: '主题与关系图', key: '⌘3', run: () => openLibrary('topics') },
    { label: '专题与复习', key:'⌘8', run: ()=>openDesk('专题') },
    { label: '写作草稿', key:'⌘9', run: ()=>openDesk('草稿') },
    { label: '我的笔记', key: '⌘4', run: openNotes },
    { label: '本周回顾', key: '⌘5', run: () => { if (view?.kind !== 'weekly') openWeekly() } },
    { label: '想法时间线', key: '⌘6', run: () => openLibrary('thoughts') },
    { label: '研究记录', key: '⌘7', run: () => { if (view?.kind !== 'threads') openThreads() } },
    { label: '设置', key: '⌘,', run: openSettings },
    { label: collapsed ? '展开侧栏' : '收起侧栏', key: '⌘\\', run: toggleRail },
  ]

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || showOnboarding || event.shiftKey || event.altKey) return
      if (!event.metaKey && !event.ctrlKey) return
      const key = event.key.toUpperCase()
      if (!searchOpen && document.querySelector('[role="dialog"]')) return
      if (key === 'K') {
        event.preventDefault()
        setSearchOpen(v => !v)
        return
      }
      if (searchOpen) return
      const command = commands.find(c => c.key === '⌘' + key)
      if (command) {
        event.preventDefault()
        command.run()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })

  async function dropFiles(files: File[]) {
    try {
      setDropError('')
      const paths = files.map(file => window.kg.pathForFile(file)).filter(Boolean)
      if (paths.length !== files.length || !paths.length) throw new Error('部分文件的路径不可用，请重新选择')
      await window.kg.ingest({ kind: 'paths', paths })
      openLibrary('list')
    } catch (err) { setDropError(String(err)) }
  }
  const [dropError, setDropError] = useState('')

  const active = view?.kind === 'weekly' || view?.kind === 'threads'
    ? view.kind
    : view && tab==='desk' ? 'desk'
    : view ? (view.kind === 'answer' && view.origin === 'today' ? 'today' : 'library')
      : tab === 'library' && libraryMode !== 'list' ? libraryMode : tab

  function navButton(id: IconName, label: string, action: () => void, shortcut = false) {
    return (
      <button
        className={shortcut ? 'nav-shortcut' : 'nav-item'}
        aria-label={label}
        data-label={label}
        aria-current={active === id ? 'page' : undefined}
        onClick={action}
      >
        <Icon name={id} size={18} />
        <span>{label}</span>
      </button>
    )
  }

  return (
    <div inert={restoreLocked} className={collapsed ? 'app rail-small' : 'app'} style={{ '--rail': width + 'px' } as React.CSSProperties}
      onDragOver={e => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        if (!showOnboarding && !searchOpen && !document.querySelector('[role="dialog"], .notes-view .desk-editor')) setDragging(true)
      }}
      onDragLeave={e => { if (!e.relatedTarget) setDragging(false) }}
      onDrop={e => {
        setDragging(false)
        if (e.defaultPrevented || !e.dataTransfer.files.length) return
        e.preventDefault()
        if (!showOnboarding && !searchOpen && !document.querySelector('[role="dialog"], .notes-view .desk-editor'))
          void dropFiles(Array.from(e.dataTransfer.files))
      }}>
      {dragging && <div className="drop-veil">松开以存入资料库</div>}
      {(dropError || removed.length > 0) && <div className="workspace-alerts">
      {dropError && <div className="undo-toast" role="alert">{dropError}<button className="btn" onClick={() => setDropError('')}>关闭</button></div>}
      {removed.length > 0 && <UndoRemoval key={removed.join()} ids={removed} done={finishUndo} />}
      </div>}
      <aside className="sidebar" inert={showOnboarding || searchOpen}>
        <SidebarGrip collapsed={collapsed} toggle={toggleRail} width={width}
          resize={v => setWidth(Math.round(Math.max(200, Math.min(v, 320))))} />
        <div className="brand">
          <svg className="brand-mark" viewBox="0 0 36 36" fill="currentColor" aria-hidden="true">
            <path d="M2 4l14 6v23L2 27zM19 10l14-6v7l-14 6zM19 20l14-6v13l-14 6z" />
          </svg>
          <span className="brand-title">Loci</span>
          <span className="brand-sub">忆所</span>
        </div>

        <button className="sidebar-search" aria-label="搜索与命令" onClick={() => setSearchOpen(true)}>
          <span className="sidebar-search-label">
            <svg
              className="sidebar-search-icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="7.2" cy="7.2" r="4.8" />
              <path d="M10.8 10.8L14 14" />
            </svg>
            <span>搜索</span>
          </span>
          <span className="sidebar-search-key">⌘K</span>
        </button>

        <nav className="nav" aria-label="工作区">
          {navButton('today', '今天', home)}
          {navButton('library', '资料', () => openLibrary('list'))}
          {navButton('notes', '笔记', openNotes, true)}
          {navButton('threads', '研究记录', () => { if (view?.kind !== 'threads') openThreads() }, true)}
          <span className="nav-caption">探索与复盘</span>
          {navButton('topics', '主题', () => openLibrary('topics'), true)}
          {navButton('desk', '专题与复习', () => openDesk(deskMode), true)}
          {navButton('thoughts', '想法', () => openLibrary('thoughts'), true)}
          {navButton('weekly', '本周', () => { if (view?.kind !== 'weekly') openWeekly() }, true)}
        </nav>
        <div className="sidebar-foot">
          {settings?.demoMode && <div className="badge-demo">演示模式</div>}
          {notice && (
            <button className="btn btn-ghost btn-small" onClick={() => openSettings('备份与恢复')}>
              {notice}
            </button>
          )}
          <ActivityCenter showJobs={() => {
            openLibrary('list')
            requestAnimationFrame(() => {
              const panel = document.querySelector<HTMLElement>('.job-panel')
              panel?.focus({ preventScroll: true })
              panel?.scrollIntoView({ block: 'nearest' })
            })
          }} />
          {navButton('settings', '设置', openSettings)}
        </div>
      </aside>

      <main ref={mainRef} className="main" inert={showOnboarding || searchOpen}>
        {view && view.kind === 'item' ? (
          <ItemView
            key={view.id}
            onRemoved={setRemoved}
            sourceId={view.id}
            focusPassageId={view.passageId}
            startReading={view.reading}
            onBack={closeView}
            onAsk={ask}
            onOpenItem={openItem}
            onOpenNote={(id) => openNote(id, true)}
            onOpenNotes={openNotes}
            onOpenWeekly={openWeekly}
            onOpenSettings={() => openSettings('模型与服务')}
            hasConnection={hasConnection}
            onReplaceItem={(id) => replaceView({ kind: 'item', id })}
            onChanged={onChanged}
          />
        ) : view && view.kind === 'weekly' ? (
          <Suspense fallback={<Skeleton />}>
            <WeeklyView
              refreshKey={refreshKey}
              onBack={closeView}
              onOpenItem={startReading}
              onResearch={research}
              onWriteArticle={(ids) => askWrite(ids, undefined, true)}
            />
          </Suspense>
        ) : view && view.kind === 'threads' ? (
          <ThreadsView
            refreshKey={refreshKey}
            onAsk={ask}
            focusThreadId={view.focusId}
            onBack={closeView}
          />
        ) : view && view.kind === 'write' ? (
          <Suspense fallback={<Skeleton />}>
            <WriteView
              key={`${view.sourceIds.join(',')}${view.topic ? `|${view.topic}` : ''}${view.brief ? '|brief' : ''}`}
              sourceIds={view.sourceIds}
              initialTopic={view.topic}
              brief={view.brief}
              hasConnection={hasConnection}
              onOpenSettings={() => openSettings('模型与服务')}
              onOpenSource={openItem}
              onOpenNote={(id) => openNote(id)}
              onBack={closeView}
            />
          </Suspense>
        ) : view && view.kind === 'answer' ? (
          <Suspense fallback={<Skeleton />}>
            <AnswerView
              question={view.question}
              scope={view.scope}
              compareIds={view.compareIds}
              writeIds={view.writeIds}
              autoResearch={view.autoResearch ?? settings?.autoResearch ?? false}
              hasConnection={hasConnection}
              onOpenSettings={() => openSettings('模型与服务')}
              onOpenSource={openItem}
              onBack={backFromAnswer}
              onFollowUp={ask}
              onOpenNote={(id) => openNote(id)}
            />
          </Suspense>
        ) : tab === 'today' ? (
          <TodayView
            onReview={()=>openDesk('复习')}
            refreshKey={refreshKey}
            onAsk={(question, scope) => ask(question, scope, { autoResearch: false })}
            onResearch={research}
            onOpenItem={openItem}
            onStartReading={startReading}
            onOpenThread={openThread}
            onOpenThreads={openThreads}
            onOpenNote={(id) => openNote(id)}
            onOpenNotes={openNotes}
            onOpenLibrary={openLibrary}
            onOpenWeekly={openWeekly}
            onChanged={onChanged}
            hasConnection={hasConnection}
            onOpenSettings={() => openSettings('模型与服务')}
            onLoadStarterPack={handleLoadStarterPack}
          />
        ) : tab === 'desk' ? (
          <DeskView mode={deskMode} onMode={setDeskMode} onItem={openItem}
            onAsk={(q,ids)=>ask(q,{sourceIds:ids,includeRelated:false})} onNote={openNote} onWrite={askWrite}/>
        ) : tab === 'library' ? (
          <LibraryView
            onRemoved={setRemoved}
            capture={capture}
            onCaptured={() => setCapture(0)}
            mode={libraryMode}
            onMode={setLibraryMode}
            refreshKey={refreshKey}
            noteFocus={noteFocus}
            onOpenItem={openItem}
            onOpenSettings={() => openSettings('模型与服务')}
            onOpenThread={openThread}
            onAsk={ask}
            onAskCompare={askCompare}
            onAskWrite={askWrite}
            onWrite={askWrite}
            totalSources={sourceCount}
            onChanged={onChanged}
          />
        ) : (
          <Suspense fallback={<Skeleton />}>
            <SettingsView onRestoreLock={setRestoreLocked} key={preference} initialSection={preference} demoMode={settings?.demoMode ?? false} onSaved={onChanged} />
          </Suspense>
        )}
      </main>

      {showOnboarding && (
        <Onboarding
          hasConnection={hasConnection}
          onDone={() => {
            setShowOnboarding(false)
            onChanged()
          }}
          onCapture={addMaterial}
          onLoadStarterPack={async () => { await window.kg.loadStarterPack() }}
          onOpenSettings={() => {
            setShowOnboarding(false)
            openSettings('模型与服务')
          }}
        />
      )}

      <Tooltip />
      <GlobalSearch
        commands={commands}
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onOpenSource={(id, passageId) => {
          setSearchOpen(false)
          openItem(id, passageId)
        }}
        onOpenNote={(id) => {
          setSearchOpen(false)
          openNote(id)
        }}
        onAsk={ask}
      />
    </div>
  )
}
