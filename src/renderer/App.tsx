import { useCallback, useEffect, useState } from 'react'

import type { AskScope } from '../shared/models.js'
import type { PublicSettings } from '../shared/protocol.js'
import { AnswerView } from './components/AnswerView.js'
import { GlobalSearch } from './components/GlobalSearch.js'
import { Icon, type IconName } from './components/Icon.js'
import { ItemView } from './components/ItemView.js'
import { LibraryView, type LibraryMode } from './components/LibraryView.js'
import { NotesView } from './components/NotesView.js'
import { Onboarding } from './components/Onboarding.js'
import { SettingsView } from './components/SettingsView.js'
import { ThreadsView } from './components/ThreadsView.js'
import { TodayView } from './components/TodayView.js'
import { WeeklyView } from './components/WeeklyView.js'
import { WriteView } from './components/WriteView.js'
import { applyTheme } from './theme.js'

type Tab = 'today' | 'library' | 'settings'

type AnswerOrigin = 'today' | 'library' | 'item' | 'threads'

type View =
  | { kind: 'item'; id: string; passageId?: string; reading?: boolean }
  | { kind: 'write'; sourceIds: string[]; topic?: string }
  | { kind: 'weekly' }
  | { kind: 'threads'; focusId?: string }
  | { kind: 'notes'; focusId?: string; edit?: boolean }
  | {
      kind: 'answer'
      question: string
      scope?: AskScope
      compareIds?: string[]
      writeIds?: string[]
      origin: AnswerOrigin
      autoResearch?: boolean
    }

const TABS: Tab[] = ['today', 'library', 'settings']

/** 与 src/core/query/ask.ts 的 compareSources 保持一致。 */
const COMPARE_QUESTION = '请对比这些资料：共同点、关键分歧、各自结论、哪篇更值得读。'

const NAV: Array<{ id: Tab; label: string; icon: IconName }> = [
  { id: 'today', label: '今天', icon: 'today' },
  { id: 'library', label: '资料', icon: 'library' },
  { id: 'settings', label: '设置', icon: 'settings' },
]

