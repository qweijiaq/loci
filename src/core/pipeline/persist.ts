import type { CoverageSlot } from '../../shared/models.js'
import type { Db } from '../db/db.js'
import { claimFingerprint } from '../util/hash.js'
import { ulid } from '../util/id.js'
import { searchText } from '../util/tokenize.js'
import type { ExtractedClaim } from './extract.js'
import { locateQuote } from './extract.js'

export interface PersistResult {
  claimsInserted: number
  newConcepts: number
  conceptsTouched: number
  edgesCreated: number
  corroborations: number
}

const SLOTS: CoverageSlot[] = [
  'definition',
  'mechanism',
  'procedure',
  'evidence',
  'case',
  'controversy',
]

export function persistClaims(
  db: Db,
  sourceId: string,
  passageId: string,
  passageText: string,
  claims: ExtractedClaim[],
  options: { trust: number; derivationDepth: number; runId: string },
): PersistResult {
  const result: PersistResult = {
    claimsInserted: 0,
    newConcepts: 0,
    conceptsTouched: 0,
    edgesCreated: 0,
    corroborations: 0,
  }
  const touched = new Set<string>()

  for (const claim of claims) {
    const fingerprint = claimFingerprint(claim.text)
    const located = locateQuote(passageText, claim.quote)
    if (!located) continue
    const quoteStart = located.start
    const quoteEnd = located.end

    const existing = db.get<{ id: string; confidence: number; evidence: string | null }>(
      `SELECT c.id, c.confidence, c.evidence FROM claim c
       JOIN passage p ON p.id = c.passage_id
       WHERE c.fingerprint = ? AND c.superseded_by IS NULL AND p.source_id <> ?
       LIMIT 1`,
      fingerprint,
      sourceId,
    )

    if (existing) {
      const already = db.get(
        'SELECT 1 FROM corroboration WHERE claim_id = ? AND source_id = ?',
        existing.id,
        sourceId,
      )
      if (!already) {
        db.run(
          'INSERT OR IGNORE INTO corroboration (claim_id, source_id, passage_id, added_at) VALUES (?, ?, ?, ?)',
          existing.id,
          sourceId,
          passageId,
          Date.now(),
        )
        const boosted = Math.min(0.99, existing.confidence + (1 - existing.confidence) * 0.15)
        // 跨源佐证的原文依据合并进 evidence，供问答层展示多条引用
        let merged: Array<{ text?: string; quote: string; quoteStart: number; passageId: string }> = []
        try {
          const prev = JSON.parse(existing.evidence ?? '[]') as unknown
          if (Array.isArray(prev)) merged = prev as typeof merged
        } catch {
          /* 旧数据不是 JSON 就重建 */
        }
        if (!merged.some((entry) => entry.quote === claim.quote && entry.passageId === passageId)) {
          merged.push({ text: claim.text, quote: claim.quote, quoteStart, passageId })
        }
        db.run(
          'UPDATE claim SET confidence = ?, evidence = ? WHERE id = ?',
          boosted,
          JSON.stringify(merged.slice(-12)),
          existing.id,
        )
        result.corroborations++
      }
      continue
    }

    const claimId = ulid()
    const ownEvidence = JSON.stringify([
      { text: claim.text, quote: claim.quote, quoteStart, passageId },
    ])
    db.run(
      `INSERT INTO claim (
         id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
         kind, confidence, salience, derivation_depth, lang, embedding, fingerprint,
         superseded_by, evidence, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)`,
      claimId,
      passageId,
      options.runId,
      claim.quote,
      quoteStart,
      quoteEnd,
      claim.text,
      searchText(claim.text),
      claim.kind,
      claim.confidence * (0.6 + 0.4 * options.trust),
      claim.salience ?? 0.5,
      options.derivationDepth,
      null,
      fingerprint,
      ownEvidence,
      Date.now(),
    )
    result.claimsInserted++

    const conceptIds = new Map<string, string>()
    const seenNames = new Set<string>()

    for (const concept of claim.concepts) {
      const key = concept.name.trim().toLowerCase()
      if (!key || seenNames.has(key)) continue
      seenNames.add(key)

      const resolved = findOrCreateConcept(db, concept.name.trim(), concept.type)
      if (resolved.created) result.newConcepts++
      conceptIds.set(concept.name.trim(), resolved.id)
      touched.add(resolved.id)

      db.run(
        `INSERT OR IGNORE INTO mention (id, claim_id, surface, concept_id, type, role, confidence, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ulid(),
        claimId,
        concept.name.trim(),
        resolved.id,
        concept.type,
        concept.role,
        claim.confidence,
        Date.now(),
      )
    }

    for (const relation of claim.relations ?? []) {
      const src = conceptIds.get(relation.src.trim())
      const dst = conceptIds.get(relation.dst.trim())
      if (!src || !dst || src === dst) continue
      const inserted = db.run(
        `INSERT OR IGNORE INTO edge (
           id, src_concept_id, dst_concept_id, rel, claim_id, confidence, status, verified_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        ulid(),
        src,
        dst,
        relation.rel,
        claimId,
        claim.confidence,
        'extract',
        Date.now(),
      )
      if (inserted.changes > 0) result.edgesCreated++
    }
  }

  result.conceptsTouched = touched.size
  if (touched.size > 0) recomputeCoverage(db, [...touched])
  return result
}

export function findOrCreateConcept(
  db: Db,
  name: string,
  type: string,
): { id: string; created: boolean } {
  const normalized = name.trim()
  const existing = db.get<{ id: string }>(
    'SELECT id FROM concept WHERE lower(canonical_name) = lower(?) AND status = ? LIMIT 1',
    normalized,
    'active',
  )
  if (existing) return { id: existing.id, created: false }

  const alias = db.get<{ concept_id: string }>(
    'SELECT concept_id FROM concept_alias WHERE lower(alias) = lower(?) LIMIT 1',
    normalized,
  )
  if (alias) return { id: alias.concept_id, created: false }

  const id = ulid()
  db.run(
    `INSERT INTO concept (id, canonical_name, type, description, embedding, tier, salience, mastery, pinned, status, merged_into, created_at)
     VALUES (?, ?, ?, NULL, NULL, 'peripheral', 0.5, 0, 0, 'active', NULL, ?)`,
    id,
    normalized,
    type || 'term',
    Date.now(),
  )
  return { id, created: true }
}

export function recomputeCoverage(db: Db, conceptIds: string[]): void {
  for (const conceptId of conceptIds) {
    const kinds = db.all<{ kind: string }>(
      `SELECT DISTINCT c.kind FROM claim c
       JOIN mention m ON m.claim_id = c.id
       WHERE m.concept_id = ? AND c.superseded_by IS NULL`,
      conceptId,
    )
    const kindSet = new Set(kinds.map((row) => row.kind))

    const rels = db.all<{ rel: string }>(
      'SELECT DISTINCT rel FROM edge WHERE status = ? AND (src_concept_id = ? OR dst_concept_id = ?)',
      'active',
      conceptId,
      conceptId,
    )
    const relSet = new Set(rels.map((row) => row.rel))

    const sourceCount =
      db.get<{ n: number }>(
        `SELECT COUNT(DISTINCT p.source_id) AS n FROM claim c
         JOIN mention m ON m.claim_id = c.id
         JOIN passage p ON p.id = c.passage_id
         WHERE m.concept_id = ? AND c.superseded_by IS NULL`,
        conceptId,
      )?.n ?? 0

    const claimCount =
      db.get<{ n: number }>(
        `SELECT COUNT(DISTINCT c.id) AS n FROM claim c
         JOIN mention m ON m.claim_id = c.id
         WHERE m.concept_id = ? AND c.superseded_by IS NULL`,
        conceptId,
      )?.n ?? 0

    const filled: Record<CoverageSlot, boolean> = {
      definition: kindSet.has('definition') || relSet.has('is_a'),
      mechanism: kindSet.has('causal') || relSet.has('causes') || relSet.has('enables'),
      procedure: kindSet.has('procedure'),
      evidence: sourceCount >= 2,
      case: kindSet.has('event') || relSet.has('instance_of'),
      controversy: relSet.has('contradicts') || kindSet.has('opinion'),
    }

    for (const slot of SLOTS) {
      db.run(
        `INSERT INTO concept_coverage (concept_id, slot, filled, claim_count, source_count, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(concept_id, slot) DO UPDATE SET
           filled = excluded.filled,
           claim_count = excluded.claim_count,
           source_count = excluded.source_count,
           updated_at = excluded.updated_at`,
        conceptId,
        slot,
        filled[slot] ? 1 : 0,
        claimCount,
        sourceCount,
        Date.now(),
      )
    }

    const tier = sourceCount >= 2 ? 'core' : 'peripheral'
    db.run(
      'UPDATE concept SET tier = CASE WHEN pinned = 1 THEN ? ELSE ? END, salience = ? WHERE id = ?',
      'core',
      tier,
      Math.min(1, sourceCount / 5),
      conceptId,
    )
  }
}
