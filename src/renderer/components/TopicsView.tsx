import { Feedback } from './Feedback.js'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import type {
  ConceptDetail,
  CoverageItem,
  CoverageSlot,
  TopicGraph,
  TopicMergeSuggestion,
  TopicOverview,
} from '../../shared/models.js'
import { Select, TextField } from './controls.js'
import { TopicGraphView } from './TopicGraphView.js'
import { readError } from '../lib.js'
import { InlineText } from './Markdown.js'

const SLOT_ORDER: CoverageSlot[] = [
  'definition',
  'mechanism',
  'procedure',
  'evidence',
  'case',
  'controversy',
]

const SLOT_LABELS: Record<CoverageSlot, string> = {
  definition: '定义',
  mechanism: '机制',
  procedure: '做法',
  evidence: '多篇印证',
  case: '案例',
  controversy: '争议',
}

const TYPE_LABELS: Record<string, string> = {
  brand: '品牌',
  category: '类别',
  command: '命令',
  concept: '概念',
  date: '日期',
  event: '事件',
  method: '方法',
  metric: '指标',
  organization: '组织',
  place: '地点',
  platform: '平台',
  product: '产品',
  quantity: '数量',
  role: '角色',
  term: '术语',
  time: '时间',
  tool: '工具',
}

const SLOT_HINTS: Record<CoverageSlot, string> = {
  definition: '它是什么',
  mechanism: '为什么 / 怎么起作用',
  procedure: '具体怎么做',
  evidence: '至少两篇资料互相印证',
  case: '真实案例或事件',
  controversy: '不同资料的分歧',
}

