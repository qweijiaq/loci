import type {
  TopicMergeMember,
  TopicMergeSuggestion,
} from '../../shared/models.js'
import type { Db } from '../db/db.js'
import { recomputeCoverage } from '../pipeline/persist.js'
import { ulid } from '../util/id.js'
import { listCoverage } from './read.js'

/** 去掉空白和标点，只保留用于比较的字面。 */
export function normalizeConceptName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\s\-_·/\\|()（）[\]【】「」『』"'“”‘’.,，。:：;；!！?？、~`]+/g, '')
}

function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text)
}

/**
 * 只在名称确实有包含关系时合并，避免把「编码器 / 解码器」这类相近但不同的词并掉。
 * 纯拉丁名称不做包含合并（Claude / Claude Code 保持独立），只合并完全相同的写法。
 */
export function shouldMergeNames(left: string, right: string): boolean {
  const a = normalizeConceptName(left)
  const b = normalizeConceptName(right)
  if (!a || !b) return false
  if (a === b) return true
  if (!hasCjk(left) && !hasCjk(right)) return false
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  // 太短的名字容易变成「AI」这种万能连接词，只允许完全相等。
  if (short.length < 3) return false
  // 纯数字是抽取里的噪声，不是主题名。
  if (/^\d+$/.test(short)) return false
  return long.includes(short)
}

function mergeMembers(members: TopicMergeMember[]): TopicMergeMember[] {
  return members.slice().sort((a, b) => {
    if (b.sourceCount !== a.sourceCount) return b.sourceCount - a.sourceCount
    if (b.claimCount !== a.claimCount) return b.claimCount - a.claimCount
    if (b.name.length !== a.name.length) return b.name.length - a.name.length
    return a.name.localeCompare(b.name)
  })
}

export function suggestTopicMerges(db: Db, limit = 12): TopicMergeSuggestion[] {
  const concepts: TopicMergeMember[] = listCoverage(db, 5000)
    .filter((concept) => concept.sourceCount > 0)
    .map((concept) => ({
      conceptId: concept.conceptId,
      name: concept.name,
      type: concept.type,
      sourceCount: concept.sourceCount,
      claimCount: concept.claimCount,
    }))
  if (concepts.length < 2) return []

  const parent = new Map<string, string>()
  for (const concept of concepts) parent.set(concept.conceptId, concept.conceptId)

  const find = (id: string): string => {
    let current = id
    while (parent.get(current) !== current) {
      const next = parent.get(current) ?? current
      parent.set(current, parent.get(next) ?? next)
      current = next
    }
    return current
  }
  const union = (a: string, b: string) => {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA !== rootB) parent.set(rootB, rootA)
  }

  // 用二字组分桶代替两两全比对：可合并的名字必然共享一个字组
  const byId = new Map(concepts.map((concept) => [concept.conceptId, concept]))
  const buckets = new Map<string, string[]>()
  const bucket = (key: string, id: string) => {
    const list = buckets.get(key) ?? []
    if (list.length < 200) list.push(id)
    buckets.set(key, list)
  }
  for (const concept of concepts) {
    const normalized = normalizeConceptName(concept.name)
    if (normalized.length < 2) {
      bucket(`=${normalized}`, concept.conceptId)
      continue
    }
    for (let k = 0; k < normalized.length - 1; k++) {
      bucket(normalized.slice(k, k + 2), concept.conceptId)
    }
  }

  const checked = new Set<string>()
  for (const ids of buckets.values()) {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i]!
        const b = ids[j]!
        const pairKey = a < b ? `${a}|${b}` : `${b}|${a}`
        if (checked.has(pairKey)) continue
        checked.add(pairKey)
        const left = byId.get(a)
        const right = byId.get(b)
        if (!left || !right) continue
        if (shouldMergeNames(left.name, right.name)) {
          union(left.conceptId, right.conceptId)
        }
      }
    }
  }

  const clusters = new Map<string, TopicMergeMember[]>()
  for (const concept of concepts) {
    const root = find(concept.conceptId)
    const list = clusters.get(root) ?? []
    list.push(concept)
    clusters.set(root, list)
  }

  const suggestions: TopicMergeSuggestion[] = []
  for (const members of clusters.values()) {
    if (members.length < 2) continue
    const ordered = mergeMembers(members)
    const target = ordered[0]
    if (!target) continue
    suggestions.push({
      key: ordered.map((member) => member.conceptId).sort().join('|'),
      targetId: target.conceptId,
      members: ordered,
      reason: '名称互相包含',
    })
  }

  return suggestions
    .sort((a, b) => {
      const claimA = a.members.reduce((total, member) => total + member.claimCount, 0)
      const claimB = b.members.reduce((total, member) => total + member.claimCount, 0)
      if (claimB !== claimA) return claimB - claimA
      return b.members.length - a.members.length
    })
    .slice(0, Math.max(1, Math.min(limit, 50)))
}

