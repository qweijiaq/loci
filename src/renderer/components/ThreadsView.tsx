import { useEffect, useState } from 'react'

import type {
  AskScope,
  ClaimEvidence,
  ThreadMessage,
  ThreadSummary,
} from '../../shared/models.js'
import { TextArea } from './controls.js'
import { MarkdownAnswer } from './Markdown.js'
import { EvidenceDrawer } from './ui.js'
import { fullDateTime, readError, relativeTime } from '../lib.js'
import { InlineText } from './Markdown.js'

const FOLLOW_UPS = ['这个结论有原文依据吗？', '有哪些相反的说法？', '还缺什么资料？']

interface ThreadDetail {
  thread: ThreadSummary
  messages: ThreadMessage[]
}

export function ThreadsView({
  refreshKey,
  onAsk,
  focusThreadId,
  onBack,
}: {
  refreshKey: number
  onAsk: (question: string, scope?: AskScope) => void
  focusThreadId?: string | null
  onBack?: () => void
}) {
  const [threads, setThreads] = useState<ThreadSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ThreadDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [followUp, setFollowUp] = useState('')
  const [drawer, setDrawer] = useState<ClaimEvidence | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    if (focusThreadId) setSelectedId(focusThreadId)
  }, [focusThreadId])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    void window.kg
      .threads()
      .then((list) => {
        if (!cancelled) setThreads(list)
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
    if (!selectedId) {
      setDetail(null)
      setFollowUp('')
      return
    }
    let cancelled = false
    setLoading(true)
    setError('')
    setFollowUp('')
    void window.kg
      .thread(selectedId)
      .then((next) => {
        if (!cancelled) setDetail(next)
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
  }, [selectedId])

  const [deleting, setDeleting] = useState(false)
  async function removeThread(id: string) {
    if (deleting) return
    setDeleting(true)
    setError('')
    try {
      const ok = await window.kg.deleteThread(id)
      if (!ok) throw new Error('这条研究记录已经不在了')
      setThreads((current) => current.filter((thread) => thread.id !== id))
      setSelectedId(null)
      setConfirmDelete(false)
    } catch (err) {
      setError(readError(err))
    } finally { setDeleting(false) }
  }

  if (selectedId) {
    const scope: AskScope | undefined = detail?.thread.sourceId
      ? { sourceId: detail.thread.sourceId, includeRelated: true }
      : undefined

    function submit(value = followUp) {
      const trimmed = value.trim()
      if (!trimmed) return
      onAsk(trimmed, scope)
      setFollowUp('')
    }

    return (
      <div className="main-inner threads-view thread-detail">
        <div className="thread-detail-head">
          <div>
            <div className="thread-detail-title">{detail?.thread.title ?? '研究记录'}</div>
            <div
              className="thread-detail-meta"
              data-tip={detail ? fullDateTime(detail.thread.updatedAt) : undefined}
            >
              {detail
                ? `${relativeTime(detail.thread.updatedAt)} · ${detail.messages.length} 条消息`
                : ''}
            </div>
          </div>
          <div className="thread-detail-actions">
            {confirmDelete ? (
              <span className="inline-confirm">
                <span>删除这条研究记录？</span>
                <button
                  className="btn btn-small btn-danger"
                  disabled={deleting} onClick={() => void removeThread(selectedId)}
                >
                  确认删除
                </button>
                <button className="btn btn-small" onClick={() => setConfirmDelete(false)}>
                  取消
                </button>
              </span>
            ) : (
              <button
                className="btn btn-small btn-danger"
                onClick={() => setConfirmDelete(true)}
              >
                删除
              </button>
            )}
            <button
              className="btn btn-small btn-ghost thread-back"
              onClick={() => setSelectedId(null)}
            >
              返回历史
            </button>
          </div>
        </div>

        {error && <div className="error">{error}</div>}
        {loading && !detail && <div className="panel item-loading">正在打开这条研究记录…</div>}
        {!loading && !detail && !error && (
          <div className="panel item-status-panel">
            <div className="item-status-title">没有找到这条研究记录</div>
            <div className="item-status-sub">它可能已经被清理，回到历史列表看看其他内容。</div>
          </div>
        )}

        {detail && (
          <>
            <div className="thread-messages">
              {detail.messages.map((message) => (
                <div className={`thread-message ${message.role}`} key={message.id}>
                  <div className="thread-message-role">
                    {message.role === 'user' ? '你' : '回答'}
                  </div>
                  <div className="thread-message-body">
                    {message.role === 'user' ? (
                      message.content
                    ) : (
                      <MarkdownAnswer
                        text={message.content}
                        claims={message.citations}
                        onCite={setDrawer}
                      />
                    )}
                  </div>
                  {message.role === 'assistant' && message.citations.length > 0 && (
                    <div className="thread-citations">
                      {message.citations.map((citation) => (
                        <button
                          type="button"
                          className="thread-citation"
                          key={citation.claimId}
                          onClick={() => setDrawer(citation)}
                        >
                          <span className="thread-citation-source">
                            [{citation.scope === 'related' ? '相关' : '本篇'}] {citation.sourceTitle ?? citation.sourceUri}
                          </span>
                          <span className="thread-citation-quote"><InlineText text={citation.quote} /></span>
                        </button>
                      ))}
                    </div>
                  )}
                  {message.model && <div className="thread-model">模型：{message.model}</div>}
                </div>
              ))}
            </div>

            <div className="thread-followup">
              <div className="section-label">继续追问</div>
              <TextArea
                className="answer-followup-input"
                value={followUp}
                onChange={setFollowUp}
                placeholder="接着这次研究继续问…"
                minHeight={72}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault()
                    submit()
                  }
                }}
              />
              <div className="answer-followup-actions">
                <span className="hint">
                  {detail.thread.sourceId ? '范围：这一篇 + 相关篇' : '范围：全部资料'}
                </span>
                <button
                  className="btn btn-small btn-primary"
                  disabled={!followUp.trim()}
                  onClick={() => submit()}
                >
                  去问
                </button>
              </div>
              <div className="followup-suggestions">
                {FOLLOW_UPS.map((text) => (
                  <button
                    type="button"
                    className="followup-suggestion"
                    key={text}
                    onClick={() => submit(text)}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        <EvidenceDrawer claim={drawer} onClose={() => setDrawer(null)} />
      </div>
    )
  }

  return (
    <div className="main-inner threads-view">
      <div className="page-head">
        <div>
          <h1 className="page-title">研究记录</h1>
          <div className="page-sub">你研究过的问题和当时的结论，可以继续追问。</div>
        </div>
        <div className="head-actions">
          <span className="hint">{loading ? '正在读取…' : `共 ${threads.length} 条`}</span>
          {onBack && (
            <button className="btn btn-small btn-ghost" onClick={onBack}>
              返回
            </button>
          )}
        </div>
      </div>

      {error && <div className="error">{error}</div>}

      {!loading && threads.length === 0 && !error && (
        <div className="panel inbox-empty">
          <div className="inbox-empty-title">还没有研究记录。</div>
          <div className="inbox-empty-sub">在「今天」或资料页问一个问题，这里会自动留下记录。</div>
        </div>
      )}

      {threads.length > 0 && (
        <div className="threads-list">
          {threads.map((thread) => (
            <button
              type="button"
              className="thread-row"
              key={thread.id}
              onClick={() => setSelectedId(thread.id)}
            >
              <span className="thread-row-main">
                <span className="thread-row-title">{thread.title}</span>
                <span className="thread-row-meta">{thread.messageCount} 条消息</span>
              </span>
              <span className="thread-row-time" data-tip={fullDateTime(thread.updatedAt)}>
                {relativeTime(thread.updatedAt)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}


