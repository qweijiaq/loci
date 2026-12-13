import type { AskScope } from '../../shared/models.js'
import { InboxView } from './InboxView.js'
import { NotesView } from './NotesView.js'
import { ThoughtTimelineView } from './ThoughtTimelineView.js'
import { TopicsView } from './TopicsView.js'

export type LibraryMode = 'list' | 'topics' | 'thoughts' | 'notes'

const MODES: Array<{ value: LibraryMode; label: string }> = [
  { value: 'list', label: '列表' },
  { value: 'topics', label: '主题' },
  { value: 'thoughts', label: '想法' },
  { value: 'notes', label: '笔记' },
]

export function LibraryView({
  capture, onCaptured, onRemoved,
  mode,
  onMode,
  refreshKey,
  noteFocus,
  onOpenItem,
  onOpenSettings,
  onOpenThread,
  onAsk,
  onAskCompare,
  onAskWrite,
  onWrite,
  totalSources,
  onChanged,
}: {
  capture: number
  onCaptured: () => void
  onRemoved: (ids: string[]) => void
  mode: LibraryMode
  onMode: (mode: LibraryMode) => void
  refreshKey: number
  noteFocus?: { id?: string; edit?: boolean } | null
  onOpenItem: (id: string, passageId?: string) => void
  onOpenSettings: () => void
  onOpenThread?: (id: string) => void
  onAsk: (question: string, scope?: AskScope) => void
  onAskCompare: (ids: string[]) => void
  onAskWrite: (ids: string[], topic?: string) => void
  onWrite: (sourceIds: string[], topic?: string) => void
  totalSources?: number
  onChanged?: () => void
}) {
  const modeSwitch = (
    <div className="library-switch">
      {MODES.map((item) => (
        <button
          key={item.value}
          aria-pressed={mode === item.value}
          className={mode === item.value ? 'active' : ''}
          onClick={() => onMode(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )

  return (
    <div className="library-view">
      {mode === 'topics' ? (
        <TopicsView
          refreshKey={refreshKey}
          onOpenItem={onOpenItem}
          onWrite={onWrite}
          modeSwitch={modeSwitch}
        />
      ) : mode === 'thoughts' ? (
        <ThoughtTimelineView
          refreshKey={refreshKey}
          onOpenItem={(id) => onOpenItem(id)}
          modeSwitch={modeSwitch}
        />
      ) : mode === 'notes' ? (
        <NotesView
          modeSwitch={modeSwitch}
          refreshKey={refreshKey}
          focusNoteId={noteFocus?.id ?? null}
          startEditing={noteFocus?.edit ?? false}
          onStartWriting={() => onMode('list')}
          onOpenItem={(id) => onOpenItem(id)}
          onOpenThread={onOpenThread}
        />
      ) : (
        <InboxView capture={capture} onCaptured={onCaptured} onRemoved={onRemoved}
          refreshKey={refreshKey}
          onOpenItem={onOpenItem}
          onOpenSettings={onOpenSettings}
          onAsk={onAsk}
          onAskCompare={onAskCompare}
          onAskWrite={onAskWrite}
          totalSources={totalSources}
          onChanged={onChanged}
          modeSwitch={modeSwitch}
        />
      )}
    </div>
  )
}