export function App() {
  const [tab, setTab] = useState<Tab>(() => {
    const saved = localStorage.getItem('kg.tab')
    if (saved === 'inbox' || saved === 'threads' || saved === 'create') return 'today'
    if (saved === 'discovery' || saved === 'topics' || saved === 'notes') return 'library'
    return TABS.includes(saved as Tab) ? (saved as Tab) : 'today'
  })
  const [view, setView] = useState<View | null>(null)
  const [sourceCount, setSourceCount] = useState(0)
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [searchOpen, setSearchOpen] = useState(false)
  const [libraryMode, setLibraryMode] = useState<LibraryMode>('list')
  const [showOnboarding, setShowOnboarding] = useState(false)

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
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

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
    setView({ kind: 'item', id, passageId })
  }, [])

  const startReading = useCallback((id: string) => {
    setView({ kind: 'item', id, reading: true })
  }, [])

  const ask = useCallback(
    (question: string, scope?: AskScope, options?: { autoResearch?: boolean }) => {
      const origin: AnswerOrigin =
        view?.kind === 'item'
          ? 'item'
          : view?.kind === 'answer'
            ? view.origin
            : tab === 'today'
              ? 'today'
              : 'library'
      setView({
        kind: 'answer',
        question,
        scope,
        origin,
        autoResearch: options?.autoResearch,
      })
    },
    [view, tab],
  )

  const research = useCallback(
    (question: string) => {
      const origin: AnswerOrigin = tab === 'today' ? 'today' : 'library'
      setView({ kind: 'answer', question, origin, autoResearch: true })
    },
    [tab],
  )

  const askWrite = useCallback((ids: string[], topic?: string) => {
    setView({ kind: 'write', sourceIds: ids, topic })
  }, [])

  const askCompare = useCallback((ids: string[]) => {
    setView({
      kind: 'answer',
      question: COMPARE_QUESTION,
      scope: { sourceIds: ids },
      compareIds: ids,
      origin: 'library',
    })
  }, [])

  const openNote = useCallback((id: string, edit = false) => {
    setView({ kind: 'notes', focusId: id, edit })
    setRefreshKey((key) => key + 1)
  }, [])

  const openLibrary = useCallback((mode: LibraryMode) => {
    setView(null)
    setLibraryMode(mode)
    setTab('library')
  }, [])

  const openThread = useCallback((id: string) => {
    setView({ kind: 'threads', focusId: id })
  }, [])

  const openThreads = useCallback(() => {
    setView({ kind: 'threads' })
  }, [])

  const openNotes = useCallback(() => {
    setView({ kind: 'notes' })
  }, [])

  const openWeekly = useCallback(() => {
    setView({ kind: 'weekly' })
  }, [])

  const openSettings = useCallback(() => {
    setView(null)
    setTab('settings')
  }, [])

  const closeView = useCallback(() => {
    setView(null)
    setRefreshKey((key) => key + 1)
  }, [])

  const backFromAnswer = useCallback(() => {
    const current = view
    if (
      current?.kind === 'answer' &&
      current.origin === 'item' &&
      current.scope?.sourceId &&
      !current.compareIds
    ) {
      setView({ kind: 'item', id: current.scope.sourceId })
    } else {
      setView(null)
    }
    setRefreshKey((key) => key + 1)
  }, [view])

  const activeTab: Tab = view
    ? view.kind === 'item' || view.kind === 'write'
      ? 'library'
      : view.kind === 'answer'
        ? view.origin === 'today'
          ? 'today'
          : 'library'
        : 'today'
    : tab

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark" />
          <div>
            <div className="brand-title">Loci</div>
            <div className="brand-sub">忆所</div>
          </div>
        </div>

        <button className="sidebar-search" onClick={() => setSearchOpen(true)}>
          <span>搜索</span>
          <span className="sidebar-search-key">⌘K</span>
        </button>

        <nav className="nav">
          {NAV.map((item) => {
            const active = item.id === activeTab
            return (
              <button
                key={item.id}
                className={active ? 'nav-item active' : 'nav-item'}
                onClick={() => {
                  setView(null)
                  setTab(item.id)
                }}
              >
                <span className="nav-icon">
                  <Icon name={item.icon} />
                </span>
                {item.label}
              </button>
            )
          })}
        </nav>

        <div className="sidebar-foot">
          {settings?.demoMode && <div className="badge-demo">演示模式</div>}
        </div>
      </aside>

      <main className="main">
        {view && view.kind === 'item' ? (
          <ItemView
            sourceId={view.id}
            focusPassageId={view.passageId}
            startReading={view.reading}
            onBack={closeView}
            onAsk={ask}
            onOpenItem={openItem}
            onOpenNote={(id) => openNote(id, true)}
            onOpenWeekly={openWeekly}
          />
        ) : view && view.kind === 'weekly' ? (
          <WeeklyView
            refreshKey={refreshKey}
            onBack={closeView}
            onOpenItem={startReading}
            onResearch={research}
            onWriteArticle={askWrite}
          />
        ) : view && view.kind === 'threads' ? (
          <ThreadsView
            refreshKey={refreshKey}
            onAsk={ask}
            focusThreadId={view.focusId}
            onBack={closeView}
          />
        ) : view && view.kind === 'notes' ? (
          <NotesView
            refreshKey={refreshKey}
            focusNoteId={view.focusId}
            startEditing={view.edit}
            onStartWriting={() => openLibrary('list')}
            onBack={closeView}
          />
        ) : view && view.kind === 'write' ? (
          <WriteView
            key={`${view.sourceIds.join(',')}${view.topic ? `|${view.topic}` : ''}`}
            sourceIds={view.sourceIds}
            initialTopic={view.topic}
            onBack={closeView}
          />
        ) : view && view.kind === 'answer' ? (
          <AnswerView
            question={view.question}
            scope={view.scope}
            compareIds={view.compareIds}
            writeIds={view.writeIds}
            autoResearch={view.autoResearch ?? settings?.autoResearch ?? false}
            onBack={backFromAnswer}
            onFollowUp={ask}
          />
        ) : tab === 'today' ? (
          <TodayView
            refreshKey={refreshKey}
            onAsk={(question, scope) => ask(question, scope, { autoResearch: false })}
            onResearch={research}
            onOpenItem={openItem}
            onStartReading={startReading}
            onOpenThread={openThread}
            onOpenThreads={openThreads}
            onOpenNote={(id) => openNote(id)}
            onOpenLibrary={openLibrary}
            onOpenWeekly={openWeekly}
            onChanged={onChanged}
          />
        ) : tab === 'library' ? (
          <LibraryView
            mode={libraryMode}
            onMode={setLibraryMode}
            refreshKey={refreshKey}
            onOpenItem={openItem}
            onOpenSettings={openSettings}
            onAsk={ask}
            onAskCompare={askCompare}
            onAskWrite={askWrite}
            onWrite={askWrite}
          />
        ) : (
          <SettingsView demoMode={settings?.demoMode ?? false} onSaved={onChanged} />
        )}
      </main>

      {showOnboarding && (
        <Onboarding
          hasConnection={settings?.connections.some((connection) => connection.usable) ?? false}
          onDone={() => {
            setShowOnboarding(false)
            onChanged()
          }}
          onOpenSettings={() => {
            setShowOnboarding(false)
            openSettings()
          }}
        />
      )}

      <GlobalSearch
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onOpenSource={(id, passageId) => {
          setSearchOpen(false)
          openItem(id, passageId)
        }}
        onAsk={ask}
      />
    </div>
  )
}
