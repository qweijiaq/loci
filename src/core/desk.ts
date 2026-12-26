import type { Db } from './db/db.js'
import { ulid } from './util/id.js'
import { saveJudgment } from './query/judgments.js'
import type { Budget, Desk, Usage, Dossier, Reflection, Work, Version, Anchor } from '../shared/desk.js'

const DAY = 86_400_000
export function revisions(db: Db, { kind, key }: Work['versions'][0]) {
  return db.all<Version>(
    'SELECT id,payload,saved FROM revision WHERE kind=? AND target=? ORDER BY id DESC LIMIT 30',
    kind,
    key,
  )
}
function snapshot(db: Db, kind: string, key: string, payload: string, saved: number) {
  db.run('INSERT INTO revision(kind,target,payload,saved) VALUES(?,?,?,?)', kind, key, payload, saved)
  db.run(
    'DELETE FROM revision WHERE kind=? AND target=? AND id NOT IN (SELECT id FROM revision WHERE kind=? AND target=? ORDER BY id DESC LIMIT 30)',
    kind,
    key,
    kind,
    key,
  )
}
export function getDraft(db: Db, key: string) {
  return (
    db.get<{ payload: string }>('SELECT payload FROM writing_draft WHERE key=?', key)?.payload ?? null
  )
}
export function putDraft(db: Db, { key, value, migrate, checkpoint }: Work['putDraft'][0]) {
  if (!key.startsWith('kg.writeDraft:')) throw new Error('草稿标识无效')
  db.tx(() => {
    const old = getDraft(db, key)
    if (migrate && old && value && (JSON.parse(old).savedAt ?? 0) >= (JSON.parse(value).savedAt ?? 0))
      return
    if (old === value) return
    const now = Date.now()
    if (value === null) {
      db.run('DELETE FROM writing_draft WHERE key=?', key)
      db.run("DELETE FROM revision WHERE kind='draft' AND target=?", key)
      return
    }
    const data = JSON.parse(value)
    if (data?.version !== 1 || (!data.outline && !data.draft)) throw new Error('草稿格式无效')
    if (old) {
      const prev = JSON.parse(old)
      const content=(x:typeof data)=>JSON.stringify([x.topic,x.template,x.outline,x.draft])
      if(content(prev)===content(data))return
      const last = db.get<{ saved: number }>(
        "SELECT saved FROM revision WHERE kind='draft' AND target=? ORDER BY id DESC LIMIT 1",
        key,
      )
      if (
        (checkpoint && prev.draft?.markdown) ||
        !last ||
        now - last.saved >= 60_000 ||
        prev.draft?.markdown?.length > (data.draft?.markdown?.length ?? 0) + 80
      ) {
        snapshot(db, 'draft', key, old, now)
      }
    }
    db.run('INSERT OR REPLACE INTO writing_draft VALUES(?,?,?)', key, value, now)
  })
}
function readProject(row: Omit<Dossier, 'ids'> & { ids: string }): Dossier {
  return { ...row, ids: JSON.parse(row.ids) }
}
export function saveProject(db: Db, p: Dossier) {
  if (!p.title.trim()) throw new Error('请填写专题名称')
  const id = p.id || ulid()
  db.tx(() => {
    const old = db.get<Omit<Dossier, 'ids'> & { ids: string }>('SELECT * FROM dossier WHERE id=?', id)
    if (old) snapshot(db, 'project', id, JSON.stringify(readProject(old)), old.updated)
    db.run(
      'INSERT OR REPLACE INTO dossier VALUES(?,?,?,?,?,?,?,?,?)',
      id,
      p.title.trim(),
      p.goal,
      p.conclusion,
      p.disputes,
      p.questions,
      JSON.stringify([...new Set(p.ids)]),
      Date.now(),
      p.archived ? 1 : 0,
    )
  })
  return id
}
const reviewQuery = `SELECT s.id sourceId,coalesce(s.title_zh,s.title,s.uri) title,coalesce(j.text,'') text,
 coalesce(j.written_at,0) written, coalesce(r.due,j.written_at+86400000) due, coalesce(r.level,0) level,
 coalesce(r.confidence,2) confidence,coalesce(r.support,'') support,coalesce(r.opposition,'') opposition,
 coalesce(r.reviewed,0) reviewed FROM source s
 LEFT JOIN judgment j ON j.source_id=s.id AND j.superseded_by IS NULL AND j.cleared_at IS NULL
 LEFT JOIN reflection r ON r.source_id=s.id
 WHERE s.removed_at IS NULL AND (r.source_id IS NOT NULL OR j.id IS NOT NULL)`
