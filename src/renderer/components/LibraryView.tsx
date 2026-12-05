import type { AskScope } from '../../shared/models.js'
import { DiscoveryView } from './DiscoveryView.js'
import { InboxView } from './InboxView.js'
import { TopicsView } from './TopicsView.js'

export type LibraryMode = 'list' | 'topics' | 'discover'

const MODES: Array<{ value: LibraryMode; label: string }> = [
  { value: 'list', label: '列表' },
  { value: 'topics', label: '主题' },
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
      <button
        className={mode === 'discover' ? 'active ghost-tab' : 'ghost-tab'}
        onClick={() => onMode('discover')}
        title="AI 自己找资料的这一页，收在这里；平时不必打开"
      >
        AI 发现
      </button>
    </div>
  )

  return (
    <div className="library-view">
      {mode === 'list' ? (
        <InboxView
          refreshKey={refreshKey}
          onOpenItem={onOpenItem}
          onOpenSettings={onOpenSettings}
          onAsk={onAsk}
          onAskCompare={onAskCompare}
          onAskWrite={onAskWrite}
          modeSwitch={modeSwitch}
        />
      ) : mode === 'topics' ? (
        <TopicsView
          refreshKey={refreshKey}
          onOpenItem={onOpenItem}
          onWrite={onWrite}
          modeSwitch={modeSwitch}
        />
      ) : (
        <DiscoveryView
          refreshKey={refreshKey}
          onOpenItem={onOpenItem}
          onOpenSettings={onOpenSettings}
          modeSwitch={modeSwitch}
        />
      )}
    </div>
  )
}
