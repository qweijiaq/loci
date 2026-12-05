import type { AiRuntime } from '../ai/models.js'
import { embedTexts, pickEmbeddingProvider, toBlob } from '../ai/embeddings.js'
import type { Db } from '../db/db.js'

interface ClaimRow {
  id: string
  text: string
}

/** 给一份资源的 claim 建立向量；失败返回 0，不影响入库。 */
export async function embedSourceClaims(
  db: Db,
  sourceId: string,
  runtime: AiRuntime,
): Promise<number> {
  const provider = pickEmbeddingProvider(runtime)
  if (!provider) return 0

  const rows = db.all<ClaimRow>(
    `SELECT c.id, c.text
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     WHERE p.source_id = ?
       AND c.superseded_by IS NULL
       AND (c.embedding IS NULL OR c.embedding_model IS NOT ?)`,
    sourceId,
    provider.modelRef,
  )
  if (rows.length === 0) return 0

  const vectors = await embedTexts(
    runtime,
    rows.map((row) => row.text),
    provider,
  )
  if (!vectors) return 0

  let count = 0
  for (const [index, row] of rows.entries()) {
    const vector = vectors[index]
    if (!vector) continue
    db.run(
      `UPDATE claim SET embedding = ?, embedding_model = ?, embedding_at = ? WHERE id = ?`,
      toBlob(vector),
      provider.modelRef,
      Date.now(),
      row.id,
    )
    count++
  }
  return count
}

/** 启动时给历史 claim 补向量；每次最多处理 limit 条，避免拖慢启动。 */
export async function embedMissingClaims(
  db: Db,
  runtime: AiRuntime,
  limit = 200,
): Promise<number> {
  const provider = pickEmbeddingProvider(runtime)
  if (!provider) return 0

  const rows = db.all<ClaimRow>(
    `SELECT id, text FROM claim
     WHERE superseded_by IS NULL
       AND (embedding IS NULL OR embedding_model IS NOT ?)
     ORDER BY created_at ASC
     LIMIT ?`,
    provider.modelRef,
    limit,
  )
  if (rows.length === 0) return 0

  let count = 0
  const batch = 10
  for (let offset = 0; offset < rows.length; offset += batch) {
    const slice = rows.slice(offset, offset + batch)
    const vectors = await embedTexts(
      runtime,
      slice.map((row) => row.text),
      provider,
    )
    if (!vectors) break
    for (const [index, row] of slice.entries()) {
      const vector = vectors[index]
      if (!vector) continue
      db.run(
        `UPDATE claim SET embedding = ?, embedding_model = ?, embedding_at = ? WHERE id = ?`,
        toBlob(vector),
        provider.modelRef,
        Date.now(),
        row.id,
      )
      count++
    }
  }
  return count
}
