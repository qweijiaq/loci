import { Feedback } from './Feedback.js'
import { answerHeading, citationSummary, exactExcerpt, possibleContrast, type AnswerOrigin } from '../../shared/evidence.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type {
  AskScope,
  ClaimEvidence,
  ResearchAddedSource,
  ResearchCandidate,
} from '../../shared/models.js'
import type { AskEvent } from '../../shared/protocol.js'
import { TextArea } from './controls.js'
import { InlineText, MarkdownAnswer } from './Markdown.js'
import { EvidenceDrawer } from './ui.js'
import { readError, sourceLabel } from '../lib.js'

const FOLLOW_UPS = ['这个结论有原文依据吗？', '有哪些相反的说法？', '还缺什么资料？']

interface DoneInfo {
  origin: AnswerOrigin
  sufficient: boolean
  missing: string
  elapsedMs: number
  model?: string
}

interface EvidenceGroup {
  sourceId: string
  title: string
  relation: 'primary' | 'related'
  items: ClaimEvidence[]
}

interface ConflictPair {
  left: ClaimEvidence
  right: ClaimEvidence
}

export function AnswerView({
  question,
  scope,
  compareIds,
  writeIds,
  autoResearch = false,
  hasConnection = true,
  onOpenSettings,
  onOpenSource,
  onBack,
  onFollowUp,
  onOpenNote,
}: {
  question: string
  scope?: AskScope
  /** 多选对比：由 App 传入，答案页自己发起对比流。 */
  compareIds?: string[]
  writeIds?: string[]
  /** 证据不足时自动跑一轮深度研究 */
  autoResearch?: boolean
  hasConnection?: boolean
  onOpenSettings?: () => void
  onOpenSource?: (id: string, passageId?: string) => void
  onBack: () => void
  onFollowUp: (question: string, scope?: AskScope) => void
  onOpenNote?: (id: string) => void
}) {
  const [claims, setClaims] = useState<ClaimEvidence[]>([])
  const [answer, setAnswer] = useState('')
  const [streaming, setStreaming] = useState(true)
  const [done, setDone] = useState<DoneInfo | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [drawer, setDrawer] = useState<ClaimEvidence | null>(null)
  const [followUp, setFollowUp] = useState('')
  const [onlyThis, setOnlyThis] = useState(false)
  const [threadId, setThreadId] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const [researching, setResearching] = useState(false)
  const [researchStage, setResearchStage] = useState('')
  const [researchQueries, setResearchQueries] = useState<string[]>([])
  const [researchCandidates, setResearchCandidates] = useState<ResearchCandidate[]>([])
  const [researchIngest, setResearchIngest] = useState<{
    index: number
    total: number
    title: string
  } | null>(null)
  const [researchAdded, setResearchAdded] = useState<ResearchAddedSource[] | null>(null)
  const [researchError, setResearchError] = useState('')
  const [researchDepth, setResearchDepth] = useState(0)
  const [feedbackBusy, setFeedbackBusy] = useState(false)
  const [feedbackValue, setFeedbackValue] = useState<-1 | 1 | null>(null)

  const [stopping, setStopping] = useState(false)
  const [stoppingResearch, setStoppingResearch] = useState(false)
  const stopRequested = useRef(false)
  const stopResearchRequested = useRef(false)
  const seqRef = useRef(0)
  const answerRef = useRef('')
  const researchSeqRef = useRef(0)
  const autoResearchTriggered = useRef(false)
  const activeScopeRef = useRef<AskScope | undefined>(scope)

  const baseSourceId =
    scope?.sourceId ?? (scope?.sourceIds?.length === 1 ? scope.sourceIds[0] : undefined)
  const isCompare = Boolean(compareIds && compareIds.length > 1)
  const isWrite = Boolean(writeIds && writeIds.length > 1)
  const sinceDays = scope?.sinceDays
  const canToggle = Boolean(baseSourceId) && !isCompare && !isWrite && !sinceDays
  const scopeMode = isWrite
    ? 'write'
    : isCompare
      ? 'compare'
      : baseSourceId
        ? 'single'
        : 'global'

  const scopeLabel = isWrite
    ? `写作 · ${writeIds?.length ?? 0} 篇`
    : isCompare
    ? `对比 · ${compareIds?.length ?? 0} 篇`
    : sinceDays
      ? `最近 ${sinceDays} 天`
      : baseSourceId
        ? '单篇'
        : '全局'
  const scopeHint = isWrite
    ? '基于这些资料写一篇带引用的文章'
    : isCompare
    ? '这几篇资料的说法并列展示'
    : sinceDays
      ? `检索最近 ${sinceDays} 天存入的资料`
      : baseSourceId
        ? onlyThis
          ? '只检索这一篇'
          : '这一篇 + 相关篇'
        : '检索你存过的全部资料'

  const scopeKey = JSON.stringify(scope ?? null)
  const compareKey = (compareIds ?? []).join(',')

  async function stopAnswer() {
    const seq = seqRef.current
    setStopping(true)
    stopRequested.current = true
    if (!seq) return // 正在等主进程分配序号，拿到后再中止。
    try {
      const stopped = await window.kg.cancelAsk(seq)
      if (seqRef.current !== seq) return
      if (stopped) {
        seqRef.current = -1
        setStreaming(false)
        setNotice('已停止回答，未写入研究记录')
      }
    } catch (err) {
      if (seqRef.current === seq) setError(readError(err))
    } finally {
      stopRequested.current = false
      setStopping(false)
    }
  }

  async function stopResearch() {
    const seq = researchSeqRef.current
    setStoppingResearch(true)
    stopResearchRequested.current = true
    if (!seq) return
    try {
      const stopped = await window.kg.cancelResearch(seq)
      if (researchSeqRef.current !== seq) return
      if (stopped) {
        researchSeqRef.current = -1
        setResearching(false)
        setResearchStage('')
        setResearchIngest(null)
        setResearchDepth(v => Math.max(0, v - 1))
        setNotice('已停止后续研究，已开始的采集可能仍会完成')
      }
    } catch (err) {
      if (seq === researchSeqRef.current) setResearchError(readError(err))
    } finally {
      stopResearchRequested.current = false
      setStoppingResearch(false)
    }
  }

  // 先订阅，再由下面的 effect 发起流；避免事件早于订阅到达。
  useEffect(() => {
    const off = window.kg.onAskEvent((event: AskEvent) => {
      if (event.seq !== seqRef.current) return

      if (event.type === 'notice') {
        setNotice(event.message)
        return
      }

      if (event.type === 'evidence') {
        answerRef.current = ''
        setAnswer('')
        setDone(null)
        setClaims(event.claims)
        setStreaming(true)
        return
      }

      if (event.type === 'delta') {
        answerRef.current += event.text
        setAnswer(answerRef.current)
        return
      }

      if (event.type === 'done') {
        const final = event.answer || answerRef.current
        answerRef.current = final
        setAnswer(final)
        setDone({
          origin: event.origin,
          sufficient: event.sufficient,
          missing: event.missing,
          elapsedMs: event.elapsedMs,
          model: event.model,
        })
        setThreadId(event.threadId ?? null)
        if (!event.threadId) setNotice('回答已生成，但未能保存到研究记录。可先另存为笔记。')
        setStreaming(false)
        return
      }

      setError(event.message)
      setStreaming(false)
    })
    return off
  }, [])

  useEffect(() => {
    let cancelled = false
    seqRef.current = 0
    researchSeqRef.current = 0
    stopRequested.current = false
    stopResearchRequested.current = false
    setStopping(false)
    setStoppingResearch(false)
    answerRef.current = ''
    setClaims([])
    setAnswer('')
    setDone(null)
    setError('')
    setNotice('')
    setStreaming(true)
    setOnlyThis(false)
    activeScopeRef.current = scope
    setThreadId(null)
    setSaved(false)
    setSaving(false)
    setDrawer(null)
    setResearching(false)
    setResearchStage('')
    setResearchQueries([])
    setResearchCandidates([])
    setResearchIngest(null)
    setResearchAdded(null)
    setResearchError('')
    setResearchDepth(0)
    autoResearchTriggered.current = false

    void (async () => {
      // StrictMode 的第一次挂载会立即撤销，不能因此重复发起模型请求。
      await Promise.resolve()
      if (cancelled) return
      try {
        const seq =
          compareIds && compareIds.length > 0
            ? await window.kg.compareSources(compareIds)
            : await window.kg.askInScope(question, scope)
        if (cancelled) { await window.kg.cancelAsk(seq); return }
        seqRef.current = seq
        if (stopRequested.current) await stopAnswer()
      } catch (err) {
        if (!cancelled) {
          setError(readError(err))
          setStreaming(false)
          setStopping(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
    // scope / compareIds 用稳定字符串作为依赖，避免每次渲染重新发起。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question, scopeKey, compareKey, retryTick])

  const restart = useCallback(
    async (nextScope: AskScope | undefined, nextOnly: boolean) => {
      stopRequested.current = false
      setStopping(false)
      seqRef.current = 0
      answerRef.current = ''
      activeScopeRef.current = nextScope
      setOnlyThis(nextOnly)
      setClaims([])
      setAnswer('')
      setDone(null)
      setError('')
      setNotice('')
      setStreaming(true)
      setThreadId(null)
      setSaved(false)
      setSaving(false)
      setDrawer(null)
      try {
        const seq = await window.kg.askInScope(question, nextScope)
        seqRef.current = seq
        if (stopRequested.current) await stopAnswer()
      } catch (err) {
        setError(readError(err))
        setStreaming(false)
      }
    },
    [question],
  )

  useEffect(() => {
    const off = window.kg.onResearchEvent((event) => {
      if (event.seq !== researchSeqRef.current) return

      if (event.type === 'status') {
        setResearchStage(event.message ?? '')
        return
      }
      if (event.type === 'queries') {
        setResearchQueries(event.queries ?? [])
        return
      }
      if (event.type === 'candidates' || event.type === 'selected') {
        setResearchCandidates(event.candidates ?? [])
        return
      }
      if (event.type === 'ingest') {
        setResearchIngest({
          index: event.index ?? 0,
          total: event.total ?? 0,
          title: event.candidate?.title ?? '',
        })
        return
      }
      if (event.type === 'error') {
        setResearching(false)
        setResearchStage('')
        setResearchIngest(null)
        setResearchError(event.message ?? '深度研究失败')
        return
      }
      if (event.type === 'done') {
        setResearching(false)
        setResearchStage('')
        setResearchIngest(null)
        const added = event.added ?? []
        setResearchAdded(added)
        if (event.failed) setResearchError(`${event.failed} 份资料未能收下，成功收下 ${added.length} 份`)
        if (added.length > 0) {
          void restart(expandResearchScope(activeScopeRef.current, added), false)
        }
      }
    })
    return off
  }, [restart])

  useEffect(() => {
    if (!threadId) {
      setFeedbackValue(null)
      return
    }
    let cancelled = false
    void window.kg
      .feedback('thread', threadId)
      .then((value) => {
        if (!cancelled && (value === 1 || value === -1)) setFeedbackValue(value)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [threadId])

  async function sendFeedback(value: -1 | 1) {
    if (!threadId) return
    if (feedbackBusy) return
    setFeedbackBusy(true)
    setError('')
    try {
      if (!await window.kg.saveFeedback('thread', threadId, value)) {
        throw new Error('内容已移走或不存在，评价未保存')
      }
      setFeedbackValue(value)
      setNotice(value === 1 ? '已记录：这个答案有帮助' : '已记录：这个答案不太有帮助')
    } catch (err) {
      setError(readError(err))
    } finally {
      setFeedbackBusy(false)
    }
  }

  async function startResearch() {
    if (researching || streaming || !done || researchDepth >= 2) return
    setResearchDepth((value) => value + 1)
    setResearching(true)
    setResearchStage('正在准备深度研究…')
    setResearchQueries([])
    setResearchCandidates([])
    setResearchIngest(null)
    setResearchAdded(null)
    setResearchError('')
    try {
      researchSeqRef.current = 0
      stopResearchRequested.current = false
      setStoppingResearch(false)
      const seq = await window.kg.startResearch(
        question,
        activeScopeRef.current,
        done.missing || undefined,
      )
      researchSeqRef.current = seq
      if (stopResearchRequested.current) await stopResearch()
    } catch (err) {
      setResearching(false)
      setResearchError(readError(err))
    }
  }

  useEffect(() => {
    if (
      !autoResearch ||
      isCompare ||
      isWrite ||
      !done ||
      done.sufficient ||
      done.origin === 'interrupted' ||
      done.origin === 'fallback' ||
      researchDepth > 0 ||
      researching ||
      streaming ||
      autoResearchTriggered.current
    ) {
      return
    }
    autoResearchTriggered.current = true
    setNotice('证据不足，正在自动补资料…')
    const timer = window.setTimeout(() => {
      void startResearch()
    }, 700)
    return () => window.clearTimeout(timer)
  }, [
    autoResearch,
    isCompare,
    isWrite,
    done,
    researchDepth,
    researching,
    streaming,
  ])

  function toggleOnlyThis() {
    if (!canToggle) return
    const nextOnly = !onlyThis
    const nextScope: AskScope = nextOnly
      ? { sourceId: baseSourceId }
      : scope ?? { sourceId: baseSourceId, includeRelated: true }
    void restart(nextScope, nextOnly)
  }

  const groups = useMemo<EvidenceGroup[]>(() => {
    const map = new Map<string, EvidenceGroup>()
    for (const claim of claims) {
      const group = map.get(claim.sourceId)
      if (group) {
        group.items.push(claim)
        if ((claim.scope ?? 'primary') === 'related') group.relation = 'related'
        continue
      }
      map.set(claim.sourceId, {
        sourceId: claim.sourceId,
        title: claim.sourceTitle || sourceLabel(claim.sourceUri),
        relation: claim.scope === 'related' ? 'related' : 'primary',
        items: [claim],
      })
    }
    return [...map.values()]
  }, [claims])

  const conflicts = useMemo(() => collectConflicts(claims), [claims])
  const noteSourceIds = useMemo(() => {
    const ids = Array.from(new Set(claims.map((claim) => claim.sourceId)))
    if (ids.length > 0) return ids
    return baseSourceId ? [baseSourceId] : []
  }, [claims, baseSourceId])

  async function saveAsNote() {
    if (!answer.trim() || saving || saved) return
    setSaving(true)
    setError('')
    try {
      const id = await window.kg.saveNote({
        title: question.slice(0, 120),
        body: formatAnswerWithReferences(answer, claims),
        sourceIds: noteSourceIds,
        threadId: threadId ?? undefined,
      })
      setSavedNoteId(id)
      setSaved(true)
      setNotice('')
    } catch (err) {
      setError(readError(err))
    } finally {
      setSaving(false)
    }
  }

  function submitFollowUp(value = followUp) {
    const trimmed = value.trim()
    if (!trimmed) return
    const nextScope = onlyThis && baseSourceId ? { sourceId: baseSourceId } : scope
    onFollowUp(trimmed, nextScope)
    setFollowUp('')
  }

  return (
    <div className="main-inner answer-view">
      <div className="answer-hero">
        <div className="answer-hero-main">
          <div className="answer-eyebrow">
            <span className="answer-scope">{scopeLabel}</span>
            <span className="answer-scope-hint">{scopeHint}</span>
            {canToggle && (
              <button
                type="button"
                className={onlyThis ? 'scope-toggle on' : 'scope-toggle'}
                aria-pressed={onlyThis}
                onClick={toggleOnlyThis}
              >
                只看这一篇
              </button>
            )}
          </div>
          <h1 className="answer-question">{question}</h1>
        </div>
        <button className="btn btn-small btn-ghost answer-back" onClick={onBack}>
          返回
        </button>
      </div>

      {!hasConnection && (
        <div className="panel today-model-banner">
          <span>当前可检索已存资料。连接模型后，可根据这些依据生成综合回答。</span>
          {onOpenSettings && (
            <button className="btn btn-small btn-primary" onClick={onOpenSettings}>
              去连接模型
            </button>
          )}
        </div>
      )}
      <Feedback message={notice} />
      {error && (
        <div className="error answer-error">
          <span>{error}</span>
          <button className="btn btn-small" onClick={() => setRetryTick((value) => value + 1)}>
            重试
          </button>
        </div>
      )}

      <div className={done ? 'panel answer-card answer-done' : 'panel answer-card'}>
        <div className="answer-head">
          <span className="answer-label" role="status">
            {streaming ? answer ? '正在成文…' : claims.length ? '正在核对依据…' : '正在检索…' : done ? answerHeading[done.origin] : '已停止'}
          </span>
          {done && <span className="hint">{citationSummary(answer, claims, conflicts.length, done.origin).label}</span>}
          {done && (done.origin === 'interrupted' || done.origin === 'fallback') && (
            <button className="btn btn-small btn-ghost" onClick={() => setRetryTick(value => value + 1)}>
              重新生成
            </button>
          )}
          {streaming && (
            <button
              className="btn btn-small btn-ghost"
              disabled={stopping}
              onClick={() => void stopAnswer()}
            >
              {stopping ? '正在停止…' : '停止'}
            </button>
          )}
        </div>

        <div className="answer-body">
          {answer ? (
            <MarkdownAnswer text={answer} claims={claims} onCite={setDrawer} />
          ) : (
            <p className="answer-placeholder">
              {streaming ? '正在根据原文整理答案…' : '还没有生成答案。'}
            </p>
          )}
          {streaming && <span className="stream-cursor" />}
        </div>

        {done && !done.sufficient && (
          <div className="answer-uncertain">
            <span className="answer-uncertain-label">还不确定</span>
            <span>{done.missing || '现有资料还不足以给出确定答案。'}</span>
          </div>
        )}
        {done && threadId && (
          <div className="item-feedback answer-feedback">
            <span>这个答案有帮助吗？</span>
            <button
              disabled={feedbackBusy}
              aria-pressed={feedbackValue === 1}
              className={feedbackValue === 1 ? 'active' : ''}
              onClick={() => void sendFeedback(1)}
            >
              有帮助
            </button>
            <button
              disabled={feedbackBusy}
              aria-pressed={feedbackValue === -1}
              className={feedbackValue === -1 ? 'active' : ''}
              onClick={() => void sendFeedback(-1)}
            >
              没帮助
            </button>
          </div>
        )}
      </div>

      {!isCompare && !isWrite && (done || researching || researchAdded || researchError) && (
        <div className="panel answer-research">
          <div className="answer-research-head">
            <div>
              <div className="answer-research-title">AI 找资料</div>
              <div className="hint">
                去公开来源找几篇，补上当前答案的缺口。
                {researchDepth > 0 ? ` · 已深挖 ${researchDepth}/2 轮` : ''}
              </div>
            </div>
            <button
              className="btn btn-small"
              disabled={stoppingResearch || (!researching && (!done || streaming || researchDepth >= 2))}
              onClick={() => void (researching ? stopResearch() : startResearch())}
            >
              {stoppingResearch ? '正在停止…' : researching ? '停止研究' : researchDepth >= 2
                ? '已深挖两轮'
                : researchAdded ? '继续深挖' : '深度研究'}
            </button>
          </div>

          {researchError && <div className="error">{researchError}</div>}

          {researching && (
            <div className="answer-research-progress">
              {researchStage && (
                <div className="answer-research-stage">{researchStage}</div>
              )}
              {researchQueries.length > 0 && (
                <div className="answer-research-queries">
                  {researchQueries.map((item) => (
                    <span className="answer-research-query" key={item}>
                      {item}
                    </span>
                  ))}
                </div>
              )}
              {researchCandidates.length > 0 && (
                <div className="answer-research-candidates">
                  {researchCandidates.slice(0, 8).map((candidate) => (
                    <div className="answer-research-candidate" key={candidate.id}>
                      <span className="answer-research-source">{candidate.source}</span>
                      <span className="answer-research-candidate-title">
                        <span>{candidate.titleZh || candidate.title}</span>
                        {candidate.titleZh && (
                          <span className="answer-research-original">{candidate.title}</span>
                        )}
                      </span>
                      {candidate.reason && (
                        <span className="answer-research-reason">{candidate.reason}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {researchIngest && (
                <div className="hint">
                  正在消化 {researchIngest.index}/{researchIngest.total}：
                  {researchIngest.title}
                </div>
              )}
            </div>
          )}

          {researchAdded && (
            <div className="answer-research-result">
              {researchAdded.length === 0
                ? '没有找到足够相关的新资料。'
                : researchAdded.some((item) => !item.duplicate)
                  ? `新增 ${researchAdded.filter((item) => !item.duplicate).length} 篇资料，已用新证据重新回答。`
                  : `找到的 ${researchAdded.length} 篇已经在库里，已用现有资料重新回答。`}
              {researchAdded.length > 0 && (
                <div className="answer-research-added">
                  {researchAdded.map((item) => (
                    <span className="answer-research-added-item" key={item.sourceId}>
                      {item.title}
                      {item.duplicate ? '（已存在）' : ''}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="conflict-box">
          <div className="conflict-title">对照阅读</div>
          {conflicts.map((pair, index) => (
            <div className="conflict-row" key={`${pair.left.claimId}-${pair.right.claimId}-${index}`}>
              <div className="conflict-side">
                <span className="conflict-badge">{badge(pair.left, scopeMode)}</span>
                <p><InlineText text={pair.left.quote} /></p>
                <button className="conflict-source btn btn-ghost btn-small" onClick={() => setDrawer(pair.left)}>
                  {pair.left.sourceTitle || sourceLabel(pair.left.sourceUri)}
                  <span aria-hidden="true">↗</span>
                </button>
              </div>
              <span className="conflict-vs" aria-hidden="true">与</span>
              <div className="conflict-side">
                <span className="conflict-badge">{badge(pair.right, scopeMode)}</span>
                <p><InlineText text={pair.right.quote} /></p>
                <button className="conflict-source btn btn-ghost btn-small" onClick={() => setDrawer(pair.right)}>
                  {pair.right.sourceTitle || sourceLabel(pair.right.sourceUri)}
                  <span aria-hidden="true">↗</span>
                </button>
              </div>
            </div>
          ))}
          <div className="conflict-note">这些段落的措辞不同，可结合上下文核对含义。</div>
        </div>
      )}

      {groups.length > 0 && (
        <>
          <div className="section-label">
            依据{streaming ? '（已检索到，正文生成中）' : ''}
          </div>
          <div className="answer-evidence-groups">
            {groups.map((group) => (
              <div className="answer-evidence-group" key={group.sourceId}>
                <div className="answer-evidence-head">
                  <span
                    className={
                      group.relation === 'related'
                        ? 'answer-evidence-badge related'
                        : 'answer-evidence-badge primary'
                    }
                  >
                    {evidenceLabel(group.relation, scopeMode)}
                  </span>
                  <span className="answer-evidence-source">{group.title}</span>
                </div>
                {group.items.map((claim) => (
                  <button
                    type="button"
                    className="answer-evidence"
                    key={claim.claimId}
                    onClick={() => setDrawer(claim)}
                  >
                    <span className="answer-evidence-quote">“<InlineText text={claim.quote} />”</span>
                    <span className="answer-evidence-meta">
                      {exactExcerpt(claim)?claim.kind==='opinion'?'作者观点 · ':'原文摘录 · ':'引文待核实 · '}
                      {claim.page ? `第 ${claim.page} 页 · ` : ''}
                      {claim.corroborationCount > 0
                        ? `${claim.corroborationCount} 个来源佐证`
                        : '点击查看原文'}
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </>
      )}

      <div className="answer-footer">
        <div className="answer-actions">
          <button
            type="button"
            className={saved ? 'btn btn-small save-note saved' : 'btn btn-small btn-primary save-note'}
            disabled={!answer.trim() || saving || saved}
            onClick={() => void saveAsNote()}
          >
            {saved ? '已保存为笔记' : saving ? '保存中…' : '保存为笔记'}
          </button>
          <button
            type="button"
            className="btn btn-small"
            disabled={!answer.trim()}
            onClick={() => {
              void navigator.clipboard
                .writeText(formatAnswerWithReferences(answer, claims))
                .then(() => setNotice('已复制 Markdown'))
                .catch(() => setNotice('复制失败，请手动选择文本'))
            }}
          >
            复制 Markdown
          </button>
          {saved && savedNoteId && onOpenNote && (
            <button
              type="button"
              className="btn btn-small btn-ghost"
              onClick={() => onOpenNote(savedNoteId)}
            >
              查看笔记 →
            </button>
          )}
          <span className="hint" role="status">
            {saved ? '引用与依据已保留在笔记末尾。' : '笔记会保留引用，可以在「笔记」里找到。'}
          </span>
        </div>

        <div className="answer-followup">
          <TextArea
            className="answer-followup-input"
            value={followUp}
            onChange={setFollowUp}
            placeholder="继续追问，比如：这个结论有原文依据吗？"
            minHeight={76}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                submitFollowUp()
              }
            }}
          />
          <div className="answer-followup-actions">
            <span className="hint">{scopeHint} · ⌘ + Enter</span>
            <button
              type="button"
              className="btn btn-small btn-primary"
              disabled={!followUp.trim()}
              onClick={() => submitFollowUp()}
            >
              继续追问
            </button>
          </div>
        </div>

        <div className="followup-suggestions">
          {FOLLOW_UPS.map((text) => (
            <button
              type="button"
              className="followup-suggestion"
              key={text}
              onClick={() => submitFollowUp(text)}
            >
              {text}
            </button>
          ))}
        </div>
      </div>

      <EvidenceDrawer claim={drawer} onClose={() => setDrawer(null)} onOpenSource={onOpenSource} />
    </div>
  )
}

function evidenceLabel(
  relation: 'primary' | 'related',
  mode: 'single' | 'compare' | 'global' | 'write',
): string {
  if (mode === 'global') return '[来源]'
  if (mode === 'compare') return '[对比]'
  if (mode === 'write') return '[资料]'
  return relation === 'related' ? '[相关]' : '[本篇]'
}

function badge(
  claim: ClaimEvidence,
  mode: 'single' | 'compare' | 'global' | 'write',
): string {
  return evidenceLabel(claim.scope === 'related' ? 'related' : 'primary', mode)
}

function collectConflicts(claims: ClaimEvidence[]): ConflictPair[] {
  const pairs: ConflictPair[] = []
  for (let i = 0; i < claims.length; i++) {
    for (let j = i + 1; j < claims.length; j++) {
      const left = claims[i]!
      const right = claims[j]!
      if (left.sourceId === right.sourceId) continue
      if (!exactExcerpt(left) || !exactExcerpt(right)) continue
      if (!possibleContrast(left.quote, right.quote)) continue
      pairs.push({ left, right })
      if (pairs.length >= 3) return pairs
    }
  }
  return pairs
}

/** 把内部 [claim:id] 转成 [1][2]… 并在文末补「参考依据」，供复制/存笔记外部使用。 */
function formatAnswerWithReferences(
  text: string,
  claims: Array<{ claimId: string; quote: string; sourceTitle?: string | null }>,
): string {
  const byId = new Map(claims.map((claim) => [claim.claimId, claim]))
  const order: string[] = []
  const body = text.replace(/\[claim:([A-Za-z0-9_-]+)\]/g, (_match, id: string) => {
    let index = order.indexOf(id)
    if (index === -1) {
      order.push(id)
      index = order.length - 1
    }
    return `[${index + 1}]`
  })
  if (order.length === 0) return body.trim()
  const refs = order.map((id, index) => {
    const claim = byId.get(id)
    if (!claim) return `${index + 1}. （原依据已不可用）`
    const source = claim.sourceTitle ? ` — ${claim.sourceTitle}` : ''
    return `${index + 1}. ${claim.quote}${source}`
  })
  return `${body.trim()}\n\n## 参考依据\n\n${refs.join('\n')}`
}

function expandResearchScope(
  scope: AskScope | undefined,
  added: ResearchAddedSource[],
): AskScope | undefined {
  if (!scope) return undefined
  if (scope.sinceDays) return scope
  const ids = new Set<string>([
    ...(scope.sourceIds ?? []),
    ...(scope.sourceId ? [scope.sourceId] : []),
    ...added.map((item) => item.sourceId),
  ])
  if (ids.size === 0) return scope
  return { sourceIds: [...ids], includeRelated: true }
}

