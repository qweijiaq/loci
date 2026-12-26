import { useCallback, useEffect, useState } from 'react'
import type { Desk, Dossier, Reflection, Work, Usage, Budget, RepairReport } from '../../shared/desk.js'
import { readError, relativeTime } from '../lib.js'
import { TextArea, TextField, Select } from './controls.js'
import { History } from './History.js'

const modes = ['专题', '复习', '草稿'] as const
export type DeskMode = (typeof modes)[number]
type Events = {
  onItem: (id: string) => void
  onWrite: (ids: string[], topic?: string, brief?: boolean) => void
  onNote: (id: string) => void
  onAsk: (q: string, ids: string[]) => void
}
function useDesk() {
  const [data, set] = useState<Desk>()
  const [error, fail] = useState('')
  const reload = useCallback(async () => {
    try {
      set(await window.kg.work('desk', null))
      fail('')
    } catch (e) {
      fail(readError(e))
    }
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])
  return { data, reload, error }
}
type Panel = Events & { data: Desk; reload: () => Promise<void> }
function useLinks(ids: string[]) {
  const [links, setLinks] = useState<Work['links'][1]>({ sources: [], notes: [] })
  const [error, fail] = useState('')
  const serialized = JSON.stringify(ids)
  useEffect(() => {
    let live = true
    void window.kg
      .work('links', JSON.parse(serialized))
      .then((rows) => {
        if (live) {
          setLinks(rows)
          fail('')
        }
      })
      .catch((e) => {
        if (live) fail(readError(e))
      })
    return () => {
      live = false
    }
  }, [serialized])
  return { ...links, error }
}

// Keep edits when opening a source and returning to the same window.
function useEdits<T>(key: string, base: T) {
  const [record, setRecord] = useState<T>(
    () => {
      try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? base }
      catch { return base }
    },
  )
  const [message, tell] = useState(() => (sessionStorage.getItem(key) ? '有未保存的修改' : ''))
  function change(value: Partial<T>) {
    const next = { ...record, ...value }
    setRecord(next)
    tell('有未保存的修改')
    try { sessionStorage.setItem(key, JSON.stringify(next)) }
    catch { tell('无法暂存修改，请先保存再离开') }
  }
  function saved() {
    sessionStorage.removeItem(key)
    tell('已保存')
  }
  return { record, change, saved, message, tell }
}

