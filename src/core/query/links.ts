import { z } from 'zod'

import { cosine, fromBlob } from '../ai/embeddings.js'
import type { AiRuntime } from '../ai/models.js'
import { generateJson } from '../ai/llm.js'
import type { Db } from '../db/db.js'
import { ulid } from '../util/id.js'

export interface LinkClaim {
  claimId: string
  text: string
  sourceId: string
}

export type ContradictionJudge = (
  mine: LinkClaim[],
  candidates: LinkClaim[],
) => Promise<Array<{ a: string; b: string; reason: string }>>

export interface SourceLinkView {
  id: string
  reason: string
  claimId: string
  other: {
    claimId: string
    text: string
    sourceId: string
    sourceTitle: string | null
  }
}

export interface DetectOptions {
  minSources?: number
  /** 测试注入用；默认走 generateJson 的模型判定 */
  judge?: ContradictionJudge
  runtime?: AiRuntime
  modelRef?: string
}

const JudgeSchema = z.object({
  pairs: z
    .array(z.object({ a: z.string(), b: z.string(), reason: z.string() }))
    .default([]),
})

/** 召回对方候选：有向量按余弦取相近的，没有就取最近的其他来源 claims。 */
function recallCandidates(
  db: Db,
  sourceId: string,
  mineEmbeddings: Array<Uint8Array | null>,
): LinkClaim[] {
  const hasVectors = mineEmbeddings.some((blob) => blob && blob.byteLength > 0)
  if (hasVectors) {
    const rows = db.all<{
      claim_id: string
      text: string
      source_id: string
      embedding: Uint8Array
    }>(
      `SELECT c.id AS claim_id, c.text, p.source_id, c.embedding
       FROM claim c
       JOIN passage p ON p.id = c.passage_id
       JOIN source s ON s.id = p.source_id
       WHERE p.source_id <> ? AND s.removed_at IS NULL AND c.superseded_by IS NULL
         AND c.embedding IS NOT NULL
       LIMIT 20000`,
      sourceId,
    )
    const vectors = mineEmbeddings
      .map((blob) => (blob ? fromBlob(blob) : null))
      .filter((vector): vector is Float32Array => Boolean(vector && vector.length > 0))
    if (vectors.length > 0) {
      const scored = rows
        .map((row) => {
          const vector = fromBlob(row.embedding)
          const score = Math.max(...vectors.map((query) => cosine(query, vector)))
          return { row, score }
        })
        .filter((item) => item.score > 0.45 && item.score < 0.995)
        .sort((a, b) => b.score - a.score)
        .slice(0, 40)
      return scored.map((item) => ({
        claimId: item.row.claim_id,
        text: item.row.text,
        sourceId: item.row.source_id,
      }))
    }
  }
  return db
    .all<LinkClaim>(
      `SELECT c.id AS claimId, c.text, p.source_id AS sourceId
       FROM claim c
       JOIN passage p ON p.id = c.passage_id
       JOIN source s ON s.id = p.source_id
       WHERE p.source_id <> ? AND s.removed_at IS NULL AND c.superseded_by IS NULL
       ORDER BY c.created_at DESC
       LIMIT 40`,
      sourceId,
    )
}

const defaultJudge = async (
  db: Db,
  runtime: AiRuntime | undefined,
  modelRef: string | undefined,
): Promise<ContradictionJudge> => {
  return async (mine, candidates) => {
    if (!runtime || !modelRef || !runtime.connections.some((item) => Boolean(item.apiKey))) {
      return []
    }
    const prompt = `下面分成两组：「新资料的观点」和「旧资料里的相近观点」。
找出其中真正互相矛盾的组合（对同一个问题给出相反的结论或做法），最多 3 组；没有就给空数组。
只引用下面给过的 id，reason 用一句中文说明冲突点。

新资料的观点：
${mine.map((claim) => `[${claim.claimId}] ${claim.text}`).join('\n')}

旧资料里的相近观点：
${candidates.map((claim) => `[${claim.claimId}] ${claim.text}`).join('\n')}`
    const result = await generateJson({
      db,
      runtime,
      modelRef,
      promptVersion: 'links@v1',
      system: '你负责找观点冲突，不做裁决。宁可漏报，不可牵强。',
      prompt,
      schema: JudgeSchema,
      maxOutputTokens: 800,
    })
    return result.pairs.slice(0, 3)
  }
}

/**
 * 为一份新资料找「相反的说法」：召回旧 claims → 模型判定 → 写 contradiction。
 * 库内活跃来源不足 minSources 时跳过（冷启动不硬凑）。
 */
