import { Feedback } from './Feedback.js'
import { History } from './History.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type {
  ArticleAudit,
  ArticleOutline,
  ArticleTemplate,
  RewriteMode,
  TransitionSuggestion,
  HeadingSuggestion,
  ClaimEvidence,
  OutlinePoint,
  OutlineSection,
} from '../../shared/models.js'
import { TextArea, TextField } from './controls.js'
import { MarkdownAnswer } from './Markdown.js'
import { insertAfterSection, replaceSectionHeading } from '../../core/writing/markdown.js'
import { EvidenceDrawer } from './ui.js'
import { readError } from '../lib.js'
import { InlineText } from './Markdown.js'

interface Draft {
  markdown: string
  claims: ClaimEvidence[]
}

interface SavedDraft {
  sources?:string[]
  version: 1
  topic: string
  template: ArticleTemplate
  outline: ArticleOutline | null
  draft: Draft | null
  savedAt: number
}

const TEMPLATE_VALUES: ArticleTemplate[] = [
  'free',
  'opinion',
  'tutorial',
  'comparison',
  'research',
  'brief',
]

function savedDraftKey(
  sourceIds: string[],
  brief: boolean,
  initialTopic?: string,
): string {
  const base = `kg.writeDraft:${brief ? 'brief' : [...sourceIds].sort().join(',')}`
  return initialTopic ? `${base}:topic:${encodeURIComponent(initialTopic)}` : base
}

function readSavedDraft(key: string, stored?:string|null): SavedDraft | null {
  try {
    const raw = stored === undefined ? localStorage.getItem(key) : stored
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SavedDraft> | null
    if (!parsed || typeof parsed !== 'object') return null
    if (!parsed.outline && !parsed.draft) return null
    if (parsed.outline && !Array.isArray(parsed.outline.sections)) return null
    return {
      version: 1,
      topic: typeof parsed.topic === 'string' ? parsed.topic : '',
      template: TEMPLATE_VALUES.includes(parsed.template as ArticleTemplate)
        ? (parsed.template as ArticleTemplate)
        : 'free',
      outline: parsed.outline ?? (parsed.draft ? {title:parsed.topic||'未命名',thesis:'',sections:[]}:null),
      draft: parsed.draft ?? null,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
    }
  } catch {
    return null
  }
}

export function WriteView(props:Omit<Parameters<typeof Editor>[0],'stored'>) {
  const key=savedDraftKey(props.sourceIds,!!props.brief,props.initialTopic)
  const [stored, setStored] = useState<string | null>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    const local = localStorage.getItem(key)
    const backup = readSavedDraft(key, local)
    void window.kg.work('draft', { key }).then(value => {
      if (!live) return
      const saved = readSavedDraft(key, value)
      setStored(backup && (!saved || backup.savedAt > saved.savedAt) ? local : value)
    }).catch(err => {
      if (!live) return
      if (backup) setStored(local)
      else setError(readError(err))
    })
    return () => { live = false }
  }, [key])
  if(error)return <div role="alert">{error}<button className="btn" onClick={props.onBack}>返回</button></div>
  if(stored===undefined)return <div className="hint">正在读取草稿…</div>
  return <Editor {...props} key={key} stored={stored} />
}

