import type { SimilarSourcePair, SourceSummary } from '../../shared/models.js'
import { cosine } from '../ai/embeddings.js'
import type { Db } from '../db/db.js'
import { tokenize } from '../util/tokenize.js'
import { mapSource, SOURCE_SELECT, type SourceRow } from './read.js'

function sourceText(source: SourceSummary): string {
  return [source.titleZh || source.title, source.summaryZh || source.summary]
    .filter(Boolean)
    .join('\n')
    .trim()
}

function lexicalSimilarity(left: SourceSummary, right: SourceSummary): number {
  const a = new Set(
    tokenize(sourceText(left))
      .filter((term) => term.length >= 2)
      .map((term) => term.toLowerCase()),
  )
  const b = new Set(
    tokenize(sourceText(right))
      .filter((term) => term.length >= 2)
      .map((term) => term.toLowerCase()),
  )
  if (a.size === 0 || b.size === 0) return 0
  let overlap = 0
  for (const term of a) if (b.has(term)) overlap++
  return overlap / Math.min(a.size, b.size)
}

/** 计算相似来源对；有向量时用余弦，没有就退回词面重合。 */
export function pairSimilarSources(
  sources: SourceSummary[],
  vectors?: Float32Array[] | null,
  limit = 10,
): SimilarSourcePair[] {
  const pairs: SimilarSourcePair[] = []
  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const left = sources[i]
      const right = sources[j]
      if (!left || !right) continue
      const vectorA = vectors?.[i]
      const vectorB = vectors?.[j]
      const similarity =
        vectorA && vectorB
          ? Math.max(0, cosine(vectorA, vectorB))
          : lexicalSimilarity(left, right)
      const threshold = vectorA && vectorB ? 0.82 : 0.68
      if (similarity < threshold) continue
      pairs.push({ left, right, similarity })
    }
  }
  return pairs
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, Math.max(1, Math.min(limit, 50)))
}

export function similarSourceRows(db: Db, limit = 80): SourceSummary[] {
  return db
    .all<SourceRow>(
      `${SOURCE_SELECT}
       WHERE s.status <> 'processing' AND s.uri NOT LIKE 'retry:%'
       ORDER BY s.fetched_at DESC LIMIT ?`,
      Math.max(2, Math.min(limit, 200)),
    )
    .map(mapSource)
}

export interface MergeSourcesResult {
  moved: number
  rawPath?: string
}

/** 把 from 的原文片段并入 into，然后删掉空的来源记录。 */
export function mergeSources(db: Db, intoId: string, fromId: string): MergeSourcesResult {
  if (intoId === fromId) return { moved: 0 }
  const into = db.get<{ id: string }>('SELECT id FROM source WHERE id = ?', intoId)
  const from = db.get<{ id: string; raw_path: string | null }>(
    'SELECT id, raw_path FROM source WHERE id = ?',
    fromId,
  )
  if (!into || !from) throw new Error('来源不存在或已经被合并')

  return db.tx(() => {
    const maxSeq =
      db.get<{ max_seq: number | null }>(
        'SELECT MAX(seq) AS max_seq FROM passage WHERE source_id = ?',
        intoId,
      )?.max_seq ?? -1
    const passages = db.all<{ id: string }>(
      'SELECT id FROM passage WHERE source_id = ? ORDER BY seq',
      fromId,
    )
    passages.forEach((passage, index) => {
      db.run(
        'UPDATE passage SET source_id = ?, seq = ? WHERE id = ?',
        intoId,
        maxSeq + index + 1,
        passage.id,
      )
    })

    db.run(
      'UPDATE discovery_candidate SET source_id = ? WHERE source_id = ?',
      intoId,
      fromId,
    )
    db.run('UPDATE qa_thread SET source_id = ? WHERE source_id = ?', intoId, fromId)
    db.run(
      'UPDATE OR IGNORE reading_state SET source_id = ? WHERE source_id = ?',
      intoId,
      fromId,
    )
    db.run('DELETE FROM reading_state WHERE source_id = ?', fromId)
    db.run(
      'DELETE FROM source_ancestor WHERE source_id = ? OR ancestor_source_id = ?',
      fromId,
      fromId,
    )
    // claim 会随 passage 一起并入 into，指向 from 的抽取记录和佐证行也必须改挂，
    // 否则删 source 时触发外键约束，整个合并回滚
    db.run('UPDATE extraction_run SET source_id = ? WHERE source_id = ?', intoId, fromId)
    db.run(
      'UPDATE OR IGNORE corroboration SET source_id = ? WHERE source_id = ?',
      intoId,
      fromId,
    )
    db.run('DELETE FROM corroboration WHERE source_id = ?', fromId)

    const notes = db.all<{ id: string; source_ids: string }>(
      'SELECT id, source_ids FROM note WHERE source_ids LIKE ?',
      `%${fromId}%`,
    )
    for (const note of notes) {
      try {
        const parsed = JSON.parse(note.source_ids) as unknown
        if (!Array.isArray(parsed)) continue
        const next = Array.from(
          new Set(parsed.filter((item): item is string => typeof item === 'string').map(
            (id) => (id === fromId ? intoId : id),
          )),
        )
        db.run('UPDATE note SET source_ids = ? WHERE id = ?', JSON.stringify(next), note.id)
      } catch {
        /* ignore malformed note */
      }
    }

    db.run('DELETE FROM source WHERE id = ?', fromId)
    return { moved: passages.length, rawPath: from.raw_path ?? undefined }
  })
}
