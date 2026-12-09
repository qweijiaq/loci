import { useCallback, useEffect, useRef, useState } from 'react'

import type {
  AskScope,
  ClaimEvidence,
  DigestItem,
  ItemDetail,
  Judgment,
  NoteSummary,
  ReportDoc,
  SourceDigest,
  SourceKind,
  SourceLinkView,
  SourceStatus,
} from '../../shared/models.js'
import { ArticleMarkdown } from './ArticleMarkdown.js'
import { TextArea, TextField } from './controls.js'
import { EvidenceDrawer } from './ui.js'
import { KIND_LABELS, STATUS_LABELS, readError, relativeTime } from '../lib.js'



type DigestKind = 'learning' | 'fact' | 'opinion'

export function ItemView({
  sourceId,
  focusPassageId,
  startReading = false,
  onBack,
  onAsk,
  onOpenItem,
  onOpenNote,
  onOpenWeekly,
}: {
  sourceId: string
  focusPassageId?: string
  startReading?: boolean
  onBack: () => void
  onAsk: (question: string, scope: AskScope) => void
  onOpenItem?: (id: string) => void
  onOpenNote?: (id: string) => void
  onOpenWeekly?: () => void
}) {
  const [activeId, setActiveId] = useState(sourceId)
  const [detail, setDetail] = useState<ItemDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [drawer, setDrawer] = useState<ClaimEvidence | null>(null)
  const [followUp, setFollowUp] = useState('')
  const [viewMode, setViewMode] = useState<'report' | 'reader' | 'digest'>(() =>
    startReading || focusPassageId ? 'reader' : 'report',
  )
  const [passagesOpen, setPassagesOpen] = useState(
    startReading || Boolean(focusPassageId),
  )
  const [readerMode, setReaderMode] = useState<'original' | 'zh' | 'bilingual'>(() => {
    const saved = localStorage.getItem('kg.readerMode')
    return saved === 'zh' || saved === 'bilingual' ? saved : 'original'
  })
  const [translating, setTranslating] = useState(false)
  const [translationProgress, setTranslationProgress] = useState('')
  const [currentPassageId, setCurrentPassageId] = useState<string | null>(null)
  const [pointsOpen, setPointsOpen] = useState(false)
  const [reportBusy, setReportBusy] = useState(false)
  const [feedbackValue, setFeedbackValue] = useState<-1 | 1 | null>(null)
  const restoredReadingRef = useRef<string | null>(null)
  const [originalQuery, setOriginalQuery] = useState('')
  // 音视频整理稿优先展示；切到逐段原稿后记住选择
  const [showRawTranscript, setShowRawTranscript] = useState(false)
  const [selectedQuote, setSelectedQuote] = useState('')
  const [notePickerOpen, setNotePickerOpen] = useState(false)
  const [pickerNotes, setPickerNotes] = useState<NoteSummary[]>([])
  const [pickerQuery, setPickerQuery] = useState('')
  const [newNoteTitle, setNewNoteTitle] = useState('')
  const [noteBusy, setNoteBusy] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [notice, setNotice] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  // 三处手改：原文 / 导读 / 精读。各自独立的编辑草稿与编辑态。
  const [editMode, setEditMode] = useState<'body' | 'digest' | 'report' | null>(null)
  const [bodyDraft, setBodyDraft] = useState('')
  const [digestDraft, setDigestDraft] = useState('')
  const [reportDraft, setReportDraft] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [confirmRegen, setConfirmRegen] = useState<'digest' | 'report' | null>(null)

  useEffect(() => {
    setActiveId(sourceId)
    setSelectedQuote('')
    setViewMode(startReading || focusPassageId ? 'reader' : 'digest')
    setPassagesOpen(startReading || Boolean(focusPassageId))
    setCurrentPassageId(null)
    restoredReadingRef.current = null
  }, [sourceId, focusPassageId, startReading])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setPointsOpen(false)
    void (async () => {
      try {
        const next = await window.kg.itemDetail(activeId)
        if (cancelled) return
        setDetail(next)
        // 没有精读报告时，报告视图退回要点视图
        if (!next.report) {
          setViewMode((current) => (current === 'report' ? 'digest' : current))
        }
      } catch (err) {
        if (!cancelled) setError(readError(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [activeId, reloadKey])

  const openClaim = useCallback(async (claimId: string) => {
    try {
      const claim = await window.kg.claim(claimId)
      if (claim) setDrawer(claim)
    } catch {
      /* 依据打不开时不打断阅读 */
    }
  }, [])

  const openRelated = useCallback(
    (id: string) => {
      setDrawer(null)
      setFollowUp('')
      setPassagesOpen(false)
      setNotice('')
      if (onOpenItem) onOpenItem(id)
      else setActiveId(id)
    },
    [onOpenItem],
  )

  const retry = useCallback(async () => {
    setRetrying(true)
    setError('')
    setNotice('')
    try {
      await window.kg.retrySource(activeId)
      setNotice('已重新排队，稍后会再试一次')
      await new Promise((resolve) => setTimeout(resolve, 700))
      setReloadKey((key) => key + 1)
    } catch (err) {
      setError(readError(err))
    } finally {
      setRetrying(false)
    }
  }, [activeId])

  const regenerate = useCallback(async () => {
    setRegenerating(true)
    setError('')
    setNotice('')
    try {
      const result = await window.kg.regenerateDigest(activeId)
      setNotice(result.ok ? '导读已经重新理好' : '这次没理好，原文还在，可以稍后再试')
      setReloadKey((key) => key + 1)
    } catch (err) {
      setError(readError(err))
    } finally {
      setRegenerating(false)
    }
  }, [activeId])

  const makeReport = useCallback(async () => {
    setReportBusy(true)
    setError('')
    try {
      const result = await window.kg.generateReportNow(activeId)
      if (result.ok) {
        setReloadKey((key) => key + 1)
        setNotice('精读报告已生成')
      } else {
        setError(result.message ?? '报告生成失败，可以稍后重试')
      }
    } catch (err) {
      setError(readError(err))
    } finally {
      setReportBusy(false)
    }
  }, [activeId])

  // —— 手改：原文 / 导读 / 精读 ——
  const startEdit = useCallback(() => {
    if (!detail) return
    if (viewMode === 'reader') {
      setBodyDraft(detail.bodyOverride ?? detail.transcriptClean ?? '')
      setEditMode('body')
    } else if (viewMode === 'digest') {
      const dg = detail.item?.digest ?? null
      setDigestDraft(dg ? JSON.stringify(dg, null, 2) : '')
      setEditMode('digest')
    } else if (viewMode === 'report' && detail.report) {
      setReportDraft(JSON.stringify(detail.report, null, 2))
      setEditMode('report')
    }
  }, [detail, viewMode])

  const cancelEdit = useCallback(() => {
    setEditMode(null)
    setDigestDraft('')
    setReportDraft('')
    setBodyDraft('')
  }, [])

  const saveEdit = useCallback(async () => {
    setSavingEdit(true)
    setError('')
    try {
      if (editMode === 'body') {
        await window.kg.saveBody(activeId, bodyDraft)
        setNotice(bodyDraft.trim() ? '原文已保存；导读和精读可能已过时，需要的话重新生成' : '已清除手改，回到自动整理稿')
      } else if (editMode === 'digest') {
        const parsed = JSON.parse(digestDraft) as SourceDigest
        await window.kg.saveDigest(activeId, parsed)
        setNotice('导读已保存')
      } else if (editMode === 'report') {
        const parsed = JSON.parse(reportDraft)
        await window.kg.saveReport(activeId, parsed)
        setNotice('精读报告已保存')
      }
      setEditMode(null)
      setReloadKey((key) => key + 1)
    } catch (err) {
      setError(err instanceof SyntaxError ? '格式不对：请保持 JSON 结构完整' : readError(err))
    } finally {
      setSavingEdit(false)
    }
  }, [editMode, bodyDraft, digestDraft, reportDraft, activeId])

  const doRegenerateDigest = useCallback(async () => {
    setConfirmRegen(null)
    await regenerate()
  }, [regenerate])

  const doRegenerateReport = useCallback(async () => {
    setConfirmRegen(null)
    await makeReport()
  }, [makeReport])

  useEffect(() => {
    const model = detail?.item?.digestModel
    if (model !== 'extractive' && model !== 'extractive-quick') return
    let settled = false
    const off = window.kg.onJobs((state) => {
      // 队列还在跑就不查；升级完成后抽取式导读会被替换
      if (settled || state.running) return
      void window.kg
        .itemDetail(activeId)
        .then((next) => {
          const nextModel = next.item?.digestModel
          if (
            !settled &&
            nextModel &&
            nextModel !== 'extractive' &&
            nextModel !== 'extractive-quick'
          ) {
            settled = true
            setDetail(next)
            off()
          }
        })
        .catch(() => {})
    })
    return () => {
      settled = true
      off()
    }
  }, [detail?.item?.digestModel, activeId])

  useEffect(() => {
    if (!focusPassageId || !detail) return
    setPassagesOpen(true)
    setCurrentPassageId(focusPassageId)
    const timer = setTimeout(() => {
      document
        .querySelector(`[data-passage-id="${focusPassageId}"]`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 120)
    return () => clearTimeout(timer)
  }, [focusPassageId, detail])

  useEffect(() => {
    localStorage.setItem('kg.readerMode', readerMode)
  }, [readerMode])

  useEffect(() => {
    let cancelled = false
    setFeedbackValue(null)
    void window.kg
      .feedback('source', activeId)
      .then((value) => {
        if (!cancelled && (value === 1 || value === -1)) setFeedbackValue(value)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [activeId])

  async function sendFeedback(value: -1 | 1) {
    setFeedbackValue(value)
    try {
      await window.kg.saveFeedback('source', activeId, value)
      setNotice(value === 1 ? '已记录：这篇有用' : '已记录：这篇不太有用')
    } catch (err) {
      setError(readError(err))
    }
  }

  async function translatePassageIds(ids: string[]) {
    if (translating || ids.length === 0) return
    setTranslating(true)
    setError('')
    setTranslationProgress('')
    const chunks: string[][] = []
    for (let start = 0; start < ids.length; start += 4) {
      chunks.push(ids.slice(start, start + 4))
    }
    let done = 0
    let missing = 0
    try {
      for (const chunk of chunks) {
        const result = await window.kg.translatePassages(chunk)
        done += result.translations.length
        missing += result.missing
        setTranslationProgress(`已翻译 ${done} / ${ids.length} 段`)
        if (result.translations.length > 0) {
          const map = new Map(
            result.translations.map((entry) => [entry.passageId, entry.text]),
          )
          setDetail((current) =>
            current
              ? {
                  ...current,
                  passages: current.passages.map((passage) =>
                    map.has(passage.id)
                      ? { ...passage, translation: map.get(passage.id) ?? null }
                      : passage,
                  ),
                }
              : current,
          )
        }
      }
      if (readerMode === 'original') setReaderMode('bilingual')
      setNotice(
        done > 0
          ? '已生成中文对照'
          : missing > 0
            ? '翻译没有成功，请稍后重试'
            : '没有需要翻译的段落',
      )
    } catch (err) {
      setError(readError(err))
    } finally {
      setTranslating(false)
      setTranslationProgress('')
    }
  }

  useEffect(() => {
    if (!detail || focusPassageId) return
    const itemId = detail.item?.id
    if (!itemId || restoredReadingRef.current === itemId) return
    restoredReadingRef.current = itemId
    const reading = detail.reading
    if (!reading) return
    setReaderMode(reading.mode)
    if (!reading.passageId) return
    setPassagesOpen(true)
    setCurrentPassageId(reading.passageId)
    const timer = setTimeout(() => {
      document
        .querySelector(`[data-passage-id="${reading.passageId}"]`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 160)
    return () => clearTimeout(timer)
  }, [detail, focusPassageId])

  useEffect(() => {
    if (!passagesOpen || !detail) return
    const elements = Array.from(
      document.querySelectorAll<HTMLElement>('[data-passage-id]'),
    )
    if (elements.length === 0) return
    const observer = new IntersectionObserver(
      (entries) => {
        let best: { id: string; ratio: number } | null = null
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const id = (entry.target as HTMLElement).dataset.passageId
          if (!id) continue
          if (!best || entry.intersectionRatio > best.ratio) {
            best = { id, ratio: entry.intersectionRatio }
          }
        }
        if (best && best.ratio >= 0.25) setCurrentPassageId(best.id)
      },
      { threshold: [0.25, 0.5, 0.8] },
    )
    elements.forEach((element) => observer.observe(element))
    return () => observer.disconnect()
  }, [passagesOpen, detail])

  useEffect(() => {
    const itemId = detail?.item?.id
    if (!itemId || !currentPassageId) return
    const timer = setTimeout(() => {
      void window.kg.saveReadingState(itemId, currentPassageId, readerMode)
    }, 700)
    return () => clearTimeout(timer)
  }, [currentPassageId, readerMode, detail?.item?.id])

  const item = detail?.item ?? null
  const digest = item?.digest ?? null
  const status = item?.status ?? 'raw'
  const readingMinutes = digest?.readingMinutes ?? null
  // 原文展示文本：手改过的正文优先，其次音视频整理稿
  const bodyText = detail?.bodyOverride?.trim() || detail?.transcriptClean || ''
  const bodyIsEdited = Boolean(detail?.bodyEditedAt && detail?.bodyOverride)

  const filteredPassages = (detail?.passages ?? []).filter((passage) => {
    const query = originalQuery.trim().toLowerCase()
    if (!query) return true
    return (
      passage.text.toLowerCase().includes(query) ||
      (passage.translation ?? '').toLowerCase().includes(query)
    )
  })

  const showPassages = viewMode === 'reader' || passagesOpen

  function focusFollowUp() {
    document
      .querySelector('.item-followup')
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    window.setTimeout(() => {
      document.querySelector<HTMLTextAreaElement>('.item-followup textarea')?.focus()
    }, 300)
  }

  async function openNotePicker() {
    setNotePickerOpen(true)
    setPickerQuery('')
    setNewNoteTitle(item ? `${displayTitle(item.title, item.uri, item.titleZh)} · 摘录` : '')
    try {
      setPickerNotes(await window.kg.notes())
    } catch {
      setPickerNotes([])
    }
  }

  async function createNoteFromQuote() {
    if (!selectedQuote) return
    setNoteBusy(true)
    setError('')
    try {
      const quote = selectedQuote
      const title =
        newNoteTitle.trim() ||
        `${quote.slice(0, 28)}${quote.length > 28 ? '…' : ''}`
      const body = `${quote
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')}\n\n—— ${item?.title ?? item?.uri ?? ''}`
      const noteId = await window.kg.saveNote({
        title,
        body,
        sourceIds: [activeId],
      })
      setNotePickerOpen(false)
      setSelectedQuote('')
      window.getSelection()?.removeAllRanges()
      if (onOpenNote) {
        onOpenNote(noteId)
      } else {
        setNotice(`已新建笔记《${title}》`)
      }
    } catch (err) {
      setError(readError(err))
    } finally {
      setNoteBusy(false)
    }
  }

  async function savePassageNote(text: string) {
    const value = text.trim()
    if (!value || noteBusy) return
    setNoteBusy(true)
    setError('')
    try {
      await window.kg.saveNote({
        title: `${value.slice(0, 24)}${value.length > 24 ? '…' : ''}`,
        body: `${value
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n')}\n\n—— ${item?.title ?? item?.uri ?? ''}`,
        sourceIds: [activeId],
      })
      setNotice('已存为摘录，可以在「笔记」里查看')
    } catch (err) {
      setError(readError(err))
    } finally {
      setNoteBusy(false)
    }
  }

  async function mergeIntoNote(note: NoteSummary) {
    if (!selectedQuote) return
    setNoteBusy(true)
    try {
      const quote = selectedQuote
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
      const body = `${note.body.trim()}\n\n${quote}\n\n—— ${item?.title ?? item?.uri ?? ''}`
      await window.kg.updateNote(note.id, { body })
      setNotePickerOpen(false)
      setSelectedQuote('')
      window.getSelection()?.removeAllRanges()
      setNotice(`已合并到《${note.title}》`)
    } catch (err) {
      setError(readError(err))
    } finally {
      setNoteBusy(false)
    }
  }

  const copyDigest = useCallback(async () => {
    if (!item || !digest) return
    const claims = detail?.claims ?? []
    const index = new Map(claims.map((claim, position) => [claim.claimId, position + 1]))
    const refs = (claimIds: string[]) =>
      claimIds
        .map((id) => index.get(id))
        .filter((value): value is number => Boolean(value))
        .map((value) => `[${value}]`)
        .join('')
    const lines = [
      `# ${displayTitle(item.title, item.uri, item.titleZh)}`,
      '',
      `> ${item.uri}`,
      '',
      '## 讲了什么',
      digest.tldr,
      '',
      '## 值得学习',
      ...digest.learnings.map((entry) => `- ${entry.text}${refs(entry.claimIds)}`),
      '',
    ]
    if (digest.facts.length > 0) {
      lines.push('## 可复用的事实 / 数据')
      lines.push(...digest.facts.map((entry) => `- ${entry.text}${refs(entry.claimIds)}`))
      lines.push('')
    }
    if (digest.opinions.length > 0) {
      lines.push('## 作者的观点')
      lines.push(...digest.opinions.map((entry) => `- ${entry.text}${refs(entry.claimIds)}`))
      lines.push('')
    }
    if (digest.limitations.length > 0) {
      lines.push('## 局限')
      lines.push(...digest.limitations.map((entry) => `- ${entry}`))
      lines.push('')
    }
    if (claims.length > 0) {
      lines.push('## 依据')
      claims.forEach((claim, position) => {
        lines.push(`${position + 1}. ${claim.quote}`)
      })
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setNotice('已复制导读 Markdown')
    } catch {
      setNotice('复制失败，请手动选择文本')
    }
  }, [item, digest, detail])

  function submitFollowUp() {
    const question = followUp.trim()
    if (!question) return
    onAsk(question, { sourceId: activeId, includeRelated: true })
    setFollowUp('')
  }

  const originalSection = !item ? null : (
    <section className="item-section item-reader-section">
      <div className="item-original-head">
        <div className="section-label">原文</div>
        <div className="item-original-actions">
          {/^https?:/i.test(item.uri) && (
            <button
              className="btn btn-small"
              onClick={() => void window.kg.openExternal(item.uri)}
            >
              打开原网页
            </button>
          )}
          <div className="reader-mode">
            {(
              [
                ['original', '原文'],
                ['zh', '中文'],
                ['bilingual', '对照'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                className={readerMode === mode ? 'active' : ''}
                onClick={() => setReaderMode(mode)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            className="btn btn-small"
            disabled={translating}
            onClick={() =>
              void translatePassageIds((detail?.passages ?? []).map((passage) => passage.id))
            }
          >
            {translating ? translationProgress || '翻译中…' : '翻译整篇'}
          </button>
          {selectedQuote && (
            <>
              <button
                className="btn btn-small btn-ghost"
                title={selectedQuote.slice(0, 120)}
                onClick={() => {
                  void navigator.clipboard
                    .writeText(`${selectedQuote}\n\n—— ${item.title ?? item.uri}`)
                    .then(() => setNotice('已复制引用'))
                }}
              >
                复制引用
              </button>
              <button
                className="btn btn-small btn-ghost"
                onClick={() => void createNoteFromQuote()}
              >
                新建笔记
              </button>
              <button
                className="btn btn-small btn-ghost"
                onClick={() => void openNotePicker()}
              >
                合并到笔记
              </button>
              <button
                className="btn btn-small btn-primary"
                title={selectedQuote.slice(0, 120)}
                onClick={() => {
                  const quote = selectedQuote
                  setSelectedQuote('')
                  window.getSelection()?.removeAllRanges()
                  onAsk(
                    `请解释原文里的这段话，并说明它在全文中的作用：\n\n「${quote}」`,
                    { sourceId: activeId, includeRelated: true },
                  )
                }}
              >
                问选中内容
              </button>
            </>
          )}
          {!item.uri.startsWith('paste://') && (
            <button
              className="btn btn-small btn-ghost"
              onClick={() => void window.kg.revealSource(activeId)}
            >
              在 Finder 中显示
            </button>
          )}
          {viewMode === 'digest' && (
            <button
              className="btn btn-small btn-ghost"
              onClick={() => setPassagesOpen((open) => !open)}
            >
              {passagesOpen ? '收起原文' : `展开原文（${detail?.passages.length ?? 0} 段）`}
            </button>
          )}
        </div>
      </div>

      {passagesOpen && bodyText && !showRawTranscript ? (
        <div className="transcript-clean-wrap">
          <div className="item-original-search">
            <span className="hint">
              {bodyIsEdited
                ? '正文：你手动改写过，导读/精读可用修改后的正文重新生成'
                : '整理稿：缝合碎片句、修正明显错字与专有名词；原始逐字稿仍保留'}
            </span>
            <span className="transcript-clean-tools">
              {detail?.transcriptClean && (
                <button
                  type="button"
                  className="btn btn-small btn-ghost"
                  onClick={() => setShowRawTranscript(true)}
                >
                  看逐段原稿（{detail.passages.length} 段）
                </button>
              )}
              <button
                type="button"
                className="btn btn-small btn-ghost"
                onClick={startEdit}
              >
                编辑原文
              </button>
              <button
                type="button"
                className="btn btn-small btn-ghost"
                onClick={() => {
                  void navigator.clipboard.writeText(bodyText).then(() =>
                    setNotice('已复制正文'),
                  )
                }}
              >
                复制正文
              </button>
            </span>
          </div>
          {bodyText.split(/\n{2,}/).map((para, index) => (
            <p className="transcript-clean-para" key={index}>
              {para}
            </p>
          ))}
        </div>
      ) : passagesOpen ? (
        <>
          {detail?.transcriptClean && (
            <div className="item-original-search">
              <span className="hint">正在看 ASR 逐段原稿（碎片为转写原始形态）</span>
              <button
                type="button"
                className="btn btn-small btn-ghost"
                onClick={() => setShowRawTranscript(false)}
              >
                回到整理稿
              </button>
            </div>
          )}
          <div className="item-original-search">
            <TextField
              value={originalQuery}
              onChange={setOriginalQuery}
              placeholder="在原文里找一段…"
            />
            <span className="hint">
              {originalQuery.trim()
                ? `${filteredPassages.length} 段命中`
                : '悬停段落可提问、翻译、存摘录'}
            </span>
          </div>
          {filteredPassages.length > 0 ? (
            <div className="item-passages item-passages-reader">
              {filteredPassages.map((passage) => (
                <div
                  className={
                    passage.id === focusPassageId
                      ? 'item-passage item-passage-focus'
                      : 'item-passage'
                  }
                  key={passage.id}
                  data-passage-id={passage.id}
                  onClick={() => setCurrentPassageId(passage.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setCurrentPassageId(passage.id)
                    }
                  }}
                  role="group"
                  tabIndex={0}
                >
                  {viewMode === 'digest' && (
                    <div className="item-passage-meta">
                      <span>#{(detail?.passages.indexOf(passage) ?? 0) + 1}</span>
                      {passage.sectionPath.length > 0 && (
                        <span>{passage.sectionPath.join(' / ')}</span>
                      )}
                      {passage.page !== null && <span>第 {passage.page} 页</span>}
                      {passage.startMs !== null && <span>{formatTime(passage.startMs)}</span>}
                      <button
                        className="item-passage-copy"
                        onClick={() => {
                          void navigator.clipboard.writeText(passage.text).then(() => {
                            setNotice('已复制这段原文')
                          })
                        }}
                      >
                        复制这段
                      </button>
                    </div>
                  )}

                  {viewMode === 'reader' && (
                    <div
                      className="item-passage-actions"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <button
                        onClick={() => {
                          setCurrentPassageId(passage.id)
                          onAsk(
                            `请解释这段原文，并说明它在全文中的作用：\n\n「${passage.text}」`,
                            { sourceId: activeId, includeRelated: true },
                          )
                        }}
                      >
                        问这段
                      </button>
                      <button
                        disabled={translating}
                        onClick={() => {
                          setCurrentPassageId(passage.id)
                          if (passage.translation) setReaderMode('bilingual')
                          else void translatePassageIds([passage.id])
                        }}
                      >
                        {passage.translation ? '看译文' : '翻译'}
                      </button>
                      <button disabled={noteBusy} onClick={() => void savePassageNote(passage.text)}>
                        存摘录
                      </button>
                      <button
                        onClick={() => {
                          void navigator.clipboard.writeText(passage.text).then(() => {
                            setNotice('已复制这段原文')
                          })
                        }}
                      >
                        复制
                      </button>
                    </div>
                  )}
                  {readerMode !== 'zh' || !passage.translation ? (
                    <div
                      className={
                        originalQuery.trim()
                          ? 'item-passage-text'
                          : 'item-passage-text item-passage-markdown'
                      }
                      onMouseUp={() => {
                        const text = window.getSelection()?.toString().trim() ?? ''
                        if (text.length >= 4) setSelectedQuote(text)
                      }}
                    >
                      {originalQuery.trim() ? (
                        highlightPassage(passage.text, originalQuery)
                      ) : (passage.text.match(/```/g)?.length ?? 0) % 2 === 0 ? (
                        <ArticleMarkdown
                          text={passage.text}
                          onOpenLink={(url) => void window.kg.openExternal(url)}
                        />
                      ) : (
                        passage.text
                      )}
                    </div>
                  ) : null}
                  {readerMode !== 'original' && (
                    passage.translation ? (
                      <div className="item-passage-translation">
                        {passage.translation}
                      </div>
                    ) : (
                      <div className="item-passage-translation-missing">
                        这段还没有译文
                        <button
                          className="btn btn-small btn-ghost"
                          disabled={translating}
                          onClick={() => void translatePassageIds([passage.id])}
                        >
                          翻译这段
                        </button>
                      </div>
                    )
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="digest-empty">
              {originalQuery.trim() ? '原文里没有匹配的段落。' : '这篇还没有可显示的原文段落。'}
            </div>
          )}
        </>
      ) : null}
    </section>
  )

  return (
    <div className={viewMode === 'reader' ? 'main-inner item-view item-view-reading' : 'main-inner item-view'}>
      <div className="item-head">
        <div className="item-head-main">
          {item && (
            <>
              <div className="item-eyebrow">
                <span className="inbox-kind">{KIND_LABELS[item.kind] ?? item.kind}</span>
                <span className="item-uri" title={item.uri}>
                  {item.uri}
                </span>
              </div>
              <h1 className="item-title">{displayTitle(item.title, item.uri, item.titleZh)}</h1>
              {item.titleZh && item.title && (
                <div className="item-original-title">{item.title}</div>
              )}
              <div className="item-meta">
                <span className={`inbox-status status-${status}`}>{STATUS_LABELS[status]}</span>
                <span>保存于 {relativeTime(item.fetchedAt)}</span>
                <span className="item-meta-dot">·</span>
                <span>原文约 {readingMinutes ?? '—'} 分钟</span>
              </div>
            </>
          )}
        </div>
        <div className="item-head-actions">
          {viewMode === 'digest' && (
            <button
              className="btn btn-small"
              disabled={!digest}
              onClick={() => void copyDigest()}
            >
              复制导读
            </button>
          )}
          <button
            className="btn btn-small"
            disabled={retrying}
            title="保留旧内容，新抽取成功后再替换；失败会自动恢复"
            onClick={() => void retry()}
          >
            {retrying ? '重新排队中…' : '重新整理'}
          </button>
          <button className="btn btn-small btn-ghost item-back" onClick={onBack}>
            返回
          </button>
        </div>
      </div>

      {item && (
        <div className="item-view-bar">
          <div className="reader-mode item-view-mode">
            {detail?.report && (
              <button
                className={viewMode === 'report' ? 'active' : ''}
                onClick={() => setViewMode('report')}
              >
                精读
              </button>
            )}
            <button
              className={viewMode === 'reader' ? 'active' : ''}
              onClick={() => {
                setViewMode('reader')
                setPassagesOpen(true)
              }}
            >
              原文
            </button>
            <button
              className={viewMode === 'digest' ? 'active' : ''}
              onClick={() => setViewMode('digest')}
            >
              要点
            </button>
          </div>
          <span className="item-view-bar-hint">
            {viewMode === 'reader'
              ? '正在读原文，往下就是全文'
              : viewMode === 'report'
                ? '读完这一页，基本就不用翻原文了'
                : '先看整理过的要点，再决定要不要读原文'}
          </span>
          {item && !editMode && (
            <div className="item-edit-actions">
              {viewMode === 'reader' && (
                <button className="btn btn-small btn-ghost" onClick={startEdit}>
                  编辑原文
                </button>
              )}
              {viewMode === 'digest' && digest && (
                <>
                  <button className="btn btn-small btn-ghost" onClick={startEdit}>
                    编辑要点
                  </button>
                  <button
                    className="btn btn-small btn-ghost"
                    disabled={regenerating}
                    onClick={() =>
                      detail?.digestEditedAt
                        ? setConfirmRegen('digest')
                        : void doRegenerateDigest()
                    }
                  >
                    {regenerating ? '重新生成中…' : '重新生成要点'}
                  </button>
                </>
              )}
              {viewMode === 'report' && detail?.report && (
                <>
                  <button className="btn btn-small btn-ghost" onClick={startEdit}>
                    编辑精读
                  </button>
                  <button
                    className="btn btn-small btn-ghost"
                    disabled={reportBusy}
                    onClick={() =>
                      detail?.reportEditedAt
                        ? setConfirmRegen('report')
                        : void doRegenerateReport()
                    }
                  >
                    {reportBusy ? '重新生成中…' : '重新生成精读'}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {editMode && (
        <div className="panel item-edit-panel">
          <div className="item-edit-head">
            <div>
              <div className="item-edit-title">
                {editMode === 'body'
                  ? '编辑原文'
                  : editMode === 'digest'
                    ? '编辑要点（JSON）'
                    : '编辑精读报告（JSON）'}
              </div>
              <div className="hint">
                {editMode === 'body'
                  ? '改正音视频转写或网页/文档正文里的错字与专名；保存后导读/精读可用修改后的正文重新生成。'
                  : '结构保持不变，只改文字。保存后即覆盖显示；重新生成会二次确认。'}
              </div>
            </div>
          </div>
          <TextArea
            className={editMode === 'body' ? 'item-edit-textarea item-edit-prose' : 'item-edit-textarea item-edit-json'}
            value={
              editMode === 'body' ? bodyDraft : editMode === 'digest' ? digestDraft : reportDraft
            }
            onChange={(value) => {
              if (editMode === 'body') setBodyDraft(value)
              else if (editMode === 'digest') setDigestDraft(value)
              else setReportDraft(value)
            }}
          />
          <div className="item-edit-footer">
            <button className="btn btn-small btn-ghost" onClick={cancelEdit} disabled={savingEdit}>
              取消
            </button>
            <button className="btn btn-small btn-primary" onClick={() => void saveEdit()} disabled={savingEdit}>
              {savingEdit ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      )}

      {confirmRegen && (
        <div className="panel item-confirm-panel">
          <div className="item-confirm-text">
            这篇的{confirmRegen === 'digest' ? '要点' : '精读报告'}你手动改过，重新生成会覆盖这些修改。确定继续？
          </div>
          <div className="item-edit-footer">
            <button className="btn btn-small btn-ghost" onClick={() => setConfirmRegen(null)}>
              取消
            </button>
            <button
              className="btn btn-small btn-primary"
              onClick={() =>
                confirmRegen === 'digest' ? void doRegenerateDigest() : void doRegenerateReport()
              }
            >
              确认重新生成
            </button>
          </div>
        </div>
      )}

      {viewMode === 'report' && detail?.report && (
        <article className="report-doc">
          <h1 className="report-title">{detail.report.title}</h1>
          <p className="report-dek">{detail.report.dek}</p>
          {detail.report.sections.map((section, index) => (
            <section className="report-section" key={`${index}-${section.title.slice(0, 12)}`}>
              <h2 className="report-section-title">{section.title}</h2>
              {section.paragraphs.map((paragraph, pIndex) => (
                <p className="report-paragraph" key={`${index}-${pIndex}`}>
                  {paragraph}
                </p>
              ))}
            </section>
          ))}
          {detail.report.closing.length > 0 && (
            <div className="report-closing">
              {detail.report.closing.map((paragraph, pIndex) => (
                <p className="report-paragraph" key={`c-${pIndex}`}>
                  {paragraph}
                </p>
              ))}
            </div>
          )}
          {detail.report.uncertain.length > 0 && (
            <div className="report-uncertain">
              <div className="section-label">待核实</div>
              <ul>
                {detail.report.uncertain.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="report-actions">
            <button
              className="btn btn-small"
              onClick={() => {
                void navigator.clipboard.writeText(
                  [
                    `# ${detail.report!.title}`,
                    '',
                    detail.report!.dek,
                    ...detail.report!.sections.flatMap((s) => [`\n## ${s.title}`, ...s.paragraphs]),
                    ...(detail.report!.closing.length
                      ? ['\n## 结尾', ...detail.report!.closing]
                      : []),
                  ].join('\n\n'),
                )
                setNotice('已复制报告 Markdown')
              }}
            >
              复制报告
            </button>
            <button
              className="btn btn-small btn-ghost"
              onClick={() => {
                setViewMode('reader')
                setPassagesOpen(true)
              }}
            >
              看原文
            </button>
          </div>
        </article>
      )}

      {viewMode === 'digest' && !detail?.report && item && (
        <div className="panel report-generate-cta">
          <div>
            <div style={{ fontSize: 'var(--text-sm)' }}>这篇还没有精读报告</div>
            <div className="hint">生成一篇中文精读报告，读完不用翻原文。</div>
          </div>
          <button
            className="btn btn-small btn-primary"
            disabled={reportBusy}
            onClick={() => void makeReport()}
          >
            {reportBusy ? '正在生成（约 1–3 分钟）…' : detail?.reportError ? '重试生成报告' : '生成精读报告'}
          </button>
        </div>
      )}

      {notice && <div className="inbox-notice item-notice">{notice}</div>}

      {loading && !detail && <div className="panel item-loading">正在打开这一篇…</div>}

      {error && <div className="error">{error}</div>}

      {!loading && !item && !error && (
        <div className="panel item-status-panel">
          <div className="item-status-title">没有找到这条资料</div>
          <div className="item-status-sub">它可能已经被删除，回到收件箱看看其他内容。</div>
        </div>
      )}

      {item && (
        <>
          {viewMode === 'digest' && (
            <div className="item-digest-meta">
              全文约 {readingMinutes ?? '—'} 分钟 · {detail?.passages.length ?? 0} 段原文 ·{' '}
              {detail?.claims.length ?? 0} 条依据
            </div>
          )}

          {status === 'processing' && (
            <div className="item-status-note">
              这篇还在后台处理中，导读可能会随后更新。原文已经可以查看。
            </div>
          )}

          {(item.digestModel === 'extractive' ||
            item.digestModel === 'extractive-quick') && (
            <div className="item-status-note">
              {item.digestModel === 'extractive-quick'
                ? '当前是原文要点版，完整导读会在后台补上。'
                : '模型这次没有生成完整导读，下面是原文要点。'}
              <button
                className="btn btn-small btn-ghost"
                disabled={regenerating}
                onClick={() => void regenerate()}
              >
                {regenerating
                  ? '重新生成中…'
                  : item.digestModel === 'extractive-quick'
                    ? '现在补'
                    : '重新生成导读'}
              </button>
            </div>
          )}

          {(status === 'raw' || status === 'failed' || (status === 'ready' && !digest)) && (
            <div className={status === 'failed' ? 'item-status-panel failed' : 'item-status-panel'}>
              <div className="item-status-title">
                {status === 'failed'
                  ? '这篇处理失败了'
                  : status === 'raw'
                    ? '还没生成导读'
                    : '导读暂时不可用'}
              </div>
              <div className="item-status-sub">
                {status === 'failed'
                  ? item.statusError || '原文已经保存，可以继续搜索和阅读；重新处理可能会成功。'
                  : status === 'raw'
                    ? '原文已经保存，可以搜索和查看。需要模型可用后重新处理，才能生成导读。'
                    : '原文还在，重新处理一次也许能补上导读。'}
              </div>
              <div className="item-retry-actions">
                <button
                  className="btn btn-small btn-primary"
                  disabled={regenerating}
                  onClick={() => void regenerate()}
                >
                  {regenerating ? '生成中…' : '重新生成导读'}
                </button>
                <button
                  className="btn btn-small item-retry"
                  disabled={retrying}
                  onClick={() => void retry()}
                >
                  {retrying ? '重新排队中…' : '重新抽取全文'}
                </button>
              </div>
            </div>
          )}

          {viewMode === 'reader' && (
            <>
              {digest && (
                <div className="reader-strip">
                  <div className="reader-strip-head">
                    <span className="reader-strip-label">在解决什么问题</span>
                    <button
                      className="today-link"
                      onClick={() => setViewMode('digest')}
                    >
                      看完整导读
                    </button>
                  </div>
                  <p className="reader-strip-tldr">{digest.tldr}</p>
                  {(() => {
                    const points = (digest.learnings.length > 0 ? digest.learnings : digest.facts).slice(0, 5)
                    if (points.length === 0) return null
                    return (
                      <div className="reader-strip-points">
                        <button
                          className="today-link"
                          onClick={() => setPointsOpen((v) => !v)}
                        >
                          {pointsOpen ? '收起要点' : `带走 ${points.length} 个要点`}
                        </button>
                        {pointsOpen && (
                          <ol className="reader-points">
                            {points.map((entry, index) => (
                              <li key={`${index}-${entry.text.slice(0, 16)}`}>
                                <span>{entry.text}</span>
                                {entry.claimIds[0] && (
                                  <button
                                    className="reader-point-source"
                                    onClick={() => {
                                      const claim = detail?.claims.find(
                                        (item) => item.claimId === entry.claimIds[0],
                                      )
                                      if (claim) {
                                        setCurrentPassageId(claim.passageId)
                                        document
                                          .querySelector(`[data-passage-id="${claim.passageId}"]`)
                                          ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
                                      }
                                    }}
                                  >
                                    出处
                                  </button>
                                )}
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>
                    )
                  })()}
                </div>
              )}
              {originalSection}

              <section className="reader-finish">
                <div className="reader-finish-kicker">读完了</div>
                {digest && (
                  <>
                    <h2 className="reader-finish-title">这篇值得记住的三句话</h2>
                    <ol className="reader-takeaways">
                      {(digest.learnings.length > 0 ? digest.learnings : digest.facts)
                        .slice(0, 3)
                        .map((entry, index) => (
                          <li key={`${index}-${entry.text.slice(0, 20)}`}>
                            {entry.text}
                          </li>
                        ))}
                    </ol>
                  </>
                )}
                <div className="reader-finish-actions">
                  <button className="btn btn-primary" onClick={focusFollowUp}>
                    问这一篇
                  </button>
                  <button className="btn" onClick={() => setViewMode('digest')}>
                    看完整导读
                  </button>
                  {onOpenWeekly && (
                    <button className="btn btn-ghost" onClick={onOpenWeekly}>
                      回本周看看
                    </button>
                  )}
                </div>
                <div className="item-feedback">
                  <span>这篇对你有用吗？</span>
                  <button
                    className={feedbackValue === 1 ? 'active' : ''}
                    onClick={() => void sendFeedback(1)}
                  >
                    有用
                  </button>
                  <button
                    className={feedbackValue === -1 ? 'active' : ''}
                    onClick={() => void sendFeedback(-1)}
                  >
                    没用
                  </button>
                </div>
                {(detail?.related.length ?? 0) > 0 && (
                  <button
                    className="reader-next"
                    onClick={() => openRelated(detail!.related[0]!.id)}
                  >
                    <span>下一篇</span>
                    <b>{detail!.related[0]!.title}</b>
                  </button>
                )}
              </section>
            </>
          )}

          {viewMode === 'digest' && digest && (
            <>
              <section className="item-section">
                <div className="section-label">在解决什么问题</div>
                <p className="digest-tldr">{digest.tldr}</p>
              </section>

              {digest.learnings.length > 0 && (
                <DigestSection
                  title="值得学习"
                  kind="learning"
                  items={digest.learnings}
                  onOpenClaim={openClaim}
                />
              )}

              {digest.facts.length > 0 && (
                <DigestSection
                  title="可复用的事实 / 数据"
                  kind="fact"
                  items={digest.facts}
                  onOpenClaim={openClaim}
                />
              )}

              {digest.opinions.length > 0 && (
                <DigestSection
                  title="作者的观点（不是事实）"
                  kind="opinion"
                  items={digest.opinions}
                  onOpenClaim={openClaim}
                />
              )}

              {digest.conflicts && digest.conflicts.length > 0 && (
                <section className="item-section">
                  <div className="section-label">分歧</div>
                  <div className="conflict-list">
                    {digest.conflicts.map((conflict, index) => (
                      <div className="conflict-pair" key={`${index}-${conflict.topic ?? ''}`}>
                        {conflict.topic && (
                          <div className="conflict-topic">{conflict.topic}</div>
                        )}
                        <ConflictItem
                          label="说法 A"
                          item={conflict.a}
                          onOpenClaim={openClaim}
                        />
                        <ConflictItem
                          label="说法 B"
                          item={conflict.b}
                          onOpenClaim={openClaim}
                        />
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {digest.limitations.length > 0 && (
                <section className="item-section">
                  <div className="section-label">局限</div>
                  <ul className="digest-limits">
                    {digest.limitations.map((text, index) => (
                      <li key={`${index}-${text.slice(0, 24)}`}>{text}</li>
                    ))}
                  </ul>
                </section>
              )}

              <section className="item-section">
                <div className="section-label">值不值得读原文</div>
                <span
                  className={
                    digest.worthReading === 'read_original'
                      ? 'worth-badge read-original'
                      : 'worth-badge summary-only'
                  }
                >
                  {digest.worthReading === 'read_original'
                    ? '建议读原文：关键数据与论证细节值得自己判断'
                    : '摘要即可：读这一页就够用'}
                </span>
              </section>

              <div className="item-feedback">
                <span>这个导读对你有用吗？</span>
                <button
                  className={feedbackValue === 1 ? 'active' : ''}
                  onClick={() => void sendFeedback(1)}
                >
                  有用
                </button>
                <button
                  className={feedbackValue === -1 ? 'active' : ''}
                  onClick={() => void sendFeedback(-1)}
                >
                  没用
                </button>
              </div>

              {digest.suggestedQuestions.length > 0 && (
                <section className="item-section">
                  <div className="section-label">你可能想问</div>
                  <div className="question-list">
                    {digest.suggestedQuestions.map((question) => (
                      <button
                        key={question}
                        className="suggested-question"
                        onClick={() =>
                          onAsk(question, { sourceId: activeId, includeRelated: true })
                        }
                      >
                        {question}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          <LinkHints sourceId={activeId} onOpenItem={onOpenItem} />
          <JudgmentSection sourceId={activeId} />

          <section className="item-section">
            <div className="section-label">就这一篇继续问</div>
            <div className="item-followup">
              <TextArea
                className="item-followup-input"
                value={followUp}
                onChange={setFollowUp}
                placeholder="比如：他说的三种面试问法具体是什么？"
                minHeight={76}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault()
                    submitFollowUp()
                  }
                }}
              />
              <div className="item-followup-actions">
                <span className="hint">默认范围：这一篇 + 相关篇 · ⌘ + Enter 发送</span>
                <button
                  className="btn btn-small btn-primary"
                  disabled={!followUp.trim()}
                  onClick={submitFollowUp}
                >
                  去问
                </button>
              </div>
            </div>
          </section>

          <section className="item-section">
            <div className="section-label">相关</div>
            {(detail?.related.length ?? 0) > 0 ? (
              <div className="related-list">
                {detail?.related.map((related) => (
                  <button
                    key={related.id}
                    className="related-item"
                    onClick={() => openRelated(related.id)}
                  >
                    <span className="related-title">{related.title || '未命名资料'}</span>
                    <span className="related-reason">{related.reason}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="digest-empty">暂时没有发现相关的内容。</div>
            )}
          </section>

          {viewMode === 'digest' && originalSection}
        </>
      )}

      <EvidenceDrawer claim={drawer} onClose={() => setDrawer(null)} />

      {notePickerOpen && (
        <NotePicker
          notes={pickerNotes}
          query={pickerQuery}
          newTitle={newNoteTitle}
          onQuery={setPickerQuery}
          onNewTitle={setNewNoteTitle}
          busy={noteBusy}
          onSelect={(note) => void mergeIntoNote(note)}
          onCreate={() => void createNoteFromQuote()}
          onClose={() => setNotePickerOpen(false)}
        />
      )}
    </div>
  )
}

function NotePicker({
  notes,
  query,
  newTitle,
  onQuery,
  onNewTitle,
  busy,
  onSelect,
  onCreate,
  onClose,
}: {
  notes: NoteSummary[]
  query: string
  newTitle: string
  onQuery: (value: string) => void
  onNewTitle: (value: string) => void
  busy: boolean
  onSelect: (note: NoteSummary) => void
  onCreate: () => void
  onClose: () => void
}) {
  const trimmed = query.trim().toLowerCase()
  const filtered = notes.filter(
    (note) =>
      !trimmed ||
      note.title.toLowerCase().includes(trimmed) ||
      note.body.toLowerCase().includes(trimmed),
  )

  return (
    <div
      className="note-picker-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="保存为笔记"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
      ref={(node) => node?.focus()}
      onClick={onClose}
    >
      <div className="note-picker" onClick={(event) => event.stopPropagation()}>
        <div className="note-picker-head">
          <h3>合并到笔记</h3>
          <button className="btn btn-small btn-ghost" onClick={onClose}>
            取消
          </button>
        </div>
        <div className="note-picker-new">
          <TextField
            value={newTitle}
            onChange={onNewTitle}
            placeholder="新笔记标题（留空则用选中的第一句）"
          />
          <button
            className="btn btn-small btn-primary"
            disabled={busy}
            onClick={onCreate}
          >
            新建并合并
          </button>
        </div>
        <TextField
          value={query}
          onChange={onQuery}
          placeholder="或者合并到已有笔记…"
        />
        <div className="note-picker-list">
          {filtered.length === 0 ? (
            <div className="hint" style={{ padding: '18px 0', textAlign: 'center' }}>
              没有匹配的笔记
            </div>
          ) : (
            filtered.map((note) => (
              <button
                className="note-picker-row"
                key={note.id}
                disabled={busy}
                onClick={() => onSelect(note)}
              >
                <span className="note-picker-title">{note.title}</span>
                <span className="note-picker-preview">{note.body.slice(0, 100)}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

function DigestSection({
  title,
  kind,
  items,
  onOpenClaim,
}: {
  title: string
  kind: DigestKind
  items: DigestItem[]
  onOpenClaim: (claimId: string) => void
}) {
  // 没有 claimIds 的条目不展示：导读里的结论必须能回到原文。
  const usable = items.filter((item) => item.claimIds.length > 0)
  if (usable.length === 0) return null

  return (
    <section className="item-section">
      <div className="section-label">{title}</div>
      <ul className="digest-list">
        {usable.map((item, index) => {
          const claimIds = Array.from(new Set(item.claimIds))
          return (
            <li className={`digest-item digest-${kind}`} key={`${index}-${item.text.slice(0, 24)}`}>
              <div className="digest-item-text">
                {item.text}
                {item.inferred && <span className="inferred-tag">推断</span>}
              </div>
              <span className="digest-cites">
                {claimIds.map((claimId, claimIndex) => (
                  <button
                    key={claimId}
                    className="cite digest-cite"
                    title="查看原文依据"
                    aria-label={`查看第 ${claimIndex + 1} 条原文依据`}
                    onClick={() => onOpenClaim(claimId)}
                  >
                    {claimIndex + 1}
                  </button>
                ))}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function ConflictItem({
  label,
  item,
  onOpenClaim,
}: {
  label: string
  item: DigestItem
  onOpenClaim: (claimId: string) => void
}) {
  const claimIds = Array.from(new Set(item.claimIds))
  if (claimIds.length === 0) return null
  return (
    <div className="conflict-side">
      <span className="conflict-side-label">{label}</span>
      <span>{item.text}</span>
      {item.inferred && <span className="inferred-tag">推断</span>}
      <span className="digest-cites">
        {claimIds.map((claimId, index) => (
          <button
            key={claimId}
            className="cite digest-cite"
            onClick={() => onOpenClaim(claimId)}
          >
            {index + 1}
          </button>
        ))}
      </span>
    </div>
  )
}

function highlightPassage(text: string, query: string): React.ReactNode {
  const needle = query.trim()
  if (!needle) return text
  const lower = text.toLowerCase()
  const target = needle.toLowerCase()
  const parts: React.ReactNode[] = []
  let cursor = 0
  let index = lower.indexOf(target)
  while (index >= 0) {
    if (index > cursor) parts.push(text.slice(cursor, index))
    parts.push(
      <mark key={`${index}-${parts.length}`}>{text.slice(index, index + needle.length)}</mark>,
    )
    cursor = index + needle.length
    index = lower.indexOf(target, cursor)
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

function displayTitle(title: string | null, uri: string, titleZh?: string | null): string {
  const translated = titleZh?.trim()
  if (translated) return translated
  const trimmed = title?.trim()
  if (trimmed) return trimmed
  if (uri.startsWith('paste://')) return '未命名的文字'
  return uri || '未命名资料'
}


function formatTime(ms: number): string {
  const total = Math.floor(ms / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}


function JudgmentSection({ sourceId }: { sourceId: string }) {
  const [history, setHistory] = useState<Judgment[]>([])
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [showHistory, setShowHistory] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    let cancelled = false
    setShowHistory(false)
    setEditing(false)
    void window.kg
      .judgments(sourceId)
      .then((list) => {
        if (!cancelled) setHistory(list)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [sourceId])

  const current = history.find((item) => !item.supersededBy && !item.clearedAt) ?? null
  const pastVersions = history.filter((item) => item !== current)

  async function save(text: string) {
    setBusy(true)
    setSaveErr('')
    try {
      await window.kg.saveJudgment(sourceId, text)
      setHistory(await window.kg.judgments(sourceId))
      setEditing(false)
      setDraft('')
      setConfirmClear(false)
    } catch (err) {
      // 保存失败保留草稿，不丢用户写的内容，但要把原因说出来
      setSaveErr(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="item-section judgment-section">
      <div className="section-label">我的判断</div>
      {current && !editing && (
        <>
          <p className="judgment-current">我暂时认为：{current.text}</p>
          <div className="judgment-actions">
            <button
              className="btn btn-small btn-ghost"
              onClick={() => {
                setDraft(current.text)
                setEditing(true)
              }}
            >
              改一改
            </button>
            {confirmClear ? (
              <>
                <span className="hint">把这句判断从脉络里移走？（历史仍保留）</span>
                <button className="btn btn-small btn-danger" disabled={busy} onClick={() => void save('')}>
                  确认移走
                </button>
                <button className="btn btn-small btn-ghost" onClick={() => setConfirmClear(false)}>
                  取消
                </button>
              </>
            ) : (
              <button className="btn btn-small btn-ghost" disabled={busy} onClick={() => setConfirmClear(true)}>
                先清空
              </button>
            )}
          </div>
          {saveErr && <div className="error judgment-error">{saveErr}</div>}
        </>
      )}
      {!current && !editing && (
        <button
          className="btn btn-small btn-ghost judgment-empty"
          onClick={() => {
            setDraft('')
            setEditing(true)
          }}
        >
          我暂时认为……（写不写都行）
        </button>
      )}
      {editing && (
        <div className="judgment-edit">
          <TextArea value={draft} onChange={setDraft} placeholder="我暂时认为……" />
          <div className="judgment-actions">
            <button
              className="btn btn-small btn-primary"
              disabled={busy || draft.trim().length === 0}
              onClick={() => void save(draft)}
            >
              记下
            </button>
            <button className="btn btn-small btn-ghost" onClick={() => setEditing(false)}>
              算了
            </button>
          </div>
        </div>
      )}
      {history.length > 1 && (
        <div className="judgment-history">
          <button className="btn btn-small btn-ghost" onClick={() => setShowHistory((v) => !v)}>
            {showHistory ? '收起想法变化' : `想法变过 ${history.length - 1} 次`}
          </button>
          {showHistory && (
            <ul className="judgment-history-list">
              {pastVersions.map((item) => (
                <li key={item.id}>
                  <span className="judgment-history-date">
                    {new Date(item.writtenAt).toLocaleDateString('zh-CN')}
                  </span>
                  {item.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

function LinkHints({
  sourceId,
  onOpenItem,
}: {
  sourceId: string
  onOpenItem?: (id: string) => void
}) {
  const [links, setLinks] = useState<SourceLinkView[]>([])

  useEffect(() => {
    let cancelled = false
    setLinks([])
    void window.kg
      .sourceLinks(sourceId)
      .then((list) => {
        if (!cancelled) setLinks(list)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [sourceId])

  if (links.length === 0) return null

  return (
    <section className="item-section link-hints">
      <div className="section-label">和旧资料有张力</div>
      {links.map((link) => (
        <div className="link-hint" key={link.id}>
          <span className="link-hint-reason">{link.reason || '说法不太一致'}</span>
          <button
            className="btn btn-small btn-ghost"
            onClick={() => onOpenItem?.(link.other.sourceId)}
          >
            看看「{link.other.sourceTitle ?? '这条'}」
          </button>
        </div>
      ))}
    </section>
  )
}