function ProjectEditor({
  base,
  afterSave,
  onNote,
  onItem,
  onAsk,
  onWrite,
}: { base: Dossier; afterSave: (row: Dossier) => void } & Events) {
  const { record: p, change, saved, message, tell } = useEdits('kg.edit.project.' + base.id, base)
  const [query, search] = useState('')
  const [options, suggest] = useState<Work['suggest'][1]>([])
  const [busy, setBusy] = useState(false)
  const { sources, notes, error } = useLinks(p.ids)
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      void window.kg
        .work('suggest', query.trim() || p.title.trim())
        .then((items) => {
          if (live) suggest(items)
        })
        .catch((e) => {
          if (live) tell(readError(e))
        })
    }, 220)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [p.title, query, tell])
  async function save(archived = p.archived) {
    setBusy(true)
    try {
      const id = await window.kg.work('dossier', { ...p, archived })
      saved()
      afterSave({ ...p, id, archived })
    } catch (e) {
      tell(readError(e))
    } finally {
      setBusy(false)
    }
  }
  const eligible = options.filter((r) => !p.ids.includes(r.id)).slice(0, query ? 10 : 3)
  const ids = sources.map((s) => s.id)
  return (
    <section className="desk-editor" aria-busy={busy} inert={busy}>
      <div className="desk-row">
        <h2>{base.id ? '编辑专题' : '新建专题'}</h2>
        <span role="status" className="hint">{message}</span>
        <button
          className="btn btn-primary"
          disabled={busy || !p.title.trim()}
          onClick={() => void save()}
        >
          保存专题
        </button>
      </div>
      <TextField value={p.title} onChange={(title) => change({ title })} placeholder="专题名称" />
      <TextArea
        value={p.goal}
        onChange={(goal) => change({ goal })}
        minHeight={70}
        placeholder="想弄清什么问题？"
      />
      <h3>
        专题资料 <small>{ids.length}</small>
      </h3>
      {error && <div role="alert">{error}</div>}
      {sources.map((r) => (
        <div className="desk-row" key={r.id}>
          <button className="desk-link" onClick={() => onItem(r.id)}>
            {r.title}
          </button>
          <button
            className="today-link"
            onClick={() => change({ ids: p.ids.filter((id) => id !== r.id) })}
          >
            移出
          </button>
        </div>
      ))}
      <TextField value={query} onChange={search} placeholder="从资料库搜索并添加" />
      <small>{query ? '搜索结果' : p.title.trim() ? '根据专题名称推荐' : '最近收藏'}</small>
      {eligible.map((s) => (
        <div className="desk-row" key={s.id}>
          <button className="desk-link" onClick={() => onItem(s.id)}>
            {s.title}
          </button>
          <button className="btn btn-small" onClick={() => change({ ids: [...p.ids, s.id] })}>
            加入
          </button>
        </div>
      ))}
      {!eligible.length && <div className="hint">没有更多匹配，换个关键词试试。</div>}
      <div className="desk-flex">
        <button
          className="btn"
          disabled={!ids.length || !p.title.trim()}
          onClick={() => onAsk(p.goal.trim() || p.title, ids)}
        >
          基于这些资料提问
        </button>
        <button
          className="btn"
          disabled={!ids.length || !p.title.trim()}
          onClick={() => onWrite(ids, p.title)}
        >
          开始写作
        </button>
      </div>
      <h3>阶段小结</h3>
      <label>
        <small>目前的结论</small>{' '}
        <TextArea
          minHeight={88}
          value={p.conclusion}
          placeholder="目前的结论"
          onChange={(conclusion) => change({ conclusion })}
        />
      </label>
      <label>
        <small>分歧</small>{' '}
        <TextArea
          minHeight={64}
          value={p.disputes}
          placeholder="资料之间有什么分歧？"
          onChange={(disputes) => change({ disputes })}
        />
      </label>
      <label>
        <small>待查证</small>{' '}
        <TextArea
          minHeight={64}
          value={p.questions}
          placeholder="下一步想查证的问题"
          onChange={(questions) => change({ questions })}
        />
      </label>
      {notes.length > 0 && (
        <>
          <h3>关联笔记</h3>
          {notes.map((n) => (
            <button className="desk-link" key={n.id} onClick={() => onNote(n.id)}>
              {n.title}
            </button>
          ))}
        </>
      )}
      <div className="desk-flex">
        <button className="btn" disabled={busy || !p.title.trim()} onClick={() => void save()}>
          保存进展
        </button>
        {!!base.id && (
          <button className="today-link" disabled={busy} onClick={() => void save(p.archived ? 0 : 1)}>
            {p.archived ? '重新开启' : '归档专题'}
          </button>
        )}
      </div>
      <History kind="project" target={base.id} onUse={(raw) => change(JSON.parse(raw))} />
    </section>
  )
}
const empty: Dossier = {
  id: '',
  title: '',
  goal: '',
  conclusion: '',
  disputes: '',
  questions: '',
  updated: 0,
  archived: 0,
  ids: [],
}
function Projects(props: Panel) {
  const { data, reload } = props
  const [arch, setArch] = useState(0)
  const [id, pick] = useState<string | null>(() => sessionStorage.getItem('kg.project'))
  const rows = data.dossiers.filter((d) => d.archived === arch)
  const selected = id === '' ? empty : (rows.find((d) => d.id === id) ?? rows[0] ?? empty)
  function choose(id: string) {
    pick(id)
    sessionStorage.setItem('kg.project', id)
  }
  return (
    <div className="desk-split">
      <aside className="desk-index">
        <div className="desk-flex">
          <button
            className="btn"
            onClick={() => {
              setArch(0)
              choose('')
            }}
          >
            新建专题
          </button>
          <button
            className="today-link"
            onClick={() => {
              setArch(1 - arch)
              pick(null)
            }}
          >
            {arch ? '进行中' : '已归档'}
          </button>
        </div>
        {!rows.length && (
          <p className="hint">
            {arch ? '没有归档的专题' : '围绕一个问题收集资料，记录分歧和每次得出的结论。'}
          </p>
        )}
        {rows.map((d) => (
          <button
            className="desk-entry"
            key={d.id}
            aria-pressed={selected.id === d.id}
            onClick={() => choose(d.id)}
          >
            {d.title}
            <small>
              {d.ids.length} 篇资料　{relativeTime(d.updated)}
            </small>
          </button>
        ))}
      </aside>
      {(!arch || selected.id) && (
        <ProjectEditor
          key={selected.id}
          {...props}
          base={selected}
          afterSave={async (row) => {
            await reload()
            setArch(row.archived)
            choose(row.id)
          }}
        />
      )}
    </div>
  )
}

