import { jobStatus, useJobs } from '../activity.js'
import { usePassageTools } from './usePassageTools.js'
import { Feedback } from './Feedback.js'
import { captureAnchor,useHighlights } from './useHighlights.js'
import { useSourceEdits, type EditMode } from './useSourceEdits.js'
import { useModalFocus } from './useModalFocus.js'
import { ReaderDock } from './ReaderDock.js'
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
import { DigestForm, ReportForm } from './ReportEditor.js'
import { TextArea, TextField } from './controls.js'
import { EvidenceDrawer } from './ui.js'
import {
  KIND_LABELS,
  STATUS_LABELS,
  fullDateTime,
  middleEllipsis,
  readingScrollBehavior,
  sourceLabel,
  readError,
  relativeTime,
} from '../lib.js'



type DigestKind = 'learning' | 'fact' | 'opinion'

export function ItemView({
  sourceId,
  focusPassageId,
  startReading = false,
  onBack,
  onAsk,
  onOpenItem,
  onOpenNote,
  onOpenNotes,
  onOpenWeekly,
  onOpenSettings,
  hasConnection = true,
  onReplaceItem,
  onChanged, onRemoved,
}: {
  sourceId: string
  focusPassageId?: string
  startReading?: boolean
  onBack: () => void
  onAsk: (question: string, scope: AskScope) => void
  onOpenItem?: (id: string, passageId?: string) => void
  onOpenNote?: (id: string) => void
  onOpenNotes?: () => void
  onOpenWeekly?: () => void
  onOpenSettings?: () => void
  hasConnection?: boolean
  /** 重新整理后换成新记录：替换当前页而不是叠一层，避免返回落到已删除的旧 id */
  onReplaceItem?: (id: string) => void
  onRemoved: (ids: string[]) => void
  onChanged?: () => void
}) {
  const [activeId, setActiveId] = useState(sourceId)
  const [shareConfigured, setShareConfigured] = useState(false)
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
  const showPassageTools = usePassageTools()
  const [currentPassageId, setCurrentPassageId] = useState<string | null>(null)
  const [pointsOpen, setPointsOpen] = useState(false)
  const [reportBusy, setReportBusy] = useState(false)
  const [shareBusy, setShareBusy] = useState<'page' | 'image' | null>(null)
  const [shareUrl, setShareUrl] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [feedbackBusy, setFeedbackBusy] = useState(false)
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
  const [notice, setNoticeState] = useState('')
  const [noticeNoteId, setNoticeNoteId] = useState<string | null>(null)
  const setNotice = useCallback((message: string, noteId: string | null = null) => {
    setNoticeState(message)
    setNoticeNoteId(noteId)
  }, [])
  const [reloadKey, setReloadKey] = useState(0)
  // 三处手改：原文 / 导读 / 精读。各自独立的编辑草稿与编辑态。
  const [editMode, setEditMode] = useState<EditMode | null>(null)
  const edits = useSourceEdits(activeId)
  const [editHint, setEditHint] = useState('')
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [bodyDraft, setBodyDraft] = useState('')
  const [digestForm, setDigestForm] = useState<SourceDigest | null>(null)
  const [reportForm, setReportForm] = useState<ReportDoc | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [confirmRegen, setConfirmRegen] = useState<'digest' | 'report' | null>(null)

  useEffect(() => {
    setActiveId(sourceId)
    setSelectedQuote('')
    setShareUrl('')
    setViewMode(startReading || focusPassageId ? 'reader' : 'report')
    setPassagesOpen(startReading || Boolean(focusPassageId))
    setCurrentPassageId(null)
    restoredReadingRef.current = null
  }, [sourceId, focusPassageId, startReading])

  useEffect(() => {
    let cancelled = false
    void window.kg
      .health()
      .then((health) => {
        if (!cancelled) setShareConfigured(health.settings.shareQiniuConfigured)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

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

  const [retryJob, setRetryJob] = useState<string | null>(null)
  const jobs = useJobs()

  const retry = useCallback(async () => {
    setRetrying(true)
    setError('')
    setNotice('')
    try {
      const { jobId } = await window.kg.retrySource(activeId)
      setRetryJob(jobId)
      setNotice('已重新排队，完成后会自动显示整理后的内容')
    } catch (err) {
      setError(readError(err))
      setRetrying(false)
    }
  }, [activeId])

  // 跟踪「重新整理」任务：成功后旧记录会被删除换成新 id，这里自动切到新记录，避免 404
  useEffect(() => {
    if (!retryJob) return
    const job = jobStatus(retryJob, jobs)
    if (!job || (job !== 'cancelled' && (job.status === 'running' || job.status === 'queued'))) return
    setRetryJob(null)
    setRetrying(false)
    if (job === 'cancelled') {
      setNotice('已取消重新整理，原内容保留')
    } else if (job.status === 'done') {
      if (job.resultSourceId && job.resultSourceId !== activeId) {
        if (onReplaceItem) onReplaceItem(job.resultSourceId)
        else if (onOpenItem) onOpenItem(job.resultSourceId)
        else setActiveId(job.resultSourceId)
      } else setReloadKey(key => key + 1)
      setNotice('已重新整理完成')
    } else {
      setNotice('重新整理失败，已保留原内容')
      setError(job.error || '请稍后重试')
      setReloadKey(key => key + 1)
    }
  }, [jobs, retryJob, activeId, onOpenItem, onReplaceItem])

  const regenerate = useCallback(async () => {
    setRegenerating(true)
    setError('')
    setNotice('')
    try {
      const result = await window.kg.regenerateDigest(activeId)
      if (result.ok) setNotice(result.extractive ? '模型未返回有效导读，已摘录原文要点' : '导读已更新')
      else setError(result.message ?? '未生成新导读，已有内容已保留。')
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

  const shareAsPage = useCallback(async () => {
    setShareBusy('page')
    setError('')
    setNotice('')
    try {
      const result = await window.kg.shareReport(activeId)
      setShareUrl(result.url)
      const copied = await navigator.clipboard.writeText(result.url).then(
        () => true,
        () => false,
      )
      setNotice(copied ? `分享链接已复制：${result.url}` : `分享链接已生成：${result.url}`)
    } catch (err) {
      setError(readError(err))
    } finally {
      setShareBusy(null)
    }
  }, [activeId])

  const shareAsImage = useCallback(async () => {
    setShareBusy('image')
    setError('')
    setNotice('')
    try {
      const result = await window.kg.shareReportImage(activeId)
      if (result.url) {
        setShareUrl(result.url)
        const copied = await navigator.clipboard.writeText(result.url).then(
          () => true,
          () => false,
        )
        setNotice(
          copied
            ? `长图已存桌面并复制公网链接：${result.url}`
            : `长图已存桌面，公网链接：${result.url}`,
        )
      } else {
        setNotice(`长图已存到桌面：${result.path}`)
      }
    } catch (err) {
      setError(readError(err))
    } finally {
      setShareBusy(null)
    }
  }, [activeId])

  const removeItem = useCallback(async () => {
    setRemoving(true)
    setError('')
    try {
      if (!(await window.kg.deleteResource(activeId)).ok) throw new Error('未能移走该资料')
      onRemoved([activeId])
      onChanged?.()
      onBack()
    } catch (err) {
      setError(readError(err))
      setRemoving(false)
      setConfirmRemove(false)
    }
  }, [activeId, onBack, onChanged, onRemoved])

  const restoreBody = useCallback(async () => {
    setSavingEdit(true)
    setError('')
    try {
      await window.kg.saveBody(activeId, '')
      setShowRawTranscript(false)
      setNotice('已恢复原始正文')
      setReloadKey((key) => key + 1)
    } catch (err) {
      setError(readError(err))
    } finally {
      setSavingEdit(false)
    }
  }, [activeId])

  const switchViewMode = useCallback((next: 'report' | 'reader' | 'digest') => {
    if (savingEdit || (editMode && next === viewMode)) return
    setConfirmRegen(null)
    setConfirmRestore(false)
    setViewMode(next)
    if (next === 'reader') setPassagesOpen(true)
    setEditMode(null)
    setError('')
  }, [editMode, viewMode, savingEdit])

  useEffect(() => {
    if (!editMode) return
    const frame = requestAnimationFrame(() => {
      const panel = document.querySelector('.item-edit-panel')
      panel?.scrollIntoView({ block: 'nearest' })
      panel?.querySelector<HTMLElement>('textarea, input')?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [editMode])

  function startEdit(target?: EditMode) {
    if (!detail || detail.item?.id !== activeId || savingEdit) return
    const mode = target ?? (viewMode === 'reader' ? 'body' : viewMode)
    const display = (draft: { restored: boolean; changed: boolean }) => {
      setEditHint(draft.changed ? '资料有更新，已找回之前的草稿。请核对内容后再保存。'
        : draft.restored ? '已找回本窗口未保存的修改' : '')
    }
    if (mode === 'body') {
      const draft = edits.open('body',
        detail.bodyOverride ?? detail.transcriptClean ?? detail.passages.map(p => p.text).join('\n\n'),
        detail.bodyEditedAt)
      setBodyDraft(draft.value)
      display(draft)
    } else if (mode === 'digest' && detail.item.digest) {
      const draft = edits.open('digest', detail.item.digest, detail.digestEditedAt)
      setDigestForm(draft.value)
      display(draft)
    } else if (mode === 'report' && detail.report) {
      const draft = edits.open('report', detail.report, detail.reportEditedAt ?? detail.reportGeneratedAt)
      setReportForm(draft.value)
      display(draft)
    } else return
    setError('')
    setNotice('')
    setConfirmRegen(null)
    setConfirmRestore(false)
    setConfirmDiscard(false)
    setEditMode(mode)
  }

  function closeEditor() {
    setEditMode(null)
    setDigestForm(null)
    setReportForm(null)
    setBodyDraft('')
    setConfirmDiscard(false)
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.item-edit-actions button')?.focus())
  }

  function cancelEdit() {
    if (!editMode || savingEdit) return
    if (edits.available.has(editMode) && !confirmDiscard) { setConfirmDiscard(true); return }
    edits.discard(editMode)
    closeEditor()
  }

  async function saveEdit() {
    if (!editMode || savingEdit) return
    setSavingEdit(true)
    setError('')
    try {
      if (editMode === 'body') {
        await window.kg.saveBody(activeId, bodyDraft)
        setNotice(bodyDraft.trim() ? '原文已保存；导读和精读可能已过时，需要的话重新生成' : '已清除手改，回到自动整理稿')
      } else if (editMode === 'digest') {
        if (!digestForm) throw new Error('还没有可编辑的导读')
        await window.kg.saveDigest(activeId, digestForm)
        setNotice('导读已保存')
      } else if (editMode === 'report') {
        if (!reportForm) throw new Error('还没有可编辑的精读报告')
        await window.kg.saveReport(activeId, reportForm)
        setNotice('精读报告已保存')
      }
      edits.discard(editMode)
      closeEditor()
      setReloadKey((key) => key + 1)
    } catch (err) {
      setError(readError(err))
    } finally {
      setSavingEdit(false)
    }
  }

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
    setShowRawTranscript(true)
    setCurrentPassageId(focusPassageId)
    const timer = setTimeout(() => {
      document
        .querySelector(`[data-passage-id="${focusPassageId}"]`)
        ?.scrollIntoView({ block: 'center', behavior: readingScrollBehavior() })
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
    if (feedbackBusy) return
    setFeedbackBusy(true)
    setError('')
    try {
      if (!await window.kg.saveFeedback('source', activeId, value)) {
        throw new Error('内容已移走或不存在，评价未保存')
      }
      setFeedbackValue(value)
      setNotice(value === 1 ? '已记录：这篇有用' : '已记录：这篇不太有用')
    } catch (err) {
      setError(readError(err))
    } finally {
      setFeedbackBusy(false)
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
    if (!detail || focusPassageId || viewMode !== 'reader') return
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
        ?.scrollIntoView({ block: 'center', behavior: readingScrollBehavior() })
    }, 160)
    return () => clearTimeout(timer)
  }, [detail, focusPassageId, viewMode])

  useEffect(() => {
    if (!passagesOpen || !detail) return
    const elements = Array.from(
      document.querySelectorAll<HTMLElement>('[data-passage-id]'),
    )
    if (elements.length === 0) return
    const main = elements[0]!.closest<HTMLElement>('.main')
    if (!main) return
    let frame = 0
    // Use the passage crossing the reading line, even when several fit on screen.
    const update = () => {
      frame = 0
      const line = main.getBoundingClientRect().top + main.clientHeight / 2
      if (elements[0]!.getBoundingClientRect().top > line ||
          elements[elements.length - 1]!.getBoundingClientRect().bottom < line) return
      let lo = 0, hi = elements.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (elements[mid]!.getBoundingClientRect().bottom < line) lo = mid + 1
        else hi = mid
      }
      setCurrentPassageId(elements[lo]!.dataset.passageId ?? null)
    }
    const scroll = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    main.addEventListener('scroll', scroll)
    return () => {
      cancelAnimationFrame(frame)
      main.removeEventListener('scroll', scroll)
    }
  }, [passagesOpen, detail, viewMode, originalQuery, showRawTranscript])

  const pendingReading = useRef<(() => void) | null>(null)
  useEffect(() => () => {
    pendingReading.current?.()
    pendingReading.current = null
  }, [detail?.item?.id])

  useEffect(() => {
    const itemId = detail?.item?.id
    if (!itemId || !currentPassageId || originalQuery.trim()) return
    pendingReading.current = () => {
      void window.kg.saveReadingState(itemId, currentPassageId, readerMode)
        .then(ok => { if (!ok) setNotice('阅读位置未保存，资料或段落已变化') })
        .catch(error => setNotice(readError(error)))
    }
    const timer = setTimeout(() => {
      pendingReading.current?.()
      pendingReading.current = null
    }, 700)
    return () => clearTimeout(timer)
  }, [currentPassageId, readerMode, detail?.item?.id, originalQuery])

  const item = detail?.item ?? null
  const isSample = item?.uri.startsWith('starter://')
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

  const excerpts = useHighlights(activeId, viewMode === 'reader',
    [readerMode, originalQuery, showRawTranscript, notice, noticeNoteId].join(':'), detail)
  const showPassages = viewMode === 'reader' || passagesOpen

  function focusFollowUp() {
    document
      .querySelector('.item-followup')
      ?.scrollIntoView({ behavior: readingScrollBehavior(), block: 'center' })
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
      await saveAnchor(noteId,quote)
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
      const noteId = await window.kg.saveNote({
        title: `${value.slice(0, 24)}${value.length > 24 ? '…' : ''}`,
        body: `${value
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n')}\n\n—— ${item?.title ?? item?.uri ?? ''}`,
        sourceIds: [activeId],
      })
      await saveAnchor(noteId,value)
      setNotice('已存为摘录，可以在「笔记」里查看', noteId)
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
      if (!await window.kg.updateNote(note.id, { body, addSource: activeId })) {
        throw new Error('这条笔记已被删除')
      }
      await saveAnchor(note.id,selectedQuote)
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

  const anchor=useRef<ReturnType<typeof captureAnchor>>(undefined)
  async function saveAnchor(noteId:string,text:string) {
    const mark=anchor.current
    if(mark?.sourceId===activeId&&mark.quote===text){
      await window.kg.work('anchor',{...mark,noteId})
      anchor.current=undefined
    }
  }

  function captureSelection() {
    const text = window.getSelection()?.toString().trim() ?? ''
    anchor.current=captureAnchor(activeId,text)
    setSelectedQuote(text.length >= 2 ? text : '')
  }

  const originalSection = !item ? null : (
    <section className="item-section item-reader-section">
      <div className="item-original-head">
        <div className="section-label">原文</div>
        <div className="item-original-actions">
          {/^https?:/i.test(item.uri) && (
            <button
              className="btn btn-small"
              onClick={() => void window.kg.openExternal(item.uri).catch(err => setError(readError(err)))}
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
            <div className="item-selection-bar">
              <span className="item-selection-preview" data-tip={selectedQuote}>
                已选「{selectedQuote.slice(0, 14)}{selectedQuote.length > 14 ? '…' : ''}」
              </span>
              <button
                className="btn btn-small btn-ghost"
                data-tip={selectedQuote.slice(0, 120)}
                onClick={() => {
                  void navigator.clipboard
                    .writeText(`${selectedQuote}\n\n—— ${item.title ?? item.uri}`)
                    .then(() => setNotice('已复制引用'))
                }}
              >
                复制引用
              </button>
              <button className="btn btn-small" disabled={noteBusy}
                onClick={() => {
                  void savePassageNote(selectedQuote)
                  setSelectedQuote('')
                  window.getSelection()?.removeAllRanges()
                }}>高亮摘录</button>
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
                data-tip={selectedQuote.slice(0, 120)}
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
              <button
                className="btn btn-small btn-ghost"
                onClick={() => {
                  setSelectedQuote('')
                  window.getSelection()?.removeAllRanges()
                }}
                aria-label="取消选中"
              >
                ×
              </button>
            </div>
          )}
          {item.kind !== 'web' &&
            item.kind !== 'synthesis' &&
            !isSample &&
            !item.uri.startsWith('paste://') &&
            !item.uri.startsWith('synthesis://') && (
            <button
              className="btn btn-small btn-ghost"
              onClick={() => void window.kg.revealSource(activeId).catch(err => setError(readError(err)))}
            >
              打开文件位置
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
              {(detail?.passages?.length ?? 0) > 0 && (
                <button
                  type="button"
                  className="btn btn-small btn-ghost"
                  onClick={() => setShowRawTranscript(true)}
                >
                  {detail?.transcriptClean ? '看逐段原稿' : '看逐段原文'}（{detail?.passages?.length ?? 0} 段）
                </button>
              )}
              {bodyIsEdited && (
                <button
                  type="button"
                  className="btn btn-small btn-ghost"
                  disabled={savingEdit}
                  onClick={() => {
                    if (confirmRestore) { setConfirmRestore(false); void restoreBody() }
                    else setConfirmRestore(true)
                  }}
                >
                  {confirmRestore ? '确认清除手改正文' : '恢复原始正文'}
                </button>
              )}
              {confirmRestore && <button className="btn btn-small btn-ghost" onClick={() => setConfirmRestore(false)}>取消</button>}
              <button
                type="button"
                className="btn btn-small btn-ghost"
                onClick={() => startEdit('body')}
              >
                {edits.available.has('body') ? '继续编辑原文' : '编辑原文'}
              </button>
              <button
                type="button"
                className="btn btn-small btn-ghost"
                onClick={() => {
                  void navigator.clipboard.writeText(bodyText).then(
                    () => setNotice('已复制正文'),
                    () => setError('复制失败，请手动选择正文'),
                  )
                }}
              >
                复制正文
              </button>
            </span>
          </div>
          {bodyText.split(/\n{2,}/).map((para, index) => (
            <p className="transcript-clean-para" key={index} onMouseUp={captureSelection}>
              {para}
            </p>
          ))}
        </div>
      ) : passagesOpen ? (
        <>
          {bodyText && (
            <div className="item-original-search">
              <span className="hint">
                {detail?.transcriptClean ? '正在看语音逐段原稿（碎片为转写原始形态）' : '正在看逐段原文'}
              </span>
              <button
                type="button"
                className="btn btn-small btn-ghost"
                onClick={() => setShowRawTranscript(false)}
              >
                {detail?.transcriptClean ? '回到整理稿' : '回到正文'}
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
                  onPointerEnter={event => showPassageTools(event.currentTarget)}
                  onPointerMove={event => {
                    // 滚动或切页后，段落可能已在鼠标下，首次移动不一定有 pointerenter。
                    if (!event.currentTarget.hasAttribute('data-tools')) showPassageTools(event.currentTarget)
                  }}
                  onFocus={event => showPassageTools(event.currentTarget)}
                  onClick={() => setCurrentPassageId(passage.id)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return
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
                          void navigator.clipboard.writeText(passage.text).then(
                            () => setNotice('已复制这段原文'),
                            () => setError('复制失败，请手动选择原文'),
                          )
                        }}
                      >
                        复制这段
                      </button>
                    </div>
                  )}

                  {viewMode === 'reader' && (
                    <div
                      className="item-passage-actions"
                      role="group"
                      aria-label="这段原文的操作"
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
                          void navigator.clipboard.writeText(passage.text).then(
                            () => setNotice('已复制这段原文'),
                            () => setError('复制失败，请手动选择原文'),
                          )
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
                      onMouseUp={captureSelection}
                      onKeyUp={captureSelection}
                    >
                      {originalQuery.trim() ? (
                        highlightPassage(passage.text, originalQuery)
                      ) : (passage.text.match(/```/g)?.length ?? 0) % 2 === 0 ? (
                        <ArticleMarkdown
                          text={passage.text}
                          onOpenLink={(url) => void window.kg.openExternal(url).catch(err => setError(readError(err)))}
                        />
                      ) : (
                        passage.text
                      )}
                    </div>
                  ) : null}
                  {readerMode !== 'original' && (
                    passage.translation ? (
                      <div className="item-passage-translation" onMouseUp={captureSelection}>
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
      {!editMode && detail && item && (viewMode === 'reader' || (viewMode === 'report' && detail.report)) && (
        <ReaderDock excerpts={excerpts} onNote={onOpenNote} detail={detail} current={currentPassageId} report={viewMode === 'report'}
          clean={!!bodyText && !showRawTranscript}
          onBack={onBack} onRelated={openRelated}
          onReflect={() => requestAnimationFrame(() => {
            const block = document.querySelector('.judgment-section')
            block?.scrollIntoView({block:'center'})
            block?.querySelector<HTMLElement>('textarea,button')?.focus({preventScroll:true})
          })}
          onJump={id => {
            setOriginalQuery('')
            setCurrentPassageId(id)
            requestAnimationFrame(() => document.querySelector(`[data-passage-id="${CSS.escape(id)}"]`)?.scrollIntoView({block:'center'}))
          }} />
      )}
      <div className="item-head">
        <div className="item-head-main">
          {item && (
            <>
              <div className="item-eyebrow">
                <span className="inbox-kind">{isSample ? '内置示例' : KIND_LABELS[item.kind] ?? item.kind}</span>
                {!isSample && (
                  <span className="item-uri" data-tip={/^https?:/i.test(item.uri) ? item.uri.split(/[?#]/)[0] : item.uri.includes('://') ? undefined : item.uri}>
                    {middleEllipsis(sourceLabel(item.uri), 64)}
                  </span>
                )}
              </div>
              <h1 className="item-title">{displayTitle(item.title, item.uri, item.titleZh)}</h1>
              {item.titleZh && item.title && (
                <div className="item-original-title">{item.title}</div>
              )}
              <div className="item-meta">
                <span className={`inbox-status status-${status}`}>{STATUS_LABELS[status]}</span>
                <span data-tip={fullDateTime(item.fetchedAt)}>{relativeTime(item.fetchedAt)}保存</span>
                <span className="item-meta-dot">·</span>
                <span>{readingMinutes ? `原文约 ${readingMinutes} 分钟` : '暂无阅读时长'}</span>
              </div>
            </>
          )}
        </div>
        <div className="item-head-actions">
          <button className="btn btn-small" onClick={()=>void window.kg.work('pin',activeId)
            .then(()=>setNotice('已加入复习，可在「专题与复习」的全部观点中查看')).catch(e=>setError(readError(e)))}>加入复习</button>
          {viewMode === 'digest' && (
            <button
              className="btn btn-small"
              disabled={!digest}
              onClick={() => void copyDigest()}
            >
              复制导读
            </button>
          )}
          {!isSample && (
            <button
              className="btn btn-small"
              disabled={retrying}
              data-tip="保留旧内容，新抽取成功后再替换；失败会自动恢复"
              onClick={() => void retry()}
            >
              {retrying ? '重新排队中…' : '重新整理'}
            </button>
          )}
          {confirmRemove ? (
            <span className="inline-confirm">
              <span>移到「最近移走」？原文保留 30 天。</span>
              <button
                className="btn btn-small btn-danger"
                disabled={removing}
                onClick={() => void removeItem()}
              >
                {removing ? '移走中…' : '确认移走'}
              </button>
              <button className="btn btn-small" onClick={() => setConfirmRemove(false)}>
                取消
              </button>
            </span>
          ) : (
            <button
              className="btn btn-small btn-ghost"
              onClick={() => setConfirmRemove(true)}
            >
              移走
            </button>
          )}
          <button className="btn btn-small btn-ghost item-back" onClick={onBack}>
            返回
          </button>
        </div>
      </div>

      {item && (
        <>
        {!hasConnection && (!detail?.report || !item.digest) && (
          <div className="panel today-model-banner" style={{ marginBottom: 'var(--space-3)' }}>
            <span>当前未连接 AI 模型：你仍可阅读原文、划词摘录和记笔记；连接模型后可生成导读、精读与翻译。</span>
            {onOpenSettings && (
              <button className="btn btn-small btn-primary" onClick={onOpenSettings}>
                去连接模型
              </button>
            )}
          </div>
        )}
        <div className="item-view-bar">
          <div className="reader-mode item-view-mode">
            {detail?.report && (
              <button
                className={viewMode === 'report' ? 'active' : ''}
                onClick={() => switchViewMode('report')}
              >
                精读
              </button>
            )}
            <button
              className={viewMode === 'reader' ? 'active' : ''}
              onClick={() => switchViewMode('reader')}
            >
              原文
            </button>
            <button
              className={viewMode === 'digest' ? 'active' : ''}
              onClick={() => switchViewMode('digest')}
            >
              要点
            </button>
          </div>
          <span className="item-view-bar-hint">
            {editMode ? '编辑中' : viewMode === 'reader'
              ? '选中文字可以摘录或提问'
              : viewMode === 'report'
                ? '点击引用可查看原文依据'
                : '点击要点旁的引用可回到原文'}
          </span>
          {item && !editMode && (
            <div className="item-edit-actions">
              {viewMode === 'reader' && (
                <button className="btn btn-small btn-ghost" onClick={() => startEdit()}>
                  {edits.available.has('body') ? '继续编辑原文' : '编辑原文'}
                </button>
              )}
              {viewMode === 'digest' && digest && (
                <>
                  <button className="btn btn-small btn-ghost" onClick={() => startEdit()}>
                    {edits.available.has('digest') ? '继续编辑要点' : '编辑要点'}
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
              {!editMode && viewMode === 'report' && detail?.report && (
                <>
                  <button className="btn btn-small btn-ghost" onClick={() => startEdit()}>
                    {edits.available.has('report') ? '继续编辑精读' : '编辑精读'}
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
        </>
      )}

      {editMode && (
        <div className="panel item-edit-panel" inert={savingEdit} aria-busy={savingEdit}>
          <div className="item-edit-head">
            <div>
              <div className="item-edit-title">
                {editMode === 'body'
                  ? '编辑原文'
                  : editMode === 'digest'
                    ? '编辑导读'
                    : '编辑精读报告'}
              </div>
              <div className="hint">
                {editMode === 'body'
                  ? '可调整转写或正文。原始文件会保留，保存后可重新生成要点和精读。'
                  : '可逐项修改，保存后替换当前版本。'}
              </div>
            </div>
          </div>
          {editHint && <div className="hint" role="status">{editHint}</div>}
          {editMode === 'body' && (
            <TextArea
              className="item-edit-textarea item-edit-prose"
              placeholder="编辑原文，清空后保存可恢复原稿"
              value={bodyDraft}
              onChange={value => { setBodyDraft(value); edits.remember('body', value); setConfirmDiscard(false) }}
            />
          )}
          {editMode === 'digest' &&
            (digestForm ? (
              <DigestForm value={digestForm} onChange={value => { setDigestForm(value); edits.remember('digest', value); setConfirmDiscard(false) }} />
            ) : (
              <div className="hint">这篇还没有可编辑的导读。</div>
            ))}
          {editMode === 'report' &&
            (reportForm ? (
              <ReportForm value={reportForm} onChange={value => { setReportForm(value); edits.remember('report', value); setConfirmDiscard(false) }} />
            ) : (
              <div className="hint">这篇还没有可编辑的精读报告。</div>
            ))}
          <div className="item-edit-footer">
            {edits.available.has(editMode) && <span className="hint" role="status">
              {confirmDiscard ? '放弃后不能找回本次修改' : '尚未保存，切页会保留草稿'}
            </span>}
            {confirmDiscard && <button className="btn btn-small btn-ghost" onClick={() => setConfirmDiscard(false)}>继续编辑</button>}
            <button className="btn btn-small btn-ghost" onClick={cancelEdit} disabled={savingEdit}>
              {confirmDiscard ? '确认放弃' : edits.available.has(editMode) ? '放弃修改' : '取消'}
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

      {!editMode && viewMode === 'report' && detail?.report && (
        <article className="report-doc">
          {(!item || detail.report.title.trim() !== displayTitle(item.title, item.uri, item.titleZh).trim()) && (
            <h2 className="report-title">{detail.report.title}</h2>
          )}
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
                ).then(() => setNotice('已复制报告 Markdown'), () => setError('无法写入剪贴板，请手动复制报告'))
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
            <button
              className="btn btn-small"
              disabled={shareBusy !== null}
              onClick={() => void shareAsImage()}
              data-tip="整篇截成一张长图，存桌面并在配好七牛时给公网链接"
            >
              {shareBusy === 'image' ? '生成中…' : '生成长图'}
            </button>
            {shareConfigured ? (
              <button
                className="btn btn-small btn-primary"
                disabled={shareBusy !== null}
                onClick={() => void shareAsPage()}
                data-tip="把这篇精读发成公开网页，复制公网链接"
              >
                {shareBusy === 'page' ? '发布中…' : '分享网页'}
              </button>
            ) : (
              <button
                className="btn btn-small btn-ghost"
                onClick={() =>
                  onOpenSettings
                    ? onOpenSettings()
                    : setNotice('先在「设置 → 分享与长图」里配置七牛，才能生成公网分享网页')
                }
                data-tip="需要先在设置里配置图床"
              >
                分享网页（需配置图床）
              </button>
            )}
          </div>
          {shareUrl && (
            <div className="report-share-link">
              <span className="hint">公网链接</span>
              <a href={shareUrl} onClick={(event) => { event.preventDefault(); void window.kg.openExternal(shareUrl).catch(err => setError(readError(err))) }}>
                {shareUrl}
              </a>
            </div>
          )}
        </article>
      )}

      {!editMode && viewMode === 'digest' && !detail?.report && item && (
        <div className="panel report-generate-cta">
          <div>
            <div style={{ fontSize: 'var(--text-sm)' }}>这篇还没有精读报告</div>
            <div className="hint">提炼主要观点，保留原文依据和需要核实的细节。</div>
          </div>
          <button
            className="btn btn-small btn-primary"
            disabled={reportBusy}
            onClick={() => void makeReport()}
          >
            {reportBusy ? '正在生成…' : detail?.reportError ? '重试生成报告' : '生成精读报告'}
          </button>
        </div>
      )}

      <Feedback message={notice}>
        {noticeNoteId && (onOpenNote || onOpenNotes) && (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => {
              if (onOpenNote) onOpenNote(noticeNoteId)
              else onOpenNotes?.()
            }}
          >
            查看笔记 →
          </button>
        )}
      </Feedback>

      {loading && !detail && <div className="panel item-loading">正在打开这一篇…</div>}

      {error && <div className="error" role="alert">{error}</div>}

      {!loading && !item && !error && (
        <div className="panel item-status-panel">
          <div className="item-status-title">没有找到这条资料</div>
          <div className="item-status-sub">它可能已经被删除，回到资料列表看看其他内容。</div>
        </div>
      )}

      {!editMode && item && (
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
                                          ?.scrollIntoView({ block: 'center', behavior: readingScrollBehavior() })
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
                    disabled={feedbackBusy}
                    aria-pressed={feedbackValue === 1}
                    className={feedbackValue === 1 ? 'active' : ''}
                    onClick={() => void sendFeedback(1)}
                  >
                    有用
                  </button>
                  <button
                    disabled={feedbackBusy}
                    aria-pressed={feedbackValue === -1}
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
                <div className="section-label">阅读建议</div>
                <span
                  className={
                    digest.worthReading === 'read_original'
                      ? 'worth-badge read-original'
                      : 'worth-badge summary-only'
                  }
                >
                  {digest.worthReading === 'read_original'
                    ? '建议读原文，核对关键细节和论证过程。'
                    : '可先读要点，需要细节时再对照原文。'}
                </span>
              </section>

              <div className="item-feedback">
                <span>这个导读对你有用吗？</span>
                <button
                  disabled={feedbackBusy}
                  aria-pressed={feedbackValue === 1}
                  className={feedbackValue === 1 ? 'active' : ''}
                  onClick={() => void sendFeedback(1)}
                >
                  有用
                </button>
                <button
                  disabled={feedbackBusy}
                  aria-pressed={feedbackValue === -1}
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

      <EvidenceDrawer
        claim={drawer}
        onClose={() => setDrawer(null)}
        onOpenSource={(sid, pid) => {
          if (sid === activeId && pid) {
            setOriginalQuery('')
            setShowRawTranscript(true)
            switchViewMode('reader')
            setCurrentPassageId(pid)
            window.setTimeout(() => {
              document.querySelector(`[data-passage-id="${pid}"]`)?.scrollIntoView({ behavior: readingScrollBehavior(), block: 'center' })
            }, 80)
          } else if (onOpenItem) {
            onOpenItem(sid, pid)
          }
        }}
      />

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

  const backdropRef = useModalFocus(true, '.note-picker-new input')

  return (
    <div
      className="note-picker-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="保存为笔记"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !busy) {
          event.stopPropagation()
          onClose()
        }
      }}
      ref={backdropRef}
      aria-busy={busy}
      onClick={() => { if (!busy) onClose() }}
    >
      <div className="note-picker" onClick={(event) => event.stopPropagation()}>
        <div className="note-picker-head">
          <h3>合并到笔记</h3>
          <button className="btn btn-small btn-ghost" disabled={busy} onClick={onClose}>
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
            <div className="hint" style={{ padding: 'var(--space-4) 0', textAlign: 'center' }}>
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
  // 有文字就展示：用户手添的要点没有 claimIds，也要能看到；cite 角标只在有依据时出现
  const usable = items.filter((item) => item.text.trim().length > 0)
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
                    data-tip="查看原文依据"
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
  return sourceLabel(uri)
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
                setSaveErr('')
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
        </>
      )}
      {!current && !editing && (
        <button
          className="btn btn-small btn-ghost judgment-empty"
          onClick={() => {
            setSaveErr('')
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
            <button
              className="btn btn-small btn-ghost"
              onClick={() => {
                setSaveErr('')
                setEditing(false)
              }}
            >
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
      {saveErr && <div className="error judgment-error">{saveErr}</div>}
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