export function TopicsView({
  refreshKey,
  onOpenItem,
  onWrite,
  modeSwitch,
}: {
  refreshKey: number
  onOpenItem: (id: string, passageId?: string) => void
  onWrite: (sourceIds: string[], topic?: string) => void
  modeSwitch?: ReactNode
}) {
  const [overview, setOverview] = useState<TopicOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [showAllTopics, setShowAllTopics] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    sessionStorage.getItem('kg.topicSelected'),
  )
  const [detail, setDetail] = useState<ConceptDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailVersion, setDetailVersion] = useState(0)
  const [graphOpen, setGraphOpen] = useState(false)
  const [graph, setGraph] = useState<TopicGraph | null>(null)
  const [graphLoading, setGraphLoading] = useState(false)
  const [merges, setMerges] = useState<TopicMergeSuggestion[] | null>(null)
  const [mergeLoading, setMergeLoading] = useState(false)
  const [mergeTargets, setMergeTargets] = useState<Record<string, string>>({})
  const [confirmMerge, setConfirmMerge] = useState<string | null>(null)
  const [dismissedMerges, setDismissedMerges] = useState<Set<string>>(new Set())
  const [merging, setMerging] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    void window.kg
      .topicOverview()
      .then((result) => {
        if (!cancelled) setOverview(result)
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
    if (selectedId) sessionStorage.setItem('kg.topicSelected', selectedId)
    else sessionStorage.removeItem('kg.topicSelected')
  }, [selectedId])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    setError('')
    void window.kg
      .conceptDetail(selectedId)
      .then((result) => {
        if (!cancelled) setDetail(result)
        if (!cancelled && !result) setError('这个主题已经不存在了')
      })
      .catch((err) => {
        if (!cancelled) setError(readError(err))
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, refreshKey, detailVersion])

  useEffect(() => {
    if (!graphOpen) return
    let cancelled = false
    setGraphLoading(true)
    void window.kg
      .topicGraph()
      .then((next) => {
        if (!cancelled) setGraph(next)
      })
      .catch((err) => {
        if (!cancelled) setError(readError(err))
      })
      .finally(() => {
        if (!cancelled) setGraphLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [graphOpen, refreshKey])

  async function loadMergeSuggestions() {
    setMergeLoading(true)
    setError('')
    setNotice('')
    setConfirmMerge(null)
    try {
      const result = await window.kg.topicMergeSuggestions()
      setMerges(result)
      setMergeTargets(
        Object.fromEntries(result.map((suggestion) => [suggestion.key, suggestion.targetId])),
      )
      if (result.length === 0) setNotice('没有发现明显重复的主题。')
    } catch (err) {
      setError(readError(err))
    } finally {
      setMergeLoading(false)
    }
  }

  function dismissMerge(key: string) {
    setDismissedMerges((current) => new Set(current).add(key))
    setConfirmMerge((current) => (current === key ? null : current))
  }

  async function mergeSuggestion(suggestion: TopicMergeSuggestion) {
    const targetId = mergeTargets[suggestion.key] ?? suggestion.targetId
    const target = suggestion.members.find((member) => member.conceptId === targetId)
    setMerging(suggestion.key)
    setError('')
    setNotice('')
    try {
      const result = await window.kg.mergeTopics(
        targetId,
        suggestion.members.map((member) => member.conceptId),
      )
      setOverview(await window.kg.topicOverview())
      const remaining = await window.kg.topicMergeSuggestions()
      setMerges(remaining)
      setMergeTargets(
        Object.fromEntries(remaining.map((item) => [item.key, item.targetId])),
      )
      setConfirmMerge(null)
      setNotice(
        `已把 ${result.merged} 个相似主题并入「${target?.name ?? '目标主题'}」`,
      )
    } catch (err) {
      setError(readError(err))
    } finally {
      setMerging(null)
    }
  }

  const visibleMerges = useMemo(
    () => (merges ?? []).filter((suggestion) => !dismissedMerges.has(suggestion.key)),
    [merges, dismissedMerges],
  )

  const filteredTopics = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    const hasCrossSource = (overview?.topics ?? []).some(
      (topic) => topic.sourceCount >= 2,
    )
    const list = (overview?.topics ?? [])
      .filter((topic) => {
        const matchesQuery =
          !trimmed ||
          topic.name.toLowerCase().includes(trimmed) ||
          (topic.type ?? '').toLowerCase().includes(trimmed)
        if (!matchesQuery) return false
        // 只在「没在搜索」且存在跨篇主题时收起单篇主题；搜索时单篇也要能命中
        if (!trimmed && hasCrossSource && topic.sourceCount < 2) return false
        return true
      })
      .sort(
        (a, b) =>
          b.sourceCount - a.sourceCount ||
          b.claimCount - a.claimCount ||
          b.coverage - a.coverage,
      )
    // 只按规范化后的全等去重（如大小写/空格差异），不做子串吞并——
    // 否则「AI」会把「AI Agent」这类正常子主题一起吞掉，相似主题交给「合并相似主题」由用户决定
    const seen = new Set<string>()
    const kept: CoverageItem[] = []
    for (const topic of list) {
      const key = topic.name.trim().toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      kept.push(topic)
    }
    return kept
  }, [overview, query])

  const TOPIC_PREVIEW = 12
  const topics = useMemo(() => {
    if (query.trim()) return filteredTopics
    return showAllTopics ? filteredTopics : filteredTopics.slice(0, TOPIC_PREVIEW)
  }, [filteredTopics, query, showAllTopics])

  return (
    <div className="main-inner topics-view">
      <div className="page-head">
        <div>
          <h1 className="page-title">主题</h1>
          <div className="page-sub">
            按主题查看相关资料、关键原文和待探索的问题。
          </div>
        </div>
        <div className="item-head-actions">
          {modeSwitch}
          {!selectedId && (
            <>
              <button
                className="btn btn-small btn-ghost"
                onClick={() => setGraphOpen((value) => !value)}
              >
                {graphOpen ? '看列表' : '看关系图'}
              </button>
              <button
                className="btn btn-small"
                disabled={mergeLoading}
                onClick={() => void loadMergeSuggestions()}
              >
                {mergeLoading ? '检查中…' : '合并相似主题'}
              </button>
            </>
          )}
          {selectedId && (
            <button className="btn btn-small btn-ghost" onClick={() => setSelectedId(null)}>
              返回主题
            </button>
          )}
        </div>
      </div>

      <Feedback message={notice} />
      {error && <div className="error">{error}</div>}

      {!selectedId && !graphOpen && visibleMerges.length > 0 && (
        <div className="panel topic-merge-panel">
          <div className="topic-merge-head">
            <div>
              <div className="topic-merge-title">
                发现 {visibleMerges.length} 组相似主题
              </div>
              <div className="hint">
                合并只改主题入口，原文和依据都会保留；旧名字会作为别名。
              </div>
            </div>
            <button className="btn btn-small btn-ghost" onClick={() => setMerges(null)}>
              关闭
            </button>
          </div>

          {visibleMerges.map((suggestion) => {
            const targetId = mergeTargets[suggestion.key] ?? suggestion.targetId
            return (
              <div className="topic-merge-row" key={suggestion.key}>
                <div className="topic-merge-members">
                  {suggestion.members.map((member) => (
                    <span
                      className={
                        member.conceptId === targetId
                          ? 'topic-merge-name target'
                          : 'topic-merge-name'
                      }
                      key={member.conceptId}
                    >
                      {member.name}
                      <span>{member.sourceCount} 篇</span>
                    </span>
                  ))}
                </div>
                <div className="topic-merge-actions">
                  <Select
                    className="topic-merge-select"
                    value={targetId}
                    options={suggestion.members.map((member) => ({
                      value: member.conceptId,
                      label: `合并到：${member.name}`,
                    }))}
                    onChange={(value) =>
                      setMergeTargets((current) => ({
                        ...current,
                        [suggestion.key]: value,
                      }))
                    }
                  />
                  {confirmMerge === suggestion.key ? (
                    <>
                      <button
                        className="btn btn-small btn-primary"
                        disabled={merging === suggestion.key}
                        onClick={() => void mergeSuggestion(suggestion)}
                      >
                        {merging === suggestion.key ? '合并中…' : '确认合并'}
                      </button>
                      <button
                        className="btn btn-small"
                        onClick={() => setConfirmMerge(null)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="btn btn-small btn-primary"
                        onClick={() => setConfirmMerge(suggestion.key)}
                      >
                        合并
                      </button>
                      <button
                        className="btn btn-small btn-ghost"
                        onClick={() => dismissMerge(suggestion.key)}
                      >
                        不是同一个
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {selectedId ? (
        detailLoading || !detail ? (
          <div className="panel topic-loading">
            {error ? '没能读取这个主题。' : '正在读取主题…'}
          </div>
        ) : (
          <TopicDetail
            detail={detail}
            onOpenItem={onOpenItem}
            onSelectRelated={setSelectedId}
            onWrite={onWrite}
            onGapFinished={() => setDetailVersion((value) => value + 1)}
          />
        )
      ) : graphOpen ? (
        graphLoading ? (
          <div className="panel topic-loading">正在整理主题关系…</div>
        ) : graph ? (
          <TopicGraphView onOpenItem={onOpenItem} graph={graph} onSelect={setSelectedId} />
        ) : (
          <div className="panel topic-loading">
            <div>主题关系没能加载。</div>
            <button className="btn btn-small" onClick={() => setGraphOpen(false)}>
              返回列表
            </button>
          </div>
        )
      ) : loading ? (
        <div className="panel topic-loading">正在归纳主题…</div>
      ) : !overview || overview.total === 0 ? (
        <div className="panel inbox-empty">
          <div className="inbox-empty-title">还没有主题。</div>
          <div className="inbox-empty-sub">
            先存几篇资料，后台消化后会按概念自动归纳，不需要手动打标签。
          </div>
        </div>
      ) : topics.length === 0 && !query.trim() ? (
        <div className="panel inbox-empty">
          <div className="inbox-empty-title">还没有跨篇的主题。</div>
          <div className="inbox-empty-sub">
            至少两篇资料都碰到的概念才会出现在这里。再存两三篇，线索会自己浮出来。
          </div>
        </div>
      ) : (
        <>
          <div className="topic-toolbar">
            <TextField
              value={query}
              onChange={setQuery}
              placeholder="搜索主题…"
            />
            <span className="hint">
              {query.trim()
                ? `命中 ${filteredTopics.length} 个主题`
                : showAllTopics
                  ? `共 ${filteredTopics.length} 个跨篇主题`
                  : `显示 ${topics.length} / 共 ${filteredTopics.length} 个跨篇主题`}
            </span>
          </div>

          {topics.length === 0 ? (
            <div className="panel topic-loading">没有匹配的主题。</div>
          ) : (
            <>
              <div className="topic-grid">
                {topics.map((topic) => (
                  <button
                    className="topic-card"
                    key={topic.conceptId}
                    onClick={() => setSelectedId(topic.conceptId)}
                  >
                    <div className="topic-card-top">
                      <span className="topic-card-name">{topic.name}</span>
                    </div>
                    <div className="topic-card-meta">
                      {topic.sourceCount} 篇资料 · {topic.claimCount} 条依据
                    </div>
                  </button>
                ))}
              </div>
              {!query.trim() && !showAllTopics && filteredTopics.length > TOPIC_PREVIEW && (
                <div className="topic-expand">
                  <button className="btn btn-small" onClick={() => setShowAllTopics(true)}>
                    展开全部（共 {filteredTopics.length} 个）
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}

function TopicDetail({
  detail,
  onOpenItem,
  onSelectRelated,
  onWrite,
  onGapFinished,
}: {
  detail: ConceptDetail
  onOpenItem: (id: string, passageId?: string) => void
  onSelectRelated: (conceptId: string) => void
  onWrite: (sourceIds: string[], topic?: string) => void
  onGapFinished: () => void
}) {
  const { concept } = detail
  const [gapBusy, setGapBusy] = useState<CoverageSlot | null>(null)
  const [gapNotice, setGapNotice] = useState('')
  const aliveRef = useRef(true)
  const runIdRef = useRef(0)
  useEffect(
    () => () => {
      aliveRef.current = false
    },
    [],
  )

  /** 等 discoveryChanged 事件说“这轮跑完了”，超时兜底；不再每 2.5s 盲轮询。 */
  function waitDiscoveryIdle(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        off()
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      const off = window.kg.onDiscoveryChanged(() => {
        void window.kg
          .discoveryOverview()
          .then((overview) => {
            if (!overview.running) finish()
          })
          .catch(finish)
      })
    })
  }

  function cancelGap() {
    runIdRef.current += 1
    setGapBusy(null)
    setGapNotice('已取消，后台这一轮跑完后结果仍会保留')
  }

  async function researchGap(slot: CoverageSlot) {
    if (gapBusy) return
    const runId = ++runIdRef.current
    setGapBusy(slot)
    setGapNotice('')
    try {
      const started = await window.kg.researchTopicGap(concept.conceptId, slot)
      if (!started.started) {
        setGapNotice(started.message ?? '暂时不能开始')
        setGapBusy(null)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 2500))
      const initial = await window.kg.discoveryOverview()
      if (!initial.running) {
        // 已经跑完了，跳过等待
      } else {
        await waitDiscoveryIdle(4 * 60_000)
      }
      if (!aliveRef.current || runId !== runIdRef.current) return
      const refreshed = await window.kg.conceptDetail(concept.conceptId)
      if (!aliveRef.current || runId !== runIdRef.current) return
      setGapNotice(
        refreshed?.concept.filled.includes(slot)
          ? `已补上「${SLOT_LABELS[slot]}」`
          : `这一轮没有找到能补「${SLOT_LABELS[slot]}」的资料`,
      )
      onGapFinished()
    } catch (err) {
      if (runId === runIdRef.current) setGapNotice(readError(err))
    } finally {
      if (runId === runIdRef.current) setGapBusy(null)
    }
  }

  return (
    <div className="topic-detail">
      <Feedback message={gapNotice} />
      <div className="topic-detail-head">
        <div>
          <h2 className="topic-detail-name">{concept.name}</h2>
          <div className="topic-detail-meta">
            {typeLabel(concept.type)} · {concept.sourceCount} 篇资料 ·{' '}
            {concept.claimCount} 条依据
          </div>
        </div>
        <div className="topic-detail-side">
          {detail.sources.length > 0 && (
            <button
              className="btn btn-small btn-primary"
              onClick={() =>
                onWrite(
                  detail.sources.map((source) => source.id),
                  concept.name,
                )
              }
            >
              用这些资料写文章
            </button>
          )}
        </div>
      </div>

      <div className="topic-slots">
        {SLOT_ORDER.map((slot) => {
          const filled = concept.filled.includes(slot)
          if (filled) {
            return (
              <div className="topic-slot on" key={slot}>
                <div>
                  <div className="topic-slot-name">
                    {SLOT_LABELS[slot]}<span className="topic-slot-dot" />
                  </div>
                  <div className="topic-slot-hint">已覆盖</div>
                </div>
              </div>
            )
          }
          return (
            <button
              type="button"
              className="topic-slot topic-slot-action"
              key={slot}
              disabled={gapBusy !== null}
              onClick={() => void researchGap(slot)}
            >
              <div>
                <div className="topic-slot-name">
                  {SLOT_LABELS[slot]}
                  <span className="topic-slot-action-label">
                    {gapBusy === slot ? '正在找…' : gapBusy ? '等待中…' : '补这块'}
                  </span>
                </div>
                <div className="topic-slot-hint">{SLOT_HINTS[slot]}</div>
              </div>
            </button>
          )
        })}
        {gapBusy && (
          <button className="btn btn-small btn-ghost" onClick={cancelGap}>
            取消等待
          </button>
        )}
      </div>

      <div className="topic-columns">
        <section className="panel topic-panel">
          <div className="section-label">哪些资料讲过</div>
          {detail.sources.length === 0 ? (
            <div className="hint">暂时没有可显示的资料。</div>
          ) : (
            detail.sources.map((source) => (
              <button
                className="topic-source"
                key={source.id}
                onClick={() => onOpenItem(source.id)}
              >
                <span className="topic-source-title">
                  {source.titleZh || source.title || source.uri}
                </span>
                <span className="topic-source-meta">{source.claimCount} 条依据</span>
              </button>
            ))
          )}
        </section>

        <section className="panel topic-panel">
          <div className="section-label">关键原文</div>
          {detail.claims.length === 0 ? (
            <div className="hint">暂时没有可用于展示的原文。</div>
          ) : (
            detail.claims.map((claim) => (
              <button
                className="topic-claim"
                key={claim.claimId}
                onClick={() => onOpenItem(claim.sourceId, claim.passageId)}
              >
                <span className="topic-claim-quote"><InlineText text={claim.quote} /></span>
                <span className="topic-claim-meta">
                  {claim.sourceTitle ?? claim.sourceUri}
                </span>
              </button>
            ))
          )}
        </section>
      </div>

      {detail.related.length > 0 && (
        <section className="panel topic-panel">
          <div className="section-label">相关主题</div>
          <div className="topic-related">
            {detail.related.map((item) => (
              <button
                className="topic-related-chip"
                key={item.conceptId}
                onClick={() => onSelectRelated(item.conceptId)}
              >
                <span>{item.name}</span>
                <span className="topic-related-meta">
                  {item.sharedSources} 篇共同出现
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

function typeLabel(type: string | null): string {
  if (!type) return '主题'
  return TYPE_LABELS[type] ?? type
}

