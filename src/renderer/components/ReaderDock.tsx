import { useEffect, useRef, useState } from 'react'
import type { ItemDetail, NoteSummary } from '../../shared/models.js'
import { Select } from './controls.js'
import { Icon } from './Icon.js'

const choices = {
  font: ['无衬线', '宋体', '系统'],
  size: ['15', '17', '19', '21', '23'],
  spacing: ['1.6', '1.8', '1.95', '2.2'],
  measure: ['600', '700', '760', '880'],
}
const labels = { font: '字体', size: '字号', spacing: '行距', measure: '版心' }
type Setting = keyof typeof choices
const defaults = { font: '无衬线', size: '17', spacing: '1.95', measure: '760' }

function readSettings() {
  const prefs = { ...defaults }
  for (const k of Object.keys(choices) as Setting[]) {
    const v = localStorage.getItem('kg.reader.' + k)
    if (v && choices[k].includes(v)) prefs[k] = v
  }
  return prefs
}

export function ReaderDock({ detail, excerpts, onNote, current, report, clean, onRelated, onJump, onBack, onReflect }: {
  detail: ItemDetail
  excerpts: NoteSummary[]
  onNote?: (id: string) => void
  current: string | null
  report: boolean
  clean: boolean
  onRelated: (id: string) => void
  onJump: (id: string) => void
  onBack: () => void
  onReflect: () => void
}) {
  const [prefs, setPrefs] = useState(readSettings)
  const [outline, setOutline] = useState(false)
  const [inspector, setInspector] = useState(false)
  const [styleOpen, setStyleOpen] = useState(false)
  const [focus, setFocus] = useState(false)
  const [percent, setPercent] = useState(0)
  const [quiet, setQuiet] = useState(false)
  const dock = useRef<HTMLDivElement>(null)
  const id = detail.item!.id
  const digest = detail.item?.digest
  const passages = detail.passages
  const selector = report ? '.report-section' : clean ? '.transcript-clean-para' : '[data-passage-id]'
  const toc = report ? detail.report!.sections.map(s => s.title)
    : clean ? (detail.bodyOverride || detail.transcriptClean || '').split(/\n{2,}/).map(s => s.slice(0, 32))
    : passages.map(p => p.sectionPath.join(' · ') || p.text.slice(0, 32))
  useEffect(() => {
    const root = dock.current!.closest<HTMLElement>('.item-view')!
    root.style.setProperty('--reading-font', prefs.font === '宋体' ? 'var(--font-serif)' : prefs.font === '系统' ? 'system-ui' : 'var(--font-sans)')
    root.style.setProperty('--reading-size', prefs.size + 'px')
    root.style.setProperty('--reading-spacing', prefs.spacing)
    root.style.setProperty('--reading-width', prefs.measure + 'px')
    for (const key of Object.keys(prefs) as Setting[]) localStorage.setItem('kg.reader.' + key, prefs[key])
    return () => {
      for (const key of ['font', 'size', 'spacing', 'width']) root.style.removeProperty('--reading-' + key)
    }
  }, [prefs])
  useEffect(() => {
    const main = dock.current!.closest<HTMLElement>('.main')!
    const body = main.querySelector<HTMLElement>(report ? '.report-doc' : '.item-reader-section')
    if (!body) return
    let prev = main.scrollTop
    let frame = 0
    let progress = 0
    const update = () => {
      frame = 0
      const rect = body.getBoundingClientRect()
      const current = main.scrollTop
      if (Math.abs(current - prev) > 3) setQuiet(current > prev && current > 200)
      prev = current
      const line = main.getBoundingClientRect().top + main.clientHeight / 2
      const atEnd = current + main.clientHeight >= main.scrollHeight - 1
      progress = atEnd ? 100 : Math.round(Math.min(1, Math.max(0, (line - rect.top) / Math.max(1, rect.height))) * 100)
      setPercent(progress)
    }
    const request = () => { if (!frame) frame = requestAnimationFrame(update) }
    const observer = new ResizeObserver(request)
    observer.observe(body)
    observer.observe(main)
    main.addEventListener('scroll', request)
    const save = () => {
      if (!report && progress > 0) localStorage.setItem('kg.progress.' + id, String(progress))
    }
    window.addEventListener('pagehide', save)
    return () => {
      save()
      cancelAnimationFrame(frame)
      observer.disconnect()
      main.removeEventListener('scroll', request)
      window.removeEventListener('pagehide', save)
    }
  }, [id, report, clean, detail])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || document.querySelector('[role=dialog]')) return
      if (e.key === 'Escape') {
        if (styleOpen) setStyleOpen(false)
        else if (inspector || outline) { setInspector(false); setOutline(false) }
        else setFocus(false)
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFocus(v => !v)
      }
    }
    const dismiss = (e: MouseEvent) => { if (!dock.current?.contains(e.target as Node)) setStyleOpen(false) }
    window.addEventListener('keydown', key)
    document.addEventListener('mousedown', dismiss)
    return () => { window.removeEventListener('keydown', key); document.removeEventListener('mousedown', dismiss) }
  }, [styleOpen, inspector, outline])
  function jump(index: number) {
    if (narrow()) setOutline(false)
    const passage = passages[index]
    if (!report && !clean && passage) onJump(passage.id)
    else dock.current?.closest('.item-view')?.querySelectorAll(selector)[index]?.scrollIntoView({block:'center'})
  }
  const evidence = detail.claims.filter(c => c.passageId === current)
  function narrow() { return window.innerWidth < 1400 }
  return <div ref={dock} className="reader-dock" data-focus={focus}
    data-quiet={quiet && !styleOpen && !outline && !inspector}
    data-left={outline} data-right={inspector}>
    <div className="reader-tools">
      <button className="btn btn-small btn-ghost" onClick={onBack}>返回</button>
      <button className="btn btn-small" aria-expanded={outline} onClick={() => {
        if (narrow()) setInspector(false)
        setOutline(!outline); setStyleOpen(false)
      }}><Icon name="read"/>目录</button>
      <span className="reading-gauge" role="progressbar" aria-label="阅读位置" aria-valuenow={percent}>
        <i style={{width:percent+'%'}}/>
      </span>
      <span className="hint tabular">{percent}%</span>
      <button className="btn btn-small" aria-expanded={styleOpen} onClick={() => setStyleOpen(!styleOpen)}>排版</button>
      <button className="btn btn-small" aria-expanded={inspector} onClick={() => {
        if (narrow()) setOutline(false)
        setInspector(!inspector); setStyleOpen(false)
      }}>导读与关联</button>
      <button className="btn btn-small" aria-pressed={focus} onClick={() => {
        setFocus(!focus); setInspector(false); setOutline(false); setStyleOpen(false)
      }}>{focus ? '退出沉浸' : '沉浸'}</button>
    </div>
    {styleOpen && <section className="reading-format panel">
      {(Object.keys(choices) as Setting[]).map(k =>
        <div key={k}><span>{labels[k]}</span>
          <Select placeholder={labels[k]} value={prefs[k]} options={choices[k].map(value => ({value,label:value}))}
            onChange={v => setPrefs({...prefs,[k]:v})}/>
        </div>)}
      <button className="btn btn-small btn-ghost" onClick={() => setPrefs(defaults)}>恢复默认</button>
    </section>}
    {outline && <aside className="chapter-panel panel">
      <strong>{report ? '报告目录' : '阅读目录'}</strong>
      {toc.map((name, i) => <button key={i} className="peek-text"
        aria-current={!report && !clean && current === passages[i]?.id ? 'location' : undefined}
        onClick={() => jump(i)}>{i + 1}　{name}</button>)}
      {!toc.length && <p className="hint">暂无章节</p>}
    </aside>}
    {inspector && <aside className="reading-aside panel">
      <strong>全文导读</strong>
      <p>{digest?.tldr || detail.item?.summaryZh || detail.item?.summary || '暂无导读'}</p>
      {!report && !clean && evidence.length > 0 && <>
        <strong>本段依据</strong>
        {evidence.slice(0,4).map(c => <p key={c.claimId}>{c.text}</p>)}
      </>}
      {!!excerpts.length && onNote && <>
        <strong>我的笔记</strong>
        {excerpts.map(note => <button className="peek-text" key={note.id} onClick={() => onNote(note.id)}>
          {note.title}</button>)}
      </>}
      <strong>相关资料</strong>
      {!detail.related.length && <p className="hint">未找到关联</p>}
      {detail.related.map(r => <button className="peek-text" key={r.id} onClick={() => onRelated(r.id)}>
        {r.title}<div className="hint">{r.reason}</div>
      </button>)}
      <button className="btn btn-small btn-primary" onClick={() => { setInspector(false); setFocus(false); onReflect() }}>写下我的判断</button>
    </aside>}
  </div>
}
