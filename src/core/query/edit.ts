import type { Db } from '../db/db.js'
import type { EditFlags, ReportDoc, SourceDigest } from '../../shared/models.js'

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

/** 保存用户手改的正文。空串表示清除覆盖、回到模型整理稿/原始片段。 */
export function saveBodyOverride(db: Db, sourceId: string, text: string): EditFlags {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    db.run(
      'UPDATE source SET body_override = NULL, body_edited_at = NULL WHERE id = ?',
      sourceId,
    )
  } else {
    db.run(
      'UPDATE source SET body_override = ?, body_edited_at = ? WHERE id = ?',
      trimmed,
      Date.now(),
      sourceId,
    )
  }
  return editFlags(db, sourceId)
}

/** 保存用户手改的导读（整体 JSON 覆盖）。 */
export function saveDigestEdit(db: Db, sourceId: string, digest: SourceDigest): EditFlags {
  db.run(
    'UPDATE source SET digest = ?, digest_edited_at = ? WHERE id = ?',
    JSON.stringify(digest),
    Date.now(),
    sourceId,
  )
  return editFlags(db, sourceId)
}

/** 保存用户手改的精读报告（整体 JSON 覆盖）。 */
export function saveReportEdit(db: Db, sourceId: string, report: ReportDoc): EditFlags {
  db.run(
    'UPDATE source SET report = ?, report_edited_at = ? WHERE id = ?',
    JSON.stringify(report),
    Date.now(),
    sourceId,
  )
  return editFlags(db, sourceId)
}