function Editor({
  stored,
  sourceIds,
  brief = false,
  initialTopic,
  hasConnection = true,
  onOpenSettings,
  onOpenSource,
  onOpenNote,
  onBack,
}: {
  stored:string|null
  sourceIds: string[]
  brief?: boolean
  initialTopic?: string
  hasConnection?: boolean
  onOpenSettings?: () => void
  onOpenSource?: (id: string, passageId?: string) => void
  onOpenNote?: (id: string) => void
  onBack: () => void
}) {
  const preview = localStorage.getItem('kg.writePreview') === '1'
  const storageKey = savedDraftKey(sourceIds, brief, initialTopic)
  const restored = useMemo(
    () => (preview ? null : readSavedDraft(storageKey,stored)),
    [preview, storageKey, stored],
  )
  const [topic, setTopic] = useState(
    () =>
      restored?.topic ??
      initialTopic ??
      (brief ? '本周简报：最近 7 天我存了什么' : ''),
  )
  const [template, setTemplate] = useState<ArticleTemplate>(
    () => restored?.template ?? (brief ? 'brief' : 'free'),
  )
  const [outline, setOutline] = useState<ArticleOutline | null>(
    () => restored?.outline ?? (preview ? PREVIEW_OUTLINE : null),
  )
  const [draft, setDraft] = useState<Draft | null>(
    () => restored?.draft ?? (preview ? PREVIEW_DRAFT : null),
  )
  const [focused, setFocused] = useState(false)
  const [editingDraft, setEditingDraft] = useState(false)
  const [audit, setAudit] = useState<ArticleAudit | null>(null)
  const [busy, setBusy] = useState<'outline' | 'draft' | 'audit' | null>(null)
  const [noteBusy, setNoteBusy] = useState(false)
  const [noteSaved, setNoteSaved] = useState(false)
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null)
  const [confirmDeleteSection, setConfirmDeleteSection] = useState<number | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [drawer, setDrawer] = useState<ClaimEvidence | null>(null)
  const [rewriting, setRewriting] = useState<number | null>(null)
  const [selectedDraft, setSelectedDraft] = useState('')
  const [rewritingSelection, setRewritingSelection] = useState(false)
  const [transitions, setTransitions] = useState<TransitionSuggestion[]>([])
  const [headings, setHeadings] = useState<HeadingSuggestion[]>([])
  const [suggesting, setSuggesting] = useState(false)
  const [suggestingHeadings, setSuggestingHeadings] = useState(false)
  const [materialsOpen, setMaterialsOpen] = useState(false)
  const [materialQuery, setMaterialQuery] = useState('')
  const materialTrigger = useRef<HTMLButtonElement>(null)
  const pendingSave = useRef<SavedDraft | null>(null)
  const checkpoint=useRef(false)
  const editingSession=useRef(false)
  const request=useRef('')
  // These operations may finish after an edit, a history restore, or a discard.
  const current = useRef({ draft, outline })
  useLayoutEffect(() => { current.current = { draft, outline } }, [draft, outline])
  const draftChanged = useCallback((before: Draft, plan?: ArticleOutline) => {
    if (current.current.draft === before && (!plan || current.current.outline === plan)) return false
    setNotice('内容已经变更，本次结果未应用。可基于新内容重试。')
    return true
  }, [])

  const [saveState,setSaveState]=useState(restored ? '已恢复草稿' : '草稿自动保存')
  const writes = useRef(Promise.resolve())
  const dispatched = useRef<SavedDraft | null>(null)
  const [saveError, setSaveError] = useState('')
  const [discarding, setDiscarding] = useState(false)
  function persist(payload: SavedDraft) {
    if (dispatched.current === payload) return
    dispatched.current = payload
    const value = JSON.stringify(payload)
    let local = false
    try { localStorage.setItem(storageKey, value); local = true } catch { /* 仍尝试写入资料库 */ }
    const force = checkpoint.current
    checkpoint.current = false
    setSaveState('正在保存…')
    setSaveError('')
    // 写入串行化，只有最新一次提交可以更新保存提示。清空草稿也等待在途写入。
    writes.current = writes.current.then(async () => {
      await window.kg.work('putDraft', { key: storageKey, value, checkpoint: force })
      if (local && !preview && localStorage.getItem(storageKey) === value) localStorage.removeItem(storageKey)
      if (pendingSave.current === payload) {
        pendingSave.current = null
        setSaveState('已保存到资料库')
        setSaveError('')
      }
    }).catch(err => {
      if (pendingSave.current !== payload) return
      dispatched.current = null
      setSaveState('保存失败')
      setSaveError((local ? '已保留本机副本。' : '请先复制正文再离开。') + readError(err))
    })
  }

  useEffect(() => {
    if (busy === 'draft') return
    // Opening a draft is a read. Leave its timestamp and history untouched.
    if (restored && !preview && !pendingSave.current && !checkpoint.current &&
        topic === restored.topic && template === restored.template &&
        draft === restored.draft && outline === restored.outline) return
    if (!outline && !draft) {
      pendingSave.current = null
      return
    }
    const payload: SavedDraft = {
      sources: sourceIds,
      version: 1,
      topic,
      template,
      outline,
      draft,
      savedAt: Date.now(),
    }
    pendingSave.current = payload
    setSaveState('正在保存…')
    const timer=window.setTimeout(()=>{
      if(pendingSave.current===payload)persist(payload)
    },checkpoint.current?0:350)
    return ()=>window.clearTimeout(timer)
  }, [storageKey, topic, template, outline, draft,busy])

  useEffect(()=>{
    const flush=()=>{if(pendingSave.current)persist(pendingSave.current)}
    window.addEventListener('pagehide',flush)
    return ()=>{window.removeEventListener('pagehide',flush);flush()}
  },[storageKey])

  useEffect(() => {
    if (!window.kg?.onWriteEvent) return
    return window.kg.onWriteEvent((event) => {
      if (!request.current || event.requestId!==request.current || event.kind !== 'draft' || !event.delta) return
      setDraft((prev) => ({
        markdown: (prev?.markdown ?? '') + event.delta,
        claims: prev?.claims ?? [],
      }))
    })
  }, [])

  function beginWriting() {
    if(!outline)setOutline({title:topic.trim()||'未命名文章',thesis:'',sections:[]})
    setDraft({markdown:'',claims:[]})
    editingSession.current=true
    setEditingDraft(true)
    setFocused(true)
    requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.write-editor-input')?.focus())
  }

  const generateOutline = useCallback(async () => {
    setBusy('outline')
    setError('')
    setNotice('')
    const before = current.current
    try {
      const next = await window.kg.outlineArticle(sourceIds, topic, template)
      if (before !== current.current) {
        setNotice('内容已经变更，保留当前大纲和正文。')
        return
      }
      if (next.fallback && before.outline) {
        setError('模型未完成大纲，已保留当前内容。请检查连接后重试。')
        return
      }
      checkpoint.current = true
      setOutline(next)
      setTransitions([])
      setHeadings([])
      setNoteSaved(false)
      setNotice(next.fallback ? '模型未完成，已按资料整理出大纲。'
        : before.draft ? '已更新大纲，现有正文已保留。' : '大纲已生成，可以修改后再写正文')
    } catch (err) {
      setError(readError(err))
    } finally {
      setBusy(null)
    }
  }, [sourceIds, topic, template])

  const generateDraft = useCallback(async () => {
    if (!outline) return
    const previousDraft = draft
    setBusy('draft')
    setError('')
    setNotice('')
    setEditingDraft(false)
    setAudit(null)
    setDraft({ markdown: '', claims: [] })
    try {
      request.current=crypto.randomUUID()
      const next = await window.kg.draftArticle(sourceIds, outline, request.current)
      if (current.current.outline !== outline || (next.fallback && previousDraft?.markdown.trim())) {
        setDraft(previousDraft)
        setError(next.fallback ? '模型未完成正文，原稿已保留。请检查连接后重试。'
          : '大纲已经修改，未应用旧大纲生成的正文。')
        return
      }
      checkpoint.current = true
      setDraft(next)
      setNoteSaved(false)
      setTransitions([])
      setHeadings([])
      setNotice(next.fallback ? '模型未完成正文，已按大纲列出要点。可编辑或重试。' : '正文已生成，可以审稿或保存为笔记')
    } catch (err) {
      setDraft(previousDraft)
      setError(readError(err))
    } finally {
      request.current=''
      setBusy(null)
    }
  }, [sourceIds, outline, draft])

  function closeMaterials() {
    setMaterialsOpen(false)
    materialTrigger.current?.focus()
  }

  function insertMaterial(claim: ClaimEvidence) {
    if (!draft || draftChanged(draft)) return
    const block = `\n\n> ${claim.quote.replace(/\n/g, '\n> ')}\n\n[claim:${claim.claimId}]\n`
    setDraft({
      markdown: `${draft.markdown.trimEnd()}${block}`,
      claims: draft.claims.some((item) => item.claimId === claim.claimId)
        ? draft.claims
        : [...draft.claims, claim],
    })
    setNoteSaved(false)
    setAudit(null)
    setTransitions([])
    setHeadings([])
    setNotice('已把素材插入正文末尾，引用会自动编号')
  }

  function editDraftMarkdown(value: string) {
    setNotice('')
    if(!editingSession.current && draft?.markdown.trim()){
      checkpoint.current=true
      editingSession.current=true
    }
    setDraft((current) => (current ? { ...current, markdown: value } : current))
    setNoteSaved(false)
    setAudit(null)
    setTransitions([])
    setHeadings([])
  }

  const runAudit = useCallback(async () => {
    if (!draft) return
    setBusy('audit')
    setError('')
    setNotice('')
    try {
      const next = await window.kg.auditArticle(sourceIds, draft.markdown)
      if (draftChanged(draft)) return
      setAudit(next)
      if (next.fallback) setNotice('模型审稿未完成，以下仅为本地引用检查。')
    } catch (err) {
      setError(readError(err))
    } finally {
      setBusy(null)
    }
  }, [sourceIds, draft, draftChanged])

  async function suggestTransitionsForDraft() {
    if (!draft || !outline) return
    setSuggesting(true)
    setError('')
    setNotice('')
    try {
      const next = await window.kg.suggestTransitions(sourceIds, outline, draft.markdown)
      if (draftChanged(draft, outline)) return
      setTransitions(next)
      if (next.length === 0) setNotice('这次没有生成过渡句建议')
    } catch (err) {
      setError(readError(err))
    } finally {
      setSuggesting(false)
    }
  }

  function applyTransition(suggestion: TransitionSuggestion) {
    if (!draft) return
    setDraft({
      ...draft,
      markdown: insertAfterSection(draft.markdown, suggestion.afterSection, suggestion.text),
    })
    setNoteSaved(false)
    setTransitions((current) => current.filter((item) => item !== suggestion))
    setAudit(null)
    setNotice('已插入过渡句')
  }

  async function suggestHeadingsForDraft() {
    if (!draft || !outline) return
    setSuggestingHeadings(true)
    setError('')
    setNotice('')
    try {
      const next = await window.kg.suggestHeadings(sourceIds, outline, draft.markdown)
      if (draftChanged(draft, outline)) return
      setHeadings(next)
      if (next.length === 0) setNotice('这次没有生成小标题建议')
    } catch (err) {
      setError(readError(err))
    } finally {
      setSuggestingHeadings(false)
    }
  }

  function applyHeading(suggestion: HeadingSuggestion) {
    if (!draft) return
    const markdown = replaceSectionHeading(draft.markdown, suggestion.section, suggestion.title)
    if (markdown === draft.markdown) {
      setNotice('正文里没有找到这个小节标题，可能已经被改过')
      return
    }
    setDraft({ ...draft, markdown })
    setNoteSaved(false)
    setHeadings((current) => current.filter((item) => item !== suggestion))
    setAudit(null)
    setTransitions([])
    setNotice('已替换小标题')
  }

  async function rewriteSelected(mode: RewriteMode = 'rewrite') {
    if (!draft || selectedDraft.length < 12) return
    setRewritingSelection(true)
    setError('')
    setNotice('')
    try {
      const next = await window.kg.rewriteSection(
        sourceIds,
        { title: '选中段落', points: [] },
        selectedDraft,
        mode,
      )
      if (draftChanged(draft)) return
      const updated = replaceParagraphRange(draft.markdown, selectedDraft, next.markdown)
      if (!updated) {
        setError('没有定位到选中的段落，请选中完整的一段再试')
        return
      }
      const merged = new Map(draft.claims.map((claim) => [claim.claimId, claim]))
      for (const claim of next.claims) merged.set(claim.claimId, claim)
      setDraft({ markdown: updated, claims: [...merged.values()] })
      setNoteSaved(false)
      setAudit(null)
      setTransitions([])
      setHeadings([])
      setSelectedDraft('')
      window.getSelection()?.removeAllRanges()
      setNotice(REWRITE_LABELS[mode])
    } catch (err) {
      setError(readError(err))
    } finally {
      setRewritingSelection(false)
    }
  }

  async function rewriteOne(index: number) {
    if (!draft || !outline) return
    const parsed = parseDraft(draft.markdown)
    const target = parsed.sections[index]
    if (!target) return
    const outlineSection =
      outline.sections.find((section) => section.title === target.title) ??
      outline.sections[index] ?? { title: target.title, points: [] }

    setRewriting(index)
    setError('')
    setNotice('')
    try {
      const next = await window.kg.rewriteSection(sourceIds, outlineSection, target.body)
      if (draftChanged(draft, outline)) return
      const updated = {
        ...parsed,
        sections: parsed.sections.map((section, position) =>
          position === index ? { ...section, body: next.markdown } : section,
        ),
      }
      const merged = new Map(draft.claims.map((claim) => [claim.claimId, claim]))
      for (const claim of next.claims) merged.set(claim.claimId, claim)
      setDraft({ markdown: rebuildDraft(updated), claims: [...merged.values()] })
      setNoteSaved(false)
      setAudit(null)
      setTransitions([])
      setHeadings([])
      setNotice(`已重写「${target.title}」`)
    } catch (err) {
      setError(readError(err))
    } finally {
      setRewriting(null)
    }
  }

  async function saveAsNote() {
    if (!draft || !outline || noteBusy || noteSaved) return
    setNoteBusy(true)
    setError('')
    try {
      const id = await window.kg.saveNote({
        title: outline.title,
        body: withReferences(draft.markdown, draft.claims),
        sourceIds,
      })
      if (current.current.draft !== draft || current.current.outline !== outline) {
        setNotice('已把刚才的版本存为笔记。最新修改仍在草稿中。')
        return
      }
      setSavedNoteId(id)
      setNotice('')
      setNoteSaved(true)
    } catch (err) {
      setError(readError(err))
    } finally {
      setNoteBusy(false)
    }
  }

  const [exporting, setExporting] = useState(false)
  async function exportDocument(format: 'markdown' | 'docx' | 'pdf') {
    if (!draft || !outline || exporting || busy) return
    setExporting(true)
    setError('')
    setNotice('')
    try {
      const content = withReferences(draft.markdown, draft.claims)
      const result = await window.kg.exportDocument(format, outline.title, content)
      setNotice(result.ok ? `已导出到 ${result.path ?? '文件'}` : '已取消导出')
    } catch (err) {
      setError(readError(err))
    } finally {
      setExporting(false)
    }
  }

  async function copyMarkdown() {
    if (!draft) return
    try {
      await navigator.clipboard.writeText(withReferences(draft.markdown, draft.claims))
      setNotice('已复制 Markdown')
    } catch {
      setError('复制失败，请手动选择文本')
    }
  }

  async function discardDraft() {
    if (discarding || busy) return
    setDiscarding(true)
    const previous = pendingSave.current
    pendingSave.current = null
    try {
      await writes.current
      await window.kg.work('putDraft', { key: storageKey, value: null })
      localStorage.removeItem(storageKey)
    } catch (err) {
      if (previous) {
        pendingSave.current = previous
        dispatched.current = null
        persist(previous)
      }
      setError(readError(err))
      return
    } finally { setDiscarding(false) }
    setSaveError('')
    setSaveState('草稿自动保存')
    setFocused(false)
    setEditingDraft(false)
    setOutline(null)
    setDraft(null)
    setAudit(null)
    setTransitions([])
    setHeadings([])
    setNoteSaved(false)
    setConfirmDiscard(false)
    setNotice('已清空草稿，可以重新定主题')
  }

  function updateSection(index: number, patch: Partial<OutlineSection>) {
    setOutline((current) =>
      current
        ? {
            ...current,
            sections: current.sections.map((section, position) =>
              position === index ? { ...section, ...patch } : section,
            ),
          }
        : current,
    )
  }

  function updatePoint(sectionIndex: number, pointIndex: number, text: string) {
    setOutline((current) =>
      current
        ? {
            ...current,
            sections: current.sections.map((section, position) =>
              position === sectionIndex
                ? {
                    ...section,
                    points: section.points.map((point, pointPosition) =>
                      pointPosition === pointIndex ? { ...point, text } : point,
                    ),
                  }
                : section,
            ),
          }
        : current,
    )
  }

  function addPoint(sectionIndex: number) {
    setOutline((current) =>
      current
        ? {
            ...current,
            sections: current.sections.map((section, position) =>
              position === sectionIndex
                ? { ...section, points: [...section.points, { text: '', claimIds: [] }] }
                : section,
            ),
          }
        : current,
    )
  }

  function removePoint(sectionIndex: number, pointIndex: number) {
    setOutline((current) =>
      current
        ? {
            ...current,
            sections: current.sections.map((section, position) =>
              position === sectionIndex
                ? {
                    ...section,
                    points: section.points.filter((_, i) => i !== pointIndex),
                  }
                : section,
            ),
          }
        : current,
    )
  }

  function moveSection(index: number, delta: number) {
    setOutline((current) => {
      if (!current) return current
      const next = [...current.sections]
      const target = index + delta
      if (target < 0 || target >= next.length) return current
      const [section] = next.splice(index, 1)
      if (section) next.splice(target, 0, section)
      return { ...current, sections: next }
    })
  }

  const history = !busy && (
    <History
      kind="draft"
      target={storageKey}
      onUse={(raw) => {
        const v = readSavedDraft(storageKey, raw)
        if (v) {
          if (pendingSave.current) persist(pendingSave.current)
          checkpoint.current = true
          setTopic(v.topic)
          setTemplate(v.template)
          setDraft(v.draft)
          setOutline(v.outline)
          setAudit(null)
          setTransitions([])
          setHeadings([])
          setNoteSaved(false)
          setFocused(false)
          setEditingDraft(false)
          setNotice('已载入历史版本，替换前的内容仍可找回')
        }
      }}
    />
  )

  return (
    <div className="main-inner write-view" data-focused={focused && !!draft} inert={discarding} aria-busy={discarding}>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            {focused && draft ? outline?.title : brief ? '本周简报' : '写文章'}
          </h1>
          <div className="page-sub">
            基于{brief ? '最近 7 天的' : '选中的'} {sourceIds.length} 篇资料。
            {!focused && '可直接写正文，也可以先生成大纲。'}
          </div>
        </div>
        <div className="item-head-actions">
          {focused && history}
          {!busy &&
            (outline || draft) &&
            (confirmDiscard ? (
              <span className="inline-confirm">
                <span>清空这篇草稿和所有历史版本？</span>
                <button className="btn btn-small btn-danger" onClick={discardDraft}>
                  {discarding ? '清空中…' : '确认清空'}
                </button>
                <button className="btn btn-small" onClick={() => setConfirmDiscard(false)}>
                  取消
                </button>
              </span>
            ) : (
              <button className="btn btn-small btn-ghost" onClick={() => setConfirmDiscard(true)}>
                清空草稿
              </button>
            ))}
          <button className="btn btn-small btn-ghost" onClick={onBack}>
            返回
          </button>
        </div>
      </div>

      {!focused && !hasConnection && (
        <div className="panel today-model-banner">
          <span>可以离线写作。连接模型后可生成大纲、成文和改写。</span>
          {onOpenSettings && (
            <button className="btn btn-small btn-primary" onClick={onOpenSettings}>
              去连接模型
            </button>
          )}
        </div>
      )}
      <div className="write-stage">
        <div className="write-steps">
          <span className={!outline ? 'active' : 'done'}>1 定主题</span>
          <span className={outline && !draft ? 'active' : outline ? 'done' : ''}>2 改大纲</span>
          <span className={draft && !audit ? 'active' : draft ? 'done' : ''}>3 写正文</span>
          <span className={audit ? 'active' : ''}>4 审稿</span>
        </div>
        {!focused && history}
      </div>
      {!draft && <Feedback message={notice} />}
      {error && <div className="error" role="alert">{error}</div>}
      {saveError && <div className="error write-save-error" role="alert"><span>{saveError}</span>
        <button className="btn btn-small" onClick={() => {
          if (pendingSave.current) persist(pendingSave.current)
        }}>重试保存</button>
      </div>}

      <div className="panel write-topic">
        <label className="write-topic-label">
          想写什么
          <TextField
            value={topic}
            disabled={!!busy}
            onChange={setTopic}
            placeholder="留空则根据资料自动定角度，例如：AI 到底改变了开发者的什么"
          />
        </label>
        <div className="write-template">
          {TEMPLATES.map((item) => (
            <button
              key={item.value}
              disabled={!!busy}
              className={template === item.value ? 'active' : ''}
              onClick={() => setTemplate(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
        {!draft && (
          <button
            className={hasConnection ? 'btn' : 'btn btn-primary'}
            disabled={busy !== null}
            onClick={beginWriting}
          >
            直接写正文
          </button>
        )}
        <button
          className={hasConnection ? 'btn btn-primary' : 'btn'}
          disabled={busy !== null || !hasConnection}
          onClick={() => void generateOutline()}
        >
          {busy === 'outline' ? '生成中…' : outline ? '重新生成大纲' : '生成大纲'}
        </button>
      </div>

      {!outline && busy === 'outline' && (
        <div className="panel write-loading">正在读资料并规划大纲…</div>
      )}

      {outline && (
        <div className="write-layout">
          <div className="panel write-outline" inert={busy === 'draft'}>
            <div className="write-outline-head">
              <h2>大纲</h2>
              <span className="hint">{outline.fallback ? '按资料整理，可修改' : '可以直接改标题和要点'}</span>
            </div>

            <label className="write-field">
              标题
              <TextArea
                className="outline-article-title"
                value={outline.title}
                onChange={(value) =>
                  setOutline((current) => (current ? { ...current, title: value } : current))
                }
                minHeight={54}
              />
            </label>

            <label className="write-field">
              核心论点
              <TextArea
                value={outline.thesis}
                onChange={(value) =>
                  setOutline((current) => (current ? { ...current, thesis: value } : current))
                }
                minHeight={64}
              />
            </label>

            <div className="outline-sections">
              {outline.sections.map((section, sectionIndex) => (
                <div className="outline-section" key={sectionIndex}>
                  <div className="outline-section-head">
                    <span className="outline-index">{sectionIndex + 1}</span>
                    <TextField
                      className="outline-title-input"
                      value={section.title}
                      onChange={(value) => updateSection(sectionIndex, { title: value })}
                      placeholder="小节标题"
                    />
                    <button
                      className="btn btn-small btn-ghost"
                      onClick={() => moveSection(sectionIndex, -1)}
                      disabled={sectionIndex === 0}
                    >
                      ↑
                    </button>
                    <button
                      className="btn btn-small btn-ghost"
                      onClick={() => moveSection(sectionIndex, 1)}
                      disabled={sectionIndex === outline.sections.length - 1}
                    >
                      ↓
                    </button>
                    {confirmDeleteSection === sectionIndex ? (
                      <span className="inline-confirm">
                        <span>删除这一节？</span>
                        <button
                          className="btn btn-small btn-danger"
                          onClick={() => {
                            setOutline((current) =>
                              current
                                ? {
                                    ...current,
                                    sections: current.sections.filter((_, i) => i !== sectionIndex),
                                  }
                                : current,
                            )
                            setConfirmDeleteSection(null)
                          }}
                        >
                          确认删除
                        </button>
                        <button className="btn btn-small" onClick={() => setConfirmDeleteSection(null)}>
                          取消
                        </button>
                      </span>
                    ) : (
                      <button
                        className="btn btn-small btn-danger"
                        onClick={() => setConfirmDeleteSection(sectionIndex)}
                      >
                        删除
                      </button>
                    )}
                  </div>

                  {section.points.map((point: OutlinePoint, pointIndex) => (
                    <div className="outline-point" key={pointIndex}>
                      <TextArea
                        className="outline-point-input"
                        value={point.text}
                        onChange={(value) => updatePoint(sectionIndex, pointIndex, value)}
                        placeholder="这一节要讲什么"
                        minHeight={64}
                      />
                      <div className="outline-point-foot">
                        <span className="outline-claim-count">{point.claimIds.length} 条依据</span>
                        <button
                          className="btn btn-small btn-ghost"
                          onClick={() => removePoint(sectionIndex, pointIndex)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                  <button className="btn btn-small" onClick={() => addPoint(sectionIndex)}>
                    + 要点
                  </button>
                </div>
              ))}
            </div>

            <button
              className="btn btn-small"
              onClick={() =>
                setOutline((current) =>
                  current
                    ? {
                        ...current,
                        sections: [
                          ...current.sections,
                          { title: '新小节', points: [{ text: '', claimIds: [] }] },
                        ],
                      }
                    : current,
                )
              }
            >
              + 小节
            </button>

            <div className="write-outline-actions">
              <button
                className="btn btn-primary"
                disabled={!hasConnection || busy !== null || outline.sections.length === 0}
                onClick={() => void generateDraft()}
              >
                {busy === 'draft' ? '写正文中…' : '生成正文'}
              </button>
            </div>
          </div>

          <div className="panel write-draft">
            <div className="write-draft-head">
              <h2>正文</h2>
              {draft && (
                <span className="hint">
                  {draft.markdown.replace(/\s/g, '').length} 字 · {draft.claims.length} 条依据
                </span>
              )}
              {(outline || draft) && (
                <span className="hint write-autosave" role="status">
                  {busy === 'draft' ? '正在生成，保留原稿' : saveError ? '保存失败' : noteSaved ? '已保存为笔记' : saveState}
                </span>
              )}
              {draft && (
                <div className="write-primary-actions">
                  <button
                    className="btn btn-small"
                    aria-pressed={focused}
                    onClick={() => setFocused(!focused)}
                  >
                    {focused ? '显示大纲' : '专注写作'}
                  </button>
                  {noteSaved ? (
                    savedNoteId && onOpenNote && (
                      <button className="btn btn-small btn-ghost" onClick={() => onOpenNote(savedNoteId)}>
                        查看笔记 →
                      </button>
                    )
                  ) : (
                    <button
                      className={editingDraft ? 'btn btn-small btn-ghost' : 'btn btn-small btn-primary'}
                      disabled={noteBusy || !!busy || !draft.markdown.trim()}
                      onClick={() => void saveAsNote()}
                    >
                      {noteBusy ? '保存中…' : '保存为笔记'}
                    </button>
                  )}
                </div>
              )}
              {draft && (
                <div className="write-draft-actions">
                  <button
                    className={editingDraft ? 'btn btn-small btn-primary' : 'btn btn-small'}
                    disabled={busy !== null}
                    onClick={() => {
                      editingSession.current = false
                      setEditingDraft(!editingDraft)
                    }}
                  >
                    {editingDraft ? '完成编辑' : '编辑正文'}
                  </button>
                  <button
                    ref={materialTrigger}
                    aria-expanded={materialsOpen}
                    className="btn btn-small"
                    onClick={() => materialsOpen ? closeMaterials() : setMaterialsOpen(true)}
                  >
                    素材
                  </button>
                  <button className="btn btn-small" onClick={() => void copyMarkdown()}>
                    复制 Markdown
                  </button>
                  <span className="write-export-group">
                    <span className="write-tool-label">{exporting ? '导出中…' : '导出'}</span>
                    <button
                      className="btn btn-small btn-ghost"
                      disabled={exporting || !!busy || !draft.markdown.trim()}
                      onClick={() => void exportDocument('markdown')}
                    >
                      存为 .md
                    </button>
                    <button
                      className="btn btn-small btn-ghost"
                      disabled={exporting || !!busy || !draft.markdown.trim()}
                      onClick={() => void exportDocument('docx')}
                    >
                      Word
                    </button>
                    <button
                      className="btn btn-small btn-ghost"
                      disabled={exporting || !!busy || !draft.markdown.trim()}
                      onClick={() => void exportDocument('pdf')}
                    >
                      PDF
                    </button>
                  </span>
                  {hasConnection && !focused && (
                    <span className="write-ai-group">
                      <span className="write-tool-label">AI 辅助</span>
                      <button
                        className="btn btn-small btn-ghost"
                        disabled={suggestingHeadings || busy !== null || editingDraft}
                        onClick={() => void suggestHeadingsForDraft()}
                      >
                        {suggestingHeadings ? '生成中…' : '小标题'}
                      </button>
                      <button
                        className="btn btn-small btn-ghost"
                        disabled={suggesting || busy !== null || editingDraft}
                        onClick={() => void suggestTransitionsForDraft()}
                      >
                        {suggesting ? '生成中…' : '过渡句'}
                      </button>
                      <button
                        className="btn btn-small btn-ghost"
                        disabled={busy !== null || editingDraft}
                        onClick={() => void runAudit()}
                      >
                        {busy === 'audit' ? '审稿中…' : '审稿'}
                      </button>
                    </span>
                  )}
                </div>
              )}
            </div>

            {draft && <Feedback message={notice} />}
            {materialsOpen && draft && busy !== 'draft' && (
              <MaterialSearch value={materialQuery} onChange={setMaterialQuery} disabled={busy !== null}
                close={closeMaterials} insert={insertMaterial} />
            )}

            {hasConnection && selectedDraft && draft && !editingDraft && (
              <div className="write-selection-bar">
                <span className="hint">已选 {selectedDraft.length} 字</span>
                <span className="write-rewrite-actions">
                  {(
                    [
                      ['rewrite', '重写'],
                      ['expand', '扩写'],
                      ['condense', '精简'],
                      ['casual', '更口语'],
                      ['merge', '合并成一段'],
                    ] as Array<[RewriteMode, string]>
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      className={mode === 'rewrite' ? 'btn btn-small btn-primary' : 'btn btn-small'}
                      disabled={rewritingSelection}
                      onClick={() => void rewriteSelected(mode)}
                    >
                      {rewritingSelection ? '改写中…' : label}
                    </button>
                  ))}
                </span>
                <button
                  className="btn btn-small btn-ghost"
                  onClick={() => setSelectedDraft('')}
                  aria-label="取消选中"
                >
                  ×
                </button>
              </div>
            )}

            {!draft && busy !== 'draft' && (
              <div className="write-placeholder">先改好左边的大纲，然后点「生成正文」。</div>
            )}
            {busy === 'draft' && <div className="write-placeholder">正在按大纲写正文…</div>}
            {draft && (
              <>
                {editingDraft ? (
                  <div className="write-editor">
                    <TextArea
                      value={draft.markdown}
                      onChange={editDraftMarkdown}
                      minHeight={420}
                      className="write-editor-input"
                      placeholder="直接编辑 Markdown 正文…"
                    />
                    <div className="write-editor-hint">
                      {draft.claims.length ? '保留正文中的引用标记，导出时将自动编号并附上依据。' : '支持 Markdown，修改会自动保存。'}
                    </div>
                  </div>
                ) : (
                  <div
                    className="write-markdown"
                    onMouseUp={() => {
                      const text = window.getSelection()?.toString().trim() ?? ''
                      if (text.length >= 12) setSelectedDraft(text)
                    }}
                  >
                    <MarkdownAnswer text={draft.markdown} claims={draft.claims} onCite={setDrawer} />
                  </div>
                )}
                {hasConnection && !focused && (
                  <div
                    className={editingDraft ? 'write-sections write-sections-hidden' : 'write-sections'}
                  >
                    <div className="section-label">按小节重写</div>
                    {parseDraft(draft.markdown).sections.map((section, index) => (
                      <div className="write-section-row" key={`${section.title}-${index}`}>
                        <span className="write-section-title">{section.title}</span>
                        <span className="write-section-meta">{section.body.length} 字</span>
                        <button
                          className="btn btn-small"
                          disabled={rewriting !== null || busy !== null}
                          onClick={() => void rewriteOne(index)}
                        >
                          {rewriting === index ? '重写中…' : '重写这一节'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {headings.length > 0 && (
              <div className="write-transitions">
                <div className="section-label">小标题建议</div>
                {headings.map((suggestion) => (
                  <div
                    className="write-transition-row"
                    key={`${suggestion.section}-${suggestion.title}`}
                  >
                    <span className="write-transition-after">「{suggestion.section}」→</span>
                    <span className="write-transition-text">
                      {suggestion.title}
                      {suggestion.reason && (
                        <span className="write-heading-reason">{suggestion.reason}</span>
                      )}
                    </span>
                    <div className="write-transition-actions">
                      <button
                        className="btn btn-small"
                        onClick={() => void navigator.clipboard.writeText(suggestion.title).then(() => setNotice('已复制建议'), () => setError('无法写入剪贴板，请手动复制'))}
                      >
                        复制
                      </button>
                      <button
                        className="btn btn-small btn-primary"
                        onClick={() => applyHeading(suggestion)}
                      >
                        替换
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {transitions.length > 0 && (
              <div className="write-transitions">
                <div className="section-label">过渡句建议</div>
                {transitions.map((suggestion) => (
                  <div
                    className="write-transition-row"
                    key={`${suggestion.afterSection}-${suggestion.text}`}
                  >
                    <span className="write-transition-after">在「{suggestion.afterSection}」之后</span>
                    <span className="write-transition-text">{suggestion.text}</span>
                    <div className="write-transition-actions">
                      <button
                        className="btn btn-small"
                        onClick={() => void navigator.clipboard.writeText(suggestion.text).then(() => setNotice('已复制建议'), () => setError('无法写入剪贴板，请手动复制'))}
                      >
                        复制
                      </button>
                      <button
                        className="btn btn-small btn-primary"
                        onClick={() => applyTransition(suggestion)}
                      >
                        插入
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {audit && (
              <div className="write-audit">
                <div className="section-label">审稿结果</div>
                <p className="write-audit-summary">{audit.summary}</p>
                {audit.issues.length === 0 ? (
                  <p className="hint">没有发现明显问题。</p>
                ) : (
                  <ul className="write-audit-list">
                    {audit.issues.map((issue, index) => (
                      <li key={`${index}-${issue.kind}`}>
                        <span className={`audit-kind audit-${issue.kind}`}>
                          {AUDIT_LABELS[issue.kind]}
                        </span>
                        <span className="audit-text">{issue.text}</span>
                        <span className="audit-detail">{issue.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <EvidenceDrawer claim={drawer} onClose={() => setDrawer(null)} onOpenSource={onOpenSource} />
    </div>
  )
}

interface ParsedDraft {
  header: string
  sections: Array<{ title: string; body: string }>
}

function parseDraft(markdown: string): ParsedDraft {
  const lines = markdown.split('\n')
  const header: string[] = []
  const sections: Array<{ title: string; body: string[] }> = []
  let current: { title: string; body: string[] } | null = null

  for (const line of lines) {
    const match = /^##\s+(.+)$/.exec(line)
    if (match) {
      if (current) sections.push(current)
      current = { title: match[1]?.trim() ?? '', body: [] }
    } else if (current) {
      current.body.push(line)
    } else {
      header.push(line)
    }
  }
  if (current) sections.push(current)

  return {
    header: header.join('\n').trim(),
    sections: sections.map((section) => ({
      title: section.title,
      body: section.body.join('\n').trim(),
    })),
  }
}

function rebuildDraft(parsed: ParsedDraft): string {
  return [
    parsed.header,
    ...parsed.sections.map((section) => `## ${section.title}\n\n${section.body}`),
  ]
    .filter(Boolean)
    .join('\n\n')
}

function normalizeSelection(text: string): string {
  return text
    .replace(/\[claim:[^\]]+\]/g, '')
    .replace(/[#>*_`\-]/g, '')
    .replace(/\s+/g, '')
}

function replaceParagraphRange(
  markdown: string,
  selected: string,
  replacement: string,
): string | null {
  const target = normalizeSelection(selected)
  if (!target) return null
  const parts = markdown.split(/\n{2,}/)

  // 先找单段完全命中；再找一段连续段落，覆盖跨段选择。
  for (let index = 0; index < parts.length; index++) {
    const plain = normalizeSelection(parts[index] ?? '')
    if (!plain) continue
    if (plain.includes(target) || target.includes(plain)) {
      parts[index] = replacement.trim()
      return parts.join('\n\n')
    }
  }

  for (let start = 0; start < parts.length; start++) {
    let combined = ''
    for (let end = start; end < Math.min(parts.length, start + 8); end++) {
      combined += normalizeSelection(parts[end] ?? '')
      if (combined.includes(target) || target.includes(combined)) {
        parts.splice(start, end - start + 1, replacement.trim())
        return parts.join('\n\n')
      }
      if (combined.length > target.length + 120) break
    }
  }

  return null
}

function withReferences(markdown: string, claims: ClaimEvidence[]): string {
  const byId = new Map(claims.map((claim) => [claim.claimId, claim]))
  const order = new Map<string, number>()
  const body = markdown.replace(/\[claim:([A-Za-z0-9_-]+)\]/g, (_whole, id: string) => {
    if (!byId.has(id)) return ''
    if (!order.has(id)) order.set(id, order.size + 1)
    return `[${order.get(id)}]`
  })

  const references = [...order.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([id, number]) => {
      const claim = byId.get(id)
      if (!claim) return ''
      return `${number}. ${claim.quote} — ${claim.sourceTitle ?? claim.sourceUri}`
    })
    .filter(Boolean)

  return references.length > 0
    ? `${body.trim()}\n\n## 依据\n\n${references.join('\n')}\n`
    : body
}

const PREVIEW_OUTLINE: ArticleOutline = {
  title: '流程纪律与被保护的核心：两份资料共同指向「可复制的工具，不可复制的工程」',
  thesis: 'AI 工具越强，真正稀缺的越是流程、判断力和责任边界。',
  sections: [
    {
      title: '为什么现在需要流程纪律',
      points: [
        { text: 'AI 能写大部分代码，但不会自己发现没被提出的问题。', claimIds: ['c1'] },
        { text: 'Superpowers 把 brainstorming、TDD、评审固定成可重复的流程。', claimIds: ['c2'] },
      ],
    },
    {
      title: '护城河为什么不在客户端',
      points: [
        { text: '客户端里的密钥和核心逻辑终究会被逆向出来。', claimIds: ['c3'] },
        { text: '真正值钱的是后端、数据和持续运营。', claimIds: ['c4'] },
      ],
    },
    {
      title: '两条价值分层',
      points: [
        { text: '工具层可以被复制，工程层需要判断和责任。', claimIds: ['c5'] },
        { text: '面试和交付都在从「会不会写」转向「能不能判断」。', claimIds: ['c6'] },
      ],
    },
    {
      title: '这对个人意味着什么',
      points: [
        { text: '把时间从重复实现转向问题定义、验证和边界判断。', claimIds: ['c5'] },
      ],
    },
  ],
}

const PREVIEW_DRAFT: Draft = {
  markdown: `# 流程纪律与被保护的核心

这两份资料看起来在讲两件事：一份讲 AI 编程工具的工作流，一份讲一次客户端逆向。但放在一起看，它们指向同一个判断：**工具越来越容易被复制，真正难以复制的是工程判断和责任边界。**

## 为什么现在需要流程纪律

AI 已经能写大部分代码，但它不会自己发现那些没有被提出的问题。资料里提到，AI 能解决开发者明确提出的问题，却不一定能发现开发者没想到的问题 [1]。这正是流程存在的意义：把需求澄清、测试、评审这些环节固定下来，让工具的输出进入一个可检查的轨道，而不是一次性的灵感。

Superpowers 这类框架做的事，就是把 brainstorming、TDD、代码评审变成可重复的流程 [2]。它不保证 AI 每次都写对，但保证每次都有机会被发现。

## 护城河为什么不在客户端

另一份资料给出的是反向证据。客户端里的密钥和核心逻辑，只要用户能拿到程序，就终究可能被拆开看 [3]。把真正需要保护的东西全部放在客户端，本质上是在假设用户不会动手。

更值钱的部分在后端、数据和持续运营 [4]。这不是一句“上云就安全”的空话，而是说：能被复制的部分越少，业务才越稳。

## 两条价值分层

把两份资料叠在一起，会看到一条清楚的分层：工具层可以被复制，工程层需要判断和责任 [5]。会用某个 AI 工具，和能把一个系统交付好，中间差的不是提示词，而是对边界的判断。

面试的变化也是同一个方向：从“会不会写”转向“能不能判断 AI 写得对不对” [6]。

## 这对个人意味着什么

如果工具层持续贬值，个人最值得投入的就不是记住更多命令，而是问题定义、验证和边界判断 [5]。这也是这两份资料共同留下的结论：可复制的交给工具，不可复制的留给自己。
`,
  claims: [
    previewClaim('c1', 'AI 能解决开发者明确提出的问题，但不会发现开发者没想到的问题。', 'AI 能解决开发者明确提出的问题，但不会发现开发者没想到的问题。', 'AI 与开发者'),
    previewClaim('c2', 'Superpowers 把 brainstorming、TDD 和代码评审固定成流程。', 'Superpowers 把 brainstorming、TDD 和代码评审固定成流程。', 'Skills 热榜'),
    previewClaim('c3', '客户端里的密钥和核心逻辑最终可能被逆向出来。', '客户端里的密钥和核心逻辑最终可能被逆向出来。', 'REA 逆向案例'),
    previewClaim('c4', '真正值钱的是后端、数据和持续运营。', '真正值钱的是后端、数据和持续运营。', 'REA 逆向案例'),
    previewClaim('c5', '工具层可以被复制，工程层需要判断和责任。', '工具层可以被复制，工程层需要判断和责任。', 'AI 与开发者'),
    previewClaim('c6', '面试从会不会写转向能不能判断 AI 写得对不对。', '面试从会不会写转向能不能判断 AI 写得对不对。', 'Skills 热榜'),
  ],
}

function previewClaim(
  claimId: string,
  text: string,
  quote: string,
  sourceTitle: string,
): ClaimEvidence {
  return {
    claimId,
    text,
    quote,
    kind: 'fact',
    confidence: 0.9,
    sourceId: 'preview',
    sourceTitle,
    sourceUri: 'preview://source',
    passageId: 'preview-passage',
    passageText: quote,
    evidence: [{ quote, quoteStart: 0, passageId: 'preview-passage' }],
    quoteStart: 0,
    quoteEnd: quote.length,
    page: null,
    startMs: null,
    endMs: null,
    corroborationCount: 0,
  }
}

const REWRITE_LABELS: Record<RewriteMode, string> = {
  rewrite: '已重写选中段落',
  expand: '已扩写选中段落',
  condense: '已精简选中段落',
  casual: '已改成更口语的版本',
  merge: '已合并成一段',
}

const TEMPLATES: Array<{ value: ArticleTemplate; label: string }> = [
  { value: 'free', label: '自由' },
  { value: 'opinion', label: '观点文' },
  { value: 'tutorial', label: '教程' },
  { value: 'comparison', label: '对比评测' },
  { value: 'research', label: '研究报告' },
  { value: 'brief', label: '简报' },
]

const AUDIT_LABELS: Record<string, string> = {
  unsupported: '无依据',
  conflict: '冲突',
  missing: '缺资料',
  repetition: '重复',
}


function MaterialSearch({ value, onChange, disabled, close, insert }: {
  value: string
  onChange: (value: string) => void
  disabled: boolean
  close: () => void
  insert: (claim: ClaimEvidence) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const query = value.trim()
  useEffect(() => { input.current?.focus() }, [])
  return (
    <div className="write-materials" role="search" aria-label="写作素材" onKeyDown={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }}>
      <div className="write-materials-head">
        <span className="section-label" style={{ margin: 0 }}>素材搜索</span>
        <button className="btn btn-small btn-ghost" onClick={close}>收起</button>
      </div>
      <TextField value={value} onChange={onChange} inputRef={input}
        placeholder="搜原文里的关键词，找到后插入正文…" />
      {query.length < 2 ? <div className="hint">输入至少两个字，查找原文片段。</div> :
        <MaterialResults key={query} query={query} disabled={disabled} insert={insert} />}
    </div>
  )
}

// 更换词、关闭搜索时同步卸掉旧结果及其插入操作。不能用返回先后顺序判断当前关键词。
function MaterialResults({ query, disabled, insert }: {
  query: string
  disabled: boolean
  insert: (claim: ClaimEvidence) => void
}) {
  const [items, setItems] = useState<ClaimEvidence[] | null>(null)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState('')
  const [retry, setRetry] = useState(0)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    const timer = window.setTimeout(() => {
      void window.kg.searchMaterials(query).then(results => {
        if (active.current) setItems(results)
      }).catch(err => { if (active.current) setError(readError(err)) })
    }, 250)
    return () => { active.current = false; window.clearTimeout(timer) }
  }, [query, retry])

  async function verify(snapshot: ClaimEvidence) {
    if (checking || disabled) return
    setChecking(snapshot.claimId)
    try {
      const claim = await window.kg.claim(snapshot.claimId)
      if (!active.current) return
      if (!claim || claim.quote !== snapshot.quote || claim.sourceId !== snapshot.sourceId) {
        setError('原文已变化或移走，未插入引用。')
        return
      }
      insert(claim)
    } catch (err) {
      if (active.current) setError(readError(err))
    } finally {
      if (active.current) setChecking('')
    }
  }

  if (error) return <div role="alert" className="error">{error}
    <button className="btn btn-small" onClick={() => {
      setError('')
      setItems(null)
      setRetry(n => n + 1)
    }}>重新搜索</button>
  </div>
  return <>
    <div role="status" className="hint">
      {!items ? '正在搜索…' : !items.length ? '没有找到匹配的原文片段。' : `找到 ${items.length} 条原文片段`}
    </div>
    {!!items?.length && <div className="write-material-list">
      {items.map(claim => (
        <div className="write-material" key={claim.claimId}>
          <span className="write-material-quote"><InlineText text={claim.quote} /></span>
          <div className="write-material-actions">
            <span className="write-material-source">{claim.sourceTitle ?? claim.sourceUri}</span>
            <button className="btn btn-small" disabled={!!checking || disabled}
              onClick={() => void verify(claim)}>{checking === claim.claimId ? '核对中…' : '插入'}</button>
          </div>
        </div>
      ))}
    </div>}
  </>
}
