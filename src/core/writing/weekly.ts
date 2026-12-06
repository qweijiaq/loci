import type { AiRuntime } from '../ai/models.js'
import type { Db } from '../db/db.js'
import type { ClaimEvidence } from '../../shared/models.js'
import { saveNote } from '../query/threads.js'
import { draftArticle, outlineArticle } from './article.js'

export interface WeeklyBriefResult {
  noteId: string
  title: string
  sources: number
  markdown: string
}

export function recentSourceIds(db: Db, days = 7): string[] {
  return db
    .all<{ id: string }>(
      `SELECT id FROM source
       WHERE status IN ('ready', 'raw')
         AND removed_at IS NULL
         AND uri NOT LIKE 'retry:%'
         AND fetched_at >= ?
       ORDER BY fetched_at DESC`,
      Date.now() - days * 24 * 60 * 60 * 1000,
    )
    .map((row) => row.id)
}

/** 引用编号化，文末附原文依据。 */
export function withReferences(markdown: string, claims: ClaimEvidence[]): string {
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
      return claim ? `${number}. ${claim.quote} — ${claim.sourceTitle ?? claim.sourceUri}` : ''
    })
    .filter(Boolean)

  return references.length > 0
    ? `${body.trim()}\n\n## 依据\n\n${references.join('\n')}\n`
    : body
}

function dateLabel(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

/** 生成并保存一份本周简报；没有最近资料时返回 null。 */
export async function runWeeklyBrief(
  db: Db,
  options: { runtime: AiRuntime; modelRef: string },
): Promise<WeeklyBriefResult | null> {
  const sourceIds = recentSourceIds(db)
  if (sourceIds.length === 0) return null

  const topic = `本周简报：${dateLabel(Date.now())}，最近 7 天我存了什么`
  const outline = await outlineArticle(db, sourceIds, topic, {
    runtime: options.runtime,
    modelRef: options.modelRef,
    template: 'brief',
  })
  const draft = await draftArticle(db, sourceIds, outline, {
    runtime: options.runtime,
    modelRef: options.modelRef,
  })
  const markdown = withReferences(draft.markdown, draft.claims)
  const title = `本周简报 · ${dateLabel(Date.now())}`

  const noteId = saveNote(db, {
    title,
    body: markdown,
    sourceIds,
  })

  return { noteId, title, sources: sourceIds.length, markdown }
}

function targetDay(day: number): number {
  return day === 7 ? 0 : Math.max(1, Math.min(6, day))
}

export function mostRecentWeeklyRun(
  now: number,
  day: number,
  hour: number,
): number {
  const current = new Date(now)
  current.setHours(hour, 0, 0, 0)
  while (current.getTime() > now) current.setDate(current.getDate() - 1)
  while (current.getDay() !== targetDay(day)) current.setDate(current.getDate() - 1)
  return current.getTime()
}

export function nextWeeklyRun(now: number, day: number, hour: number): number {
  const current = new Date(now)
  current.setHours(hour, 0, 0, 0)
  while (current.getTime() <= now) current.setDate(current.getDate() + 1)
  while (current.getDay() !== targetDay(day)) current.setDate(current.getDate() + 1)
  return current.getTime()
}
