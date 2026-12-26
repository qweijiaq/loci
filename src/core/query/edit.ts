import { z } from 'zod'

import type { Db } from '../db/db.js'
import type { EditFlags, ReportDoc, SourceDigest } from '../../shared/models.js'

const DigestItemSchema = z.object({
  text: z.string(),
  claimIds: z.array(z.string()).default([]),
  inferred: z.boolean().optional(),
})

const DigestSchema = z.object({
  tldr: z.string(),
  learnings: z.array(DigestItemSchema).default([]),
  facts: z.array(DigestItemSchema).default([]),
  opinions: z.array(DigestItemSchema).default([]),
  limitations: z.array(z.string()).default([]),
  worthReading: z.enum(['summary_only', 'read_original']).default('summary_only'),
  readingMinutes: z.number().default(0),
  suggestedQuestions: z.array(z.string()).default([]),
  conflicts: z.array(z.unknown()).optional(),
})

const ReportSchema = z.object({
  title: z.string(),
  dek: z.string(),
  sections: z
    .array(z.object({ title: z.string(), paragraphs: z.array(z.string()).default([]) }))
    .default([]),
  closing: z.array(z.string()).default([]),
  uncertain: z.array(z.string()).default([]),
  coverage: z
    .object({
      missingEntities: z.array(z.string()).default([]),
      missingViewpoints: z.array(z.string()).default([]),
    })
    .default({ missingEntities: [], missingViewpoints: [] }),
})

export function editFlags(db: Db, sourceId: string): EditFlags {
  const row = db.get<{
    body_edited_at: number | null
    digest_edited_at: number | null
    report_edited_at: number | null
  }>(
    'SELECT body_edited_at, digest_edited_at, report_edited_at FROM source WHERE id = ?',
    sourceId,
  )
  return {
    bodyEditedAt: row?.body_edited_at ?? null,
    digestEditedAt: row?.digest_edited_at ?? null,
    reportEditedAt: row?.report_edited_at ?? null,
  }
}

// 编辑窗口可能在资料被移走、合并或重新整理后才提交。只为真正写入的记录返回编辑状态。
function updateEdit(db: Db, sourceId: string, field: 'body_override' | 'digest' | 'report', value: string | null) {
  const stamp = field === 'body_override' ? 'body' : field
  const result = db.run(
    `UPDATE source SET ${field} = ?, ${stamp}_edited_at = ? WHERE id = ? AND removed_at IS NULL`,
    value, value === null ? null : Date.now(), sourceId,
  )
  if (!result.changes) throw new Error('资料已移走或不存在，未能保存。请保留编辑内容后刷新。')
  return editFlags(db, sourceId)
}

/** 保存用户手改的正文。空串表示清除覆盖、回到模型整理稿/原始片段。 */
export function saveBodyOverride(db: Db, sourceId: string, text: string): EditFlags {
  if (typeof text !== 'string') throw new Error('正文格式不正确，未修改原文')
  return updateEdit(db, sourceId, 'body_override', text.trim() || null)
}

/** 保存用户手改的导读（整体 JSON 覆盖）。结构非法时拒绝写入，避免刷新后渲染白屏。 */
export function saveDigestEdit(db: Db, sourceId: string, digest: SourceDigest): EditFlags {
  const parsed = DigestSchema.safeParse(digest)
  if (!parsed.success) throw new Error('导读结构不完整，请检查是否有字段被删改')
  return updateEdit(db, sourceId, 'digest', JSON.stringify(parsed.data))
}

/** 保存用户手改的精读报告（整体 JSON 覆盖）。结构非法时拒绝写入。 */
export function saveReportEdit(db: Db, sourceId: string, report: ReportDoc): EditFlags {
  const parsed = ReportSchema.safeParse(report)
  if (!parsed.success) throw new Error('精读报告结构不完整，请检查小节与段落是否完整')
  return updateEdit(db, sourceId, 'report', JSON.stringify(parsed.data))
}
