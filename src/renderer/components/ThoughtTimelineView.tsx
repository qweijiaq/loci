import { Feedback } from './Feedback.js'
import { useEffect, useState } from 'react'

import type { JudgmentTimelineItem, Thesis } from '../../shared/models.js'
import { fullDateTime, readError, relativeTime } from '../lib.js'
import { MarkdownAnswer } from './Markdown.js'

export function ThoughtTimelineView({
  refreshKey,
  onOpenItem,
  modeSwitch,
}: {
  refreshKey: number
  onOpenItem: (id: string) => void
  modeSwitch: React.ReactNode
}) {
  const [items, setItems] = useState<JudgmentTimelineItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copiedId, setCopiedId] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void window.kg
      .judgmentTimeline()
      .then((list) => {
        if (!cancelled) setItems(list)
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

  async function share(item: JudgmentTimelineItem) {
    const text = `我暂时认为：${item.judgment.text}\n\n—— 关于《${item.sourceTitle}》`
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(item.sourceId)
      setTimeout(() => setCopiedId((current) => (current === item.sourceId ? '' : current)), 1600)
    } catch {
      setError('复制失败')
    }
  }

  return (
    <div className="main-inner thoughts-view">
      <div className="page-head">
        <div>
          <h1 className="page-title">我的想法</h1>
          <div className="page-sub">按时间回看你的判断与思考。</div>
        </div>
        {modeSwitch}
      </div>

      {error && <div className="error">{error}</div>}

      {loading && items.length === 0 && (
        <div className="panel item-loading">正在整理你的想法…</div>
      )}

      {!loading && items.length === 0 && (
        <div className="panel thoughts-empty">
          还没有写过判断。读点什么，在文章底部写下「我暂时认为……」，这里就会慢慢长出来。
        </div>
      )}

      <ThesisPanel onOpenItem={onOpenItem} />

      {items.length > 0 && (
        <div className="thoughts-list">
          {items.map((item) => (
            <div className="panel thought-card" key={item.sourceId}>
              <div className="thought-text">我暂时认为：{item.judgment.text}</div>
              {item.previousText && (
                <div className="thought-prev">你之前认为：{item.previousText}</div>
              )}
              <div className="thought-foot">
                <button className="thought-source" onClick={() => onOpenItem(item.sourceId)}>
                  《{item.sourceTitle}》
                </button>
                <span className="thought-date" data-tip={fullDateTime(item.judgment.writtenAt)}>
                  {relativeTime(item.judgment.writtenAt)}
                </span>
                <button className="btn btn-small btn-ghost" onClick={() => void share(item)}>
                  {copiedId === item.sourceId ? '已复制' : '复制成卡片'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}


const KIND_LABELS: Record<Thesis['kind'], string> = {
  tension: '对立',
  converge: '共识',
  gap: '缺口',
}

function ThesisPanel({ onOpenItem }: { onOpenItem: (id: string) => void }) {
  const [theses, setTheses] = useState<Thesis[]>([])
  const [expandedEvidenceId, setExpandedEvidenceId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState('')
  const [notice, setNotice] = useState('')

  const reload = () => {
    void window.kg.thesisList().then(setTheses).catch(() => {})
  }
  useEffect(reload, [])

  async function discover() {
    setBusyId('discover')
    setNotice('')
    try {
      const result = await window.kg.thesisDiscover()
      setNotice(
        result.created > 0
          ? `发现了 ${result.created} 个值得写的线索`
          : result.message ?? '暂时没有发现新的线索——多读几篇再来',
      )
      reload()
    } catch (err) {
      setNotice(readError(err))
    } finally {
      setBusyId('')
    }
  }

  async function write(id: string) {
    setBusyId(id)
    setNotice('')
    try {
      const result = await window.kg.thesisWrite(id)
      if (!result.ok) setNotice(result.message ?? '这次没写成')
      reload()
    } catch (err) {
      setNotice(readError(err))
    } finally {
      setBusyId('')
    }
  }

  async function decide(id: string, decision: 'approved' | 'rejected') {
    setBusyId(id)
    setNotice('')
    try {
      await window.kg.thesisDecide(id, decision)
      reload()
    } catch (err) {
      setNotice(readError(err))
    } finally {
      setBusyId('')
    }
  }

  async function promote(id: string) {
    setBusyId(id)
    setNotice('')
    try {
      const result = await window.kg.thesisPromote(id)
      setNotice(
        result.ok
          ? '已存回资料库，可以在资料里查看；它只可被搜索，不作为其他问题的证据'
          : result.message ?? '失败',
      )
      reload()
    } catch (err) {
      setNotice(readError(err))
    } finally {
      setBusyId('')
    }
  }

  return (
    <section className="panel thesis-panel">
      <div className="thesis-head">
        <div>
          <h3>跨篇线索</h3>
          <p className="hint">
            基于你存过的东西，系统自己发现的线索：矛盾、共识与缺口。写成文章后由你认可。
          </p>
        </div>
        <button className="btn btn-small" disabled={busyId === 'discover'} onClick={() => void discover()}>
          {busyId === 'discover' ? '正在看…' : '发现新线索'}
        </button>
      </div>
      <Feedback message={notice} />
      {theses.length === 0 && <div className="hint thesis-empty">还没有线索。先多存、多读几篇相关内容。</div>}
      {theses.map((thesis) => (
        <article className="thesis-card" key={thesis.id}>
          <div className="thesis-meta">
            <span className="thesis-kind">{KIND_LABELS[thesis.kind]}</span>
            <span className="hint" data-tip={fullDateTime(thesis.updatedAt)}>
              {thesis.evidence.length} 条证据 · {relativeTime(thesis.updatedAt)}
            </span>
          </div>
          <div className="thesis-statement">{thesis.statement}</div>
          {thesis.article && (
            <div className="thesis-article">
              <MarkdownAnswer text={thesis.article} claims={[]} onCite={() => {}} />
            </div>
          )}
          {thesis.evidence.length > 0 && (
            <div className="thesis-evidence tag-row">
              {(expandedEvidenceId === thesis.id
                ? thesis.evidence
                : thesis.evidence.slice(0, 3)
              ).map((e) => (
                <button
                  type="button"
                  className="note-source-chip clickable"
                  key={e.claimId}
                  data-tip={`打开《${e.sourceTitle}》`}
                  onClick={() => onOpenItem(e.sourceId)}
                >
                  {e.stance === 'oppose' ? '⚔ ' : ''}《{e.sourceTitle}》
                </button>
              ))}
              {thesis.evidence.length > 3 && expandedEvidenceId !== thesis.id && (
                <button
                  type="button"
                  className="tag-more"
                  onClick={() => setExpandedEvidenceId(thesis.id)}
                >
                  +{thesis.evidence.length - 3}
                </button>
              )}
            </div>
          )}
          <div className="thesis-actions">
            {thesis.status === 'candidate' && (
              <button className="btn btn-small btn-primary" disabled={busyId === thesis.id} onClick={() => void write(thesis.id)}>
                {busyId === thesis.id ? '正在写（约 1 分钟）…' : '写成文章'}
              </button>
            )}
            {thesis.status === 'written' && (
              <>
                <button className="btn btn-small" disabled={busyId === thesis.id} onClick={() => void decide(thesis.id, 'approved')}>
                  认可
                </button>
                <button className="btn btn-small btn-ghost" disabled={busyId === thesis.id} onClick={() => void write(thesis.id)}>
                  重写
                </button>
                <button className="btn btn-small btn-ghost" disabled={busyId === thesis.id} onClick={() => void decide(thesis.id, 'rejected')}>
                  不对，收起来
                </button>
              </>
            )}
            {thesis.status === 'approved' && (
              thesis.promotedSourceId ? (
                <button
                  className="btn btn-small btn-primary"
                  onClick={() => onOpenItem(thesis.promotedSourceId!)}
                >
                  查看已存文章 →
                </button>
              ) : (
                <button className="btn btn-small" disabled={busyId === thesis.id} onClick={() => void promote(thesis.id)}>
                  {busyId === thesis.id ? '存回中…' : '存回资料库'}
                </button>
              )
            )}
          </div>
        </article>
      ))}

      {theses.length > 0 && (
        <div className="hint">
          这些是系统基于你的资料提出的线索，写不写都由你。
        </div>
      )}
    </section>
  )
}
