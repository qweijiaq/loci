import type { AskScope } from '../../shared/models.js'
import { InboxView } from './InboxView.js'
import { ThoughtTimelineView } from './ThoughtTimelineView.js'
import { TopicsView } from './TopicsView.js'

export type LibraryMode = 'list' | 'topics' | 'thoughts'

const MODES: Array<{ value: LibraryMode; label: string }> = [
  { value: 'list', label: '列表' },
  { value: 'topics', label: '主题' },
  { value: 'thoughts', label: '想法' },
]

export function LibraryView({
  mode,
  onMode,
  refreshKey,
  onOpenItem,
  onOpenSettings,
  onAsk,
  onAskCompare,
  onAskWrite,
  onWrite,
}: {
  mode: LibraryMode
  onMode: (mode: LibraryMode) => void
  refreshKey: number
  onOpenItem: (id: string, passageId?: string) => void
  onOpenSettings: () => void
  onAsk: (question: string, scope?: AskScope) => void
  onAskCompare: (ids: string[]) => void
  onAskWrite: (ids: string[], topic?: string) => void
  onWrite: (sourceIds: string[], topic?: string) => void
}) {
  const modeSwitch = (
    <div className="library-switch">
      {MODES.map((item) => (
        <button
          key={item.value}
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
      ) : (
        <InboxView
          refreshKey={refreshKey}
          onOpenItem={onOpenItem}
          onOpenSettings={onOpenSettings}
          onAsk={onAsk}
          onAskCompare={onAskCompare}
          onAskWrite={onAskWrite}
          modeSwitch={modeSwitch}
        />
      )}
    </div>
  )
}