export interface MergeTopicsResult {
  merged: number
}

/**
 * 把若干来源主题并入目标主题：
 * mention / 别名 / 关系 / 矛盾都转移，覆盖度重算，旧主题标记为 merged。
 * 原文和 claim 本身不动，合并只是换一个主题入口。
 */
export function mergeTopics(
  db: Db,
  targetId: string,
  memberIds: string[],
): MergeTopicsResult {
  const target = db.get<{ id: string; name: string }>(
    "SELECT id, canonical_name AS name FROM concept WHERE id = ? AND status = 'active'",
    targetId,
  )
  if (!target) throw new Error('目标主题不存在或已经被合并')

  const ids = [...new Set(memberIds)].filter((id) => id !== targetId)
  if (ids.length === 0) return { merged: 0 }

  return db.tx(() => {
    let merged = 0
    for (const id of ids) {
      const source = db.get<{ id: string; name: string }>(
        "SELECT id, canonical_name AS name FROM concept WHERE id = ? AND status = 'active'",
        id,
      )
      if (!source) continue

      // 1. 别名转移，并把旧主题名保留成别名，后续抽取还能认出来。
      db.run('UPDATE concept_alias SET concept_id = ? WHERE concept_id = ?', targetId, id)
      const aliasExists = db.get<{ id: string }>(
        'SELECT id FROM concept_alias WHERE concept_id = ? AND lower(alias) = lower(?) LIMIT 1',
        targetId,
        source.name,
      )
      if (!aliasExists) {
        db.run(
          `INSERT INTO concept_alias (id, concept_id, alias, lang, origin, confidence, created_at)
           VALUES (?, ?, ?, ?, 'manual', 1.0, ?)`,
          ulid(),
          targetId,
          source.name,
          hasCjk(source.name) ? 'zh' : null,
          Date.now(),
        )
      }

      // 2. 提及转移。
      db.run('UPDATE mention SET concept_id = ? WHERE concept_id = ?', targetId, id)

      // 3. 关系边转移；冲突的边和自环直接删掉。
      db.run(
        'UPDATE OR IGNORE edge SET src_concept_id = ? WHERE src_concept_id = ?',
        targetId,
        id,
      )
      db.run(
        'UPDATE OR IGNORE edge SET dst_concept_id = ? WHERE dst_concept_id = ?',
        targetId,
        id,
      )
      db.run('DELETE FROM edge WHERE src_concept_id = ? OR dst_concept_id = ?', id, id)
      db.run(
        'DELETE FROM edge WHERE src_concept_id = ? AND dst_concept_id = ?',
        targetId,
        targetId,
      )

      // 4. 矛盾记录归到新主题。
      db.run('UPDATE contradiction SET concept_id = ? WHERE concept_id = ?', targetId, id)

      // 5. 旧覆盖度删掉，旧概念标记为已合并。
      db.run('DELETE FROM concept_coverage WHERE concept_id = ?', id)
      db.run(
        "UPDATE concept SET status = 'merged', merged_into = ?, tier = 'peripheral' WHERE id = ?",
        targetId,
        id,
      )
      db.run(
        `INSERT INTO merge_log (id, action, from_concept, into_concept, reason, actor, created_at)
         VALUES (?, 'merge', ?, ?, ?, 'system', ?)`,
        ulid(),
        id,
        targetId,
        '相似主题合并',
        Date.now(),
      )
      merged++
    }

    if (merged > 0) recomputeCoverage(db, [targetId])
    return { merged }
  })
}