function reviews(db: Db, id?: string): Reflection[] {
  const rows = db.all<Reflection>(
    reviewQuery + (id ? ' AND s.id=?' : ' ORDER BY due ASC,s.id'),
    ...(id ? [id] : []),
  )
  const bySource = new Map(
    rows.map((r) => {
      r.links = {}
      return [r.sourceId, r]
    }),
  )
  for (const link of db.all<{ owner_id: string; source_id: string; role: 'support' | 'opposition' }>(
    'SELECT * FROM reflection_link' + (id ? ' WHERE owner_id=?' : ''),
    ...(id ? [id] : []),
  )) {
    const row = bySource.get(link.owner_id)
    if (row) row.links[link.source_id] = link.role
  }
  return rows
}
export function saveReview(db: Db, { row, action }: Work['review'][0], now = Date.now()) {
  const id = row.sourceId
  const old = reviews(db, id)[0]
  const level =
    action === 'again'
      ? 0
      : action === 'remember'
        ? Math.min(5, (old?.level ?? 0) + 1)
        : (old?.level ?? 0)
  const due =
    action === 'archive'
      ? Number.MAX_SAFE_INTEGER
      : action === 'save'
        ? (old?.due ?? now + DAY)
        : now + DAY * (action === 'later' ? 1 : [1, 3, 7, 14, 30, 60][level]!)
  db.tx(() => {
    if (!db.get('SELECT 1 FROM source WHERE id=? AND removed_at IS NULL', id))
      throw new Error('资料已移走或不存在，复习记录未保存')
    if (old) snapshot(db, 'review', id, JSON.stringify(old), now)
    if (row.text.trim() !== (old?.text ?? '')) saveJudgment(db, id, row.text)
    db.run(
      `INSERT INTO reflection VALUES(?,?,?,?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET
      due=excluded.due,level=excluded.level,confidence=excluded.confidence,support=excluded.support,
      opposition=excluded.opposition,reviewed=excluded.reviewed`,
      id,
      due,
      level,
      row.confidence,
      row.support,
      row.opposition,
      action === 'save' ? (old?.reviewed ?? 0) : now,
    )
    db.run('DELETE FROM reflection_link WHERE owner_id=?', id)
    for (const [source, role] of Object.entries(row.links ?? {})) {
      db.run('INSERT INTO reflection_link SELECT ?,id,? FROM source WHERE id=?', id, role, source)
    }
  })
}
export function saveAnchor(db: Db, a: Anchor) {
  db.run(
    'INSERT OR REPLACE INTO quote_anchor VALUES(?,?,?,?)',
    a.noteId,
    a.sourceId,
    a.quote,
    JSON.stringify(a),
  )
}
export function anchors(db: Db, id: string) {
  return db
    .all<{ payload: string }>('SELECT payload FROM quote_anchor WHERE source_id=?', id)
    .map((r) => JSON.parse(r.payload) as Anchor)
}
export function recordUsage(
  db: Db,
  model: string,
  task: string,
  usage?: { inputTokens?: number; outputTokens?: number },
  sourceId?: string,
  hit = false,
) {
  try {
    db.run(
      'INSERT INTO model_meter(stamp,model,task,source_id,input,output,hit) VALUES(?,?,?,?,?,?,?)',
      Date.now(),
      model,
      task,
      sourceId,
      usage?.inputTokens,
      usage?.outputTokens,
      hit,
    )
  } catch (err) {
    console.warn('未能记录模型用量', err instanceof Error ? err.name : '')
  }
}
export function setBudget(db: Db, b: Budget) {
  if (
    ![b.monthly, ...Object.values(b.prices).flatMap((p) => [p.input, p.output])].every(
      (x) => Number.isFinite(x) && x >= 0,
    )
  )
    throw new Error('金额必须是非负数')
  db.run("INSERT OR REPLACE INTO workspace_pref VALUES('budget',?)", JSON.stringify(b))
}
function meter(db: Db, now: Date) {
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  const fields = `m.model,sum(1-hit) calls,sum(hit) hits,coalesce(sum(input),0) input,coalesce(sum(output),0) output,
    sum(case when hit=0 and (input is null or output is null) then 1 else 0 end) missing`
  const totals = (since: number) =>
    db.all<Usage>(
      `SELECT ${fields} FROM model_meter m WHERE stamp>=? GROUP BY m.model ORDER BY calls DESC`,
      since,
    )
  const budget: Budget = JSON.parse(
    db.get<{ value: string }>("SELECT value FROM workspace_pref WHERE key='budget'")?.value ??
      '{"monthly":0,"prices":{}}',
  )
  return { totals, start, fields, budget }
}
export function agenda(db: Db, now = new Date()) {
  const { totals, start, budget } = meter(db, now)
  const due = db.get<{ n: number }>(
    'SELECT count(*) n FROM (' + reviewQuery + ') WHERE due<=?',
    now.getTime(),
  )!.n
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const done = db.get<{ n: number }>('SELECT count(*) n FROM reflection WHERE reviewed>=?', today)!.n
  return {
    budget,
    month: budget.monthly ? totals(start) : [],
    count: Math.min(due, Math.max(0, 3 - done)),
  }
}
export function desk(db: Db, now = new Date()): Desk {
  const { totals, start, fields, budget } = meter(db, now)
  return {
    dossiers: db
      .all<Omit<Dossier, 'ids'> & { ids: string }>('SELECT * FROM dossier ORDER BY updated DESC')
      .map(readProject),
    reviews: reviews(db),
    drafts: db
      .all<{ key: string; title: string; updated: number; sources: string | null }>(
        `SELECT key,
      coalesce(nullif(json_extract(payload,'$.topic'),''),json_extract(payload,'$.outline.title'),substr(json_extract(payload,'$.draft.markdown'),1,50),'未命名草稿') title,
      updated,json_extract(payload,'$.sources') sources FROM writing_draft ORDER BY updated DESC`,
      )
      .map((r) => ({ ...r, sources: JSON.parse(r.sources ?? '[]') })),
    today: totals(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()),
    month: totals(start),
    reports: db.all(
      `SELECT ${fields},m.source_id sourceId,coalesce(s.title_zh,s.title,s.uri) title FROM model_meter m
      JOIN source s ON s.id=m.source_id WHERE stamp>=? AND s.removed_at IS NULL GROUP BY m.source_id,m.model ORDER BY max(stamp) DESC`,
      start,
    ),
    budget,
  }
}