export async function detectContradictions(db: Db, sourceId: string, opts: DetectOptions = {}): Promise<number> {
  const minSources = opts.minSources ?? 5
  const active =
    db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM source WHERE removed_at IS NULL AND status = 'ready' AND id <> ?`,
      sourceId,
    )?.n ?? 0
  if (active < minSources - 1) return 0

  const mineRows = db.all<{ claim_id: string; text: string; source_id: string; embedding: Uint8Array | null }>(
    `SELECT c.id AS claim_id, c.text, p.source_id, c.embedding
     FROM claim c
     JOIN passage p ON p.id = c.passage_id
     WHERE p.source_id = ? AND c.superseded_by IS NULL
     ORDER BY c.salience DESC
     LIMIT 30`,
    sourceId,
  )
  if (mineRows.length === 0) return 0
  const mine: LinkClaim[] = mineRows.map((row) => ({
    claimId: row.claim_id,
    text: row.text,
    sourceId: row.source_id,
  }))
  const candidates = recallCandidates(
    db,
    sourceId,
    mineRows.map((row) => row.embedding),
  )
  if (candidates.length === 0) return 0

  const judge = opts.judge ?? (await defaultJudge(db, opts.runtime, opts.modelRef))
  let pairs: Array<{ a: string; b: string; reason: string }> = []
  try {
    pairs = await judge(mine, candidates)
  } catch {
    return 0
  }

  const mineIds = new Set(mine.map((claim) => claim.claimId))
  const candidateIds = new Set(candidates.map((claim) => claim.claimId))
  let written = 0
  for (const pair of pairs.slice(0, 3)) {
    const knowsA = mineIds.has(pair.a) && candidateIds.has(pair.b)
    const knowsB = mineIds.has(pair.b) && candidateIds.has(pair.a)
    if (!knowsA && !knowsB) continue
    // contradiction 表要求 claim_a < claim_b；规范化顺序而不是丢弃
    const raw = knowsA ? [pair.a, pair.b] : [pair.b, pair.a]
    const [left, right] = raw[0]! < raw[1]! ? [raw[0]!, raw[1]!] : [raw[1]!, raw[0]!]
    const changed = db.run(
      `INSERT OR IGNORE INTO contradiction (id, claim_a, claim_b, reason, confidence, status, created_at)
       VALUES (?, ?, ?, ?, 0.6, 'open', ?)`,
      ulid(),
      left,
      right,
      pair.reason.slice(0, 200),
      Date.now(),
    )
    written += changed.changes
  }
  return written
}

/** 某份资料的相反说法（双向），供线索卡展示。 */
export function sourceLinks(db: Db, sourceId: string, limit = 3): SourceLinkView[] {
  const rows = db.all<{ id: string; reason: string; claim_a: string; claim_b: string }>(
    `SELECT ct.id, ct.reason, ct.claim_a, ct.claim_b
     FROM contradiction ct
     WHERE ct.status = 'open'
       AND (
         ct.claim_a IN (SELECT c.id FROM claim c JOIN passage p ON p.id = c.passage_id WHERE p.source_id = ?)
         OR ct.claim_b IN (SELECT c.id FROM claim c JOIN passage p ON p.id = c.passage_id WHERE p.source_id = ?)
       )
     ORDER BY ct.created_at DESC
     LIMIT ?`,
    sourceId,
    sourceId,
    limit,
  )
  const out: SourceLinkView[] = []
  for (const row of rows) {
    const mineIds = new Set(
      db
        .all<{ id: string }>(
          `SELECT c.id FROM claim c JOIN passage p ON p.id = c.passage_id WHERE p.source_id = ?`,
          sourceId,
        )
        .map((claim) => claim.id),
    )
    const isMineA = mineIds.has(row.claim_a)
    const otherId = isMineA ? row.claim_b : row.claim_a
    const claimId = isMineA ? row.claim_a : row.claim_b
    const other = db.get<{ text: string; source_id: string; title: string | null }>(
      `SELECT c.text, p.source_id, s.title
       FROM claim c
       JOIN passage p ON p.id = c.passage_id
       JOIN source s ON s.id = p.source_id
       WHERE c.id = ? AND s.removed_at IS NULL`,
      otherId,
    )
    if (!other) continue
    out.push({
      id: row.id,
      reason: row.reason ?? '',
      claimId,
      other: {
        claimId: otherId,
        text: other.text,
        sourceId: other.source_id,
        sourceTitle: other.title,
      },
    })
  }
  return out
}