function ReflectionEditor({
  base,
  onItem,
  after,
}: {
  base: Reflection
  onItem: Events['onItem']
  after: (advance: boolean) => Promise<void>
}) {
  const { record: r, change, saved, message, tell } = useEdits('kg.edit.review.' + base.sourceId, base)
  const [busy, setBusy] = useState(false)
  const [related, setRelated] = useState<string[]>([])
  useEffect(() => {
    let live = true
    void window.kg
      .itemDetail(base.sourceId, true)
      .then((v) => {
        if (live) setRelated(v.related.map((i) => i.id))
      })
      .catch((e) => {
        if (live) tell(readError(e))
      })
    return () => {
      live = false
    }
  }, [base.sourceId, tell])
  const [query, search] = useState('')
  const [options, suggest] = useState<string[]>([])
  useEffect(() => {
    if (!query.trim()) {
      suggest([])
      return
    }
    let live = true
    const timer = setTimeout(() => {
      void window.kg
        .work('suggest', query.trim())
        .then((items) => {
          if (live) suggest(items.map((s) => s.id))
        })
        .catch((e) => {
          if (live) tell(readError(e))
        })
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, tell])
  const { sources, error } = useLinks(
    [...new Set([...Object.keys(r.links ?? {}), ...(query.trim() ? options : related)])].filter(
      (id) => id !== base.sourceId,
    ),
  )
  function link(id: string, role: 'support' | 'opposition') {
    const links = { ...r.links }
    if (links[id] === role) delete links[id]
    else links[id] = role
    change({ links })
  }
  async function submit(action: Work['review'][0]['action']) {
    setBusy(true)
    try {
      await window.kg.work('review', { row: r, action })
      saved()
      await after(action !== 'save')
    } catch (e) {
      tell(readError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="desk-editor" aria-busy={busy} inert={busy}>
      <div className="desk-row">
        <h2>{r.title}</h2>
        <button className="btn" onClick={() => onItem(r.sourceId)}>
          查看原文
        </button>
      </div>
      <small>
        {base.reviewed ? '上次复习 ' + relativeTime(base.reviewed) : '第一次复习'}　{dueLabel(base)}
      </small>
      <TextArea
        minHeight={116}
        value={r.text}
        placeholder="合上原文，你现在怎么看？"
        onChange={(text) => change({ text })}
      />
      <div className="desk-flex">
        <span>把握程度</span>
        {['待验证', '有依据', '较确定'].map((label, i) => (
          <button
            className="desk-choice"
            key={label}
            aria-pressed={r.confidence === i + 1}
            onClick={() => change({ confidence: i + 1 })}
          >
            {label}
          </button>
        ))}
      </div>
      <label>
        <small>支持依据</small>{' '}
        <TextArea
          minHeight={76}
          value={r.support}
          placeholder="支持这个判断的证据"
          onChange={(support) => change({ support })}
        />
      </label>
      <label>
        <small>反例与不同意见</small>{' '}
        <TextArea
          minHeight={76}
          value={r.opposition}
          placeholder="反例或不同意见"
          onChange={(opposition) => change({ opposition })}
        />
      </label>
      <div className="desk-flex">
        <button
          className="btn btn-primary"
          disabled={busy || !r.text.trim()}
          onClick={() => void submit('remember')}
        >
          记得 · {[3, 7, 14, 30, 60, 60][base.level]} 天后
        </button>
        <button className="btn" disabled={busy} onClick={() => void submit('again')}>
          再学一次
        </button>
        <button className="btn" disabled={busy} onClick={() => void submit('later')}>
          明天再看
        </button>
        <button className="today-link" disabled={busy} onClick={() => void submit('save')}>
          仅保存
        </button>
        {base.due !== Number.MAX_SAFE_INTEGER && (
          <button className="today-link" disabled={busy} onClick={() => void submit('archive')}>
            暂停复习
          </button>
        )}
      </div>
      {message && (
        <div role="status" className="hint">
          {message}
        </div>
      )}
      <History
        kind="review"
        target={r.sourceId}
        onUse={(raw) => {
          const { text, support, opposition, confidence, links = {} } = JSON.parse(raw)
          change({ text, support, opposition, confidence, links })
        }}
      />
      {error && <div role="alert">{error}</div>}
      <h3>核对证据</h3>
      <TextField value={query} onChange={search} placeholder="从资料库找支持或反对的依据" />
      {!sources.length && <small>{query ? '没有匹配资料' : '已有的关联资料会出现在这里。'}</small>}
      {sources.map((s) => (
        <div key={s.id} className="desk-row">
          <button className="desk-link" onClick={() => onItem(s.id)}>
            {s.title}
          </button>
          {!!base.written && s.stamp > base.written && <small>判断后新增</small>}
          <button
            className="desk-choice"
            aria-pressed={r.links?.[s.id] === 'support'}
            onClick={() => link(s.id, 'support')}
          >
            支持
          </button>
          <button
            className="desk-choice"
            aria-pressed={r.links?.[s.id] === 'opposition'}
            onClick={() => link(s.id, 'opposition')}
          >
            反例
          </button>
        </div>
      ))}
    </section>
  )
}
function dueLabel(r: Reflection) {
  if (r.due === Number.MAX_SAFE_INTEGER) return '已暂停'
  return r.due <= Date.now()
    ? '待复习'
    : new Date(r.due).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }) + '复习'
}
function Reviews({ data, reload, onItem }: Panel) {
  const [id, choose] = useState<string | null>(() => sessionStorage.getItem('kg.review'))
  const [scope, setScope] = useState(() => sessionStorage.getItem('kg.reviewScope') || '今日复习')
  const [q, search] = useState('')
  const [limit, more] = useState(50)
  const due = data.reviews.filter((r) => r.due <= Date.now())
  const today = new Date().setHours(0, 0, 0, 0)
  const remaining = Math.max(0, 3 - data.reviews.filter((r) => r.reviewed >= today).length)
  const rows = (scope === '今日复习' ? due.slice(0, remaining) : data.reviews).filter((r) =>
    [r.title, r.text, r.support, r.opposition].join(' ').toLowerCase().includes(q.toLowerCase()),
  )
  const selected = rows.find((r) => r.sourceId === id) ?? rows[0]
  return (
    <div className="desk-split">
      <aside className="desk-index">
        <Select
          value={scope}
          options={['今日复习', '全部观点'].map((value) => ({ value, label: value }))}
          onChange={(s) => {
            setScope(s)
            sessionStorage.setItem('kg.reviewScope', s)
            search('')
          }}
        />
        {scope === '全部观点' && <TextField value={q} onChange={search} placeholder="搜索观点与证据" />}
        {rows.slice(0, limit).map((r) => (
          <button
            key={r.sourceId}
            className="desk-entry"
            aria-pressed={r === selected}
            onClick={() => {
              choose(r.sourceId)
              sessionStorage.setItem('kg.review', r.sourceId)
            }}
          >
            {r.title}
            <small>{dueLabel(r)}</small>
          </button>
        ))}
        {rows.length > limit && (
          <button className="today-link" onClick={() => more(limit + 50)}>
            显示更多
          </button>
        )}
      </aside>
      {selected ? (
        <ReflectionEditor
          key={selected.sourceId}
          base={selected}
          onItem={onItem}
          after={async (advance) => {
            if (advance) {
              choose(null)
              sessionStorage.removeItem('kg.review')
            }
            await reload()
          }}
        />
      ) : (
        <div>
          <h2>{q ? '没有匹配的观点' : remaining ? '今天没有待复习的资料' : '今天的复习已完成'}</h2>
          <p className="hint">在阅读页写下判断，或点「加入复习」，就能在这里回顾。</p>
        </div>
      )}
    </div>
  )
}
export function DeskView(props: Events & { mode: DeskMode; onMode: (mode: DeskMode) => void }) {
  const { data, reload, error } = useDesk()
  return (
    <div className="main-inner desk">
      <div className="page-head">
        <div>
          <h1 className="page-title">专题与复习</h1>
          <div className="page-sub">
            {props.mode === '专题'
              ? '把散落的资料放回同一个问题里。'
              : props.mode === '复习'
                ? '重读自己的判断，看看新证据改变了什么。'
                : '接着上次的思路写。'}
          </div>
        </div>
      </div>
      <nav className="desk-tabs" aria-label="专题与复习视图">
        {modes.map((m) => (
          <button key={m} aria-pressed={m === props.mode} onClick={() => props.onMode(m)}>
            {m}
          </button>
        ))}
      </nav>
      {error && <p role="alert">{error}</p>}
      {data &&
        (props.mode === '专题' ? (
          <Projects {...props} data={data} reload={reload} />
        ) : props.mode === '复习' ? (
          <Reviews {...props} data={data} reload={reload} />
        ) : (
          <section className="desk-index">
            {!data.drafts.length && (
              <p className="hint">还没有草稿。选中资料开始写作，大纲与正文会自动保存在这里。</p>
            )}
            {data.drafts.map((d) => (
              <button
                className="desk-entry"
                key={d.key}
                onClick={() => {
                  const [source, topic] = d.key.slice('kg.writeDraft:'.length).split(':topic:')
                  props.onWrite(
                    source === 'brief' ? d.sources : source!.split(',').filter(Boolean),
                    topic ? decodeURIComponent(topic) : undefined,
                    source === 'brief',
                  )
                }}
              >
                {d.title}
                <small>上次修改　{relativeTime(d.updated)}</small>
              </button>
            ))}
          </section>
        ))}
    </div>
  )
}

function estimate(rows: Usage[], budget: Budget) {
  let cost = 0,
    unknown = 0,
    calls = 0,
    hits = 0
  for (const r of rows) {
    calls += r.calls
    hits += r.hits
    const price = budget.prices[r.model]
    if (!price) {
      unknown += r.calls
      continue
    }
    unknown += r.missing
    cost += (r.input * price.input + r.output * price.output) / 1e6
  }
  return { cost, calls, hits, unknown }
}
function amount(rows: Usage[], budget: Budget) {
  const { cost, calls, hits, unknown } = estimate(rows, budget)
  return `${calls} 次调用 · 缓存命中 ${hits} 次 · ${unknown && unknown === calls ? '费用待估' : '约 ¥' + cost.toFixed(4)}${unknown ? '（' + unknown + ' 次信息不全）' : ''}`
}
function reminder(data: Pick<Desk, 'month' | 'budget'>) {
  const { cost } = estimate(data.month, data.budget)
  const max = data.budget.monthly
  return max > 0 && cost >= max * 0.8 ? `本月可估费用已达预算的 ${Math.floor((cost / max) * 100)}%` : ''
}

export function ReviewPrompt({ onOpen }: { onOpen: () => void }) {
  const [data, set] = useState<Work['agenda'][1]>()
  useEffect(() => {
    void window.kg
      .work('agenda', null)
      .then(set)
      .catch(() => {})
  }, [])
  if (!data) return null
  const count = data.count
  const tip = reminder(data)
  if (!tip && !count) return null
  return (
    <div className="desk-row desk-prompt">
      {count > 0 && (
        <button
          className="today-link"
          onClick={() => {
            sessionStorage.removeItem('kg.reviewScope')
            onOpen()
          }}
        >
          今天回看 {count} 条判断 →
        </button>
      )}
      {tip && <span className="hint">{tip}</span>}
    </div>
  )
}

export function Meter() {
  const { data, reload, error } = useDesk()
  if (!data) return <div className="hint">{error || '读取用量…'}</div>
  return <UsageEditor data={data} reload={reload} />
}
function UsageEditor({ data, reload }: { data: Desk; reload: () => Promise<void> }) {
  const [monthly, setMonthly] = useState(String(data.budget.monthly || ''))
  const [notice, tell] = useState('')
  const [prices, setPrices] = useState(() =>
    Object.fromEntries(
      [...new Set([...Object.keys(data.budget.prices), ...data.month.map((r) => r.model)])].map((id) => {
        const price = data.budget.prices[id]
        return [id, { input: String(price?.input ?? ''), output: String(price?.output ?? '') }]
      }),
    ),
  )
  async function save() {
    try {
      const next: Budget = { monthly: Number(monthly), prices: {} }
      for (const [id, row] of Object.entries(prices)) {
        if (!row.input.trim() && !row.output.trim()) continue
        if (!row.input.trim() || !row.output.trim()) throw new Error('请同时填写输入、输出单价')
        next.prices[id] = { input: Number(row.input), output: Number(row.output) }
      }
      await window.kg.work('price', next)
      await reload()
      tell('已按最新单价重新估算')
    } catch (e) {
      tell(readError(e))
    }
  }
  return (
    <div className="panel settings-block desk-editor">
      <h2>用量与预算</h2>
      <div>今天　{amount(data.today, data.budget)}</div>
      <div>本月　{amount(data.month, data.budget)}</div>
      {reminder(data) && <strong role="status">{reminder(data)}</strong>}
      <small>
        按本机记录的文本模型用量估算，向量、图片、转写及未返回用量的请求可能未计入。以服务商账单为准。
      </small>
      <h3>计费设置</h3>
      <div className="desk-flex">
        每月提醒额度（元）
        <TextField
          className="price-field"
          value={monthly}
          placeholder="不设上限"
          label="月预算"
          onChange={setMonthly}
        />
      </div>
      <small>
        达到预算的 80% 时提醒，仍可继续使用。输入与输出单价均按每百万 token 的人民币价格填写。
      </small>
      {Object.entries(prices).map(([id, p]) => {
        const r = data.month.find((m) => m.model === id)
        return (
          <div key={id} className="desk-row">
            <div>
              {id}
              {r && (
                <>
                  <small>
                    输入 {r.input.toLocaleString()}　输出 {r.output.toLocaleString()}
                  </small>
                  <small>{amount([r], data.budget)}</small>
                </>
              )}
            </div>
            <div className="desk-flex">
              {(['input', 'output'] as const).map((k) => {
                const label = k === 'input' ? '输入单价' : '输出单价'
                return (
                  <label key={k}>
                    <small>{label}</small>
                    <TextField
                      className="price-field"
                      value={p[k]}
                      placeholder={label}
                      label={id + label}
                      onChange={(v) => setPrices({ ...prices, [id]: { ...p, [k]: v } })}
                    />
                  </label>
                )
              })}
            </div>
          </div>
        )
      })}
      {!Object.keys(prices).length && <div className="hint">首次调用模型后可在这里填写单价。</div>}
      <div className="desk-flex">
        <button className="btn btn-primary" onClick={() => void save()}>
          保存预算
        </button>
        <span role="status">{notice}</span>
      </div>
      {!!data.reports.length && <h3>本月精读报告</h3>}
      {data.reports.map((r) => (
        <div key={r.sourceId + r.model}>
          {r.title}
          <small>
            {r.model}　{amount([r], data.budget)}
          </small>
        </div>
      ))}
    </div>
  )
}

export function LibraryCheck({ disabled }: { disabled: boolean }) {
  const [result, set] = useState<Work['health'][1]>()
  const [diagnostics, setDiagnostics] = useState<string[]>([])
  const [report, setReport] = useState<RepairReport | null>(null)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    let mounted = true
    if (!disabled) void window.kg.work('repairStatus', null).then(r => {
      if (mounted) setReport(r)
    }).catch(e => fail(readError(e)))
    return () => { mounted = false }
  }, [disabled])

  async function check() {
    wait(true)
    fail('')
    set(undefined)
    try {
      setDiagnostics([])
      const health = await window.kg.work('health', null)
      set(health)
      setDiagnostics(await window.kg.work('diagnostics', null))
      setReport(await window.kg.work('repairStatus', null))
    } catch (e) {
      fail(readError(e))
    } finally {
      wait(false)
    }
  }

  const repaired = report?.status === 'repaired'
  return (
    <div className="library-check" aria-busy={busy}>
      <div className="desk-flex">
        <button className="btn btn-small" disabled={busy || disabled} onClick={() => void check()}>
          {busy ? '正在检查与保护资料…' : '检查资料库'}
        </button>
        <span className="hint">启动时自动检查，修复前先备份。手动检查还会核对解码器、模型配置和失败任务。</span>
      </div>
      {error && <span className="hint hint-warn" role="alert">{error}</span>}
      {!busy && report && (
        <div className="desk-flex">
          {repaired ? (
            <span className="hint" role="status">
              已自动备份{report.broken > 0 && `，修复 ${report.broken} 处失效关联`}
              {report.upgraded && '，升级旧版资料库'}
              {!report.upgraded && !report.broken && !report.indexes && '，修复全文索引同步规则'}
              {report.archivedClaims > 0 && `，归档 ${report.archivedClaims} 条失去来源的知识点`}
              {report.indexes > 0 && `，重建 ${report.indexes} 个全文索引`}。复检通过。
            </span>
          ) : (
            <span className="hint hint-warn" role="alert">
              {report.backup && '已备份，自动修复已暂停。'}{report.error}
            </span>
          )}
          {report.backup && (
            <button className="btn btn-ghost btn-small" onClick={() =>
              void window.kg.work('revealRepair', null).catch(e => fail(readError(e)))}>
              查看修复前备份
            </button>
          )}
        </div>
      )}
      {result && (
        <span className="hint" role="status">
          数据库{result.integrity}　缺失原件 {result.missing}　失效关联 {result.broken}　草稿{' '}
          {result.drafts}　未完成任务 {result.tasks}
          {diagnostics.map(item => <span key={item} style={{display: 'block'}}>{item}</span>)}
        </span>
      )}
    </div>
  )
}
