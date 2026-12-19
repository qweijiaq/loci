import type { Db } from './db.js'

/** 仅改结构化来源标识。正文、摘录、自由文本和草稿标题即使含有原 ID 也要原样保留。 */
export function moveSourceLinks(db: Db, previous: string, next: string): void {
  const swap = (id: unknown) => (id === previous ? next : id)
  const list = (ids: unknown[]) => [...new Set(ids.map(swap))]
  function draftKey(key: string) {
    const match = /^kg\.writeDraft:([^:]+)(.*)$/.exec(key)
    if (!match || match[1] === 'brief') return key
    const ids = match[1]!.split(',')
    if (!ids.includes(previous)) return key
    return `kg.writeDraft:${list(ids).sort().join(',')}${match[2]}`
  }
  const remap = (text: string, rootList = false) =>
    JSON.stringify(
      JSON.parse(text, (key, value) => {
        if (key === 'sourceId') return swap(value)
        if (
          Array.isArray(value) &&
          ((rootList && !key) || ['sources', 'sourceIds', 'ids'].includes(key))
        )
          return list(value)
        if (key === 'links' && value && typeof value === 'object' && Object.hasOwn(value, previous)) {
          if (Object.hasOwn(value, next) && value[previous] !== value[next])
            throw new Error('复习证据的立场冲突，已保留两份资料')
          value[next] = value[previous]
          delete value[previous]
        }
        return value
      }),
    )

  // 外键无法涵盖用户保存的 JSON，也不会自动改变草稿的组合键。
  const token = JSON.stringify(previous)
  for (const [table, column] of [
    ['note', 'source_ids'],
    ['dossier', 'ids'],
    ['quote_anchor', 'payload'],
    ['qa_message', 'citations'],
    ['revision', 'payload'],
  ]) {
    const rows = db.all<{ rid: number; value: string }>(
      `SELECT rowid AS rid, ${column} AS value FROM ${table} WHERE instr(${column}, ?)`,
      token,
    )
    for (const row of rows) {
      const value = remap(row.value, table === 'note' || table === 'dossier')
      if (value !== row.value) db.run(`UPDATE ${table} SET ${column}=? WHERE rowid=?`, value, row.rid)
    }
  }

  for (const row of db.all<{ key: string; payload: string }>(
    'SELECT key,payload FROM writing_draft WHERE instr(key,?) OR instr(payload,?)',
    previous,
    token,
  )) {
    const key = draftKey(row.key)
    if (key !== row.key && db.get('SELECT 1 FROM writing_draft WHERE key=?', key))
      throw new Error('两份资料各有一篇关联草稿，已停止操作并保留两份草稿')
    db.run('UPDATE writing_draft SET key=?,payload=? WHERE key=?', key, remap(row.payload), row.key)
    if (key !== row.key)
      db.run("UPDATE revision SET target=? WHERE kind='draft' AND target=?", key, row.key)
  }

  // 先建立目标复习记录、再迁移连线，防止删除来源时级联删除证据。
  if (
    db.get(
      `SELECT count(*) FROM reflection WHERE source_id IN (?,?) HAVING count(*)=2`,
      previous,
      next,
    ) ||
    db.get(
      `SELECT count(*) FROM judgment WHERE source_id IN (?,?) AND superseded_by IS NULL
        AND cleared_at IS NULL HAVING count(DISTINCT source_id)=2`,
      previous,
      next,
    )
  )
    throw new Error('两份资料都有独立的判断或复习记录，已保留原资料')
  db.run(
    `INSERT INTO reflection(source_id,due,level,confidence,support,opposition,reviewed)
    SELECT ?,due,level,confidence,support,opposition,reviewed FROM reflection WHERE source_id=?`,
    next,
    previous,
  )
  db.run('UPDATE reflection_link SET owner_id=? WHERE owner_id=?', next, previous)
  db.run("UPDATE revision SET target=? WHERE kind='review' AND target=?", next, previous)
  for (const table of [
    'judgment',
    'qa_thread',
    'quote_anchor',
    'reflection_link',
    'discovery_candidate',
    'model_meter',
  ])
    db.run(`UPDATE ${table} SET source_id=? WHERE source_id=?`, next, previous)
  db.run(
    "UPDATE system_member SET member_id=? WHERE member_type='source' AND member_id=?",
    next,
    previous,
  )
  db.run('UPDATE system SET synthesis_source_id=? WHERE synthesis_source_id=?', next, previous)
  db.run(
    `INSERT INTO source_ancestor(source_id,ancestor_source_id,depth)
      SELECT CASE WHEN source_id=? THEN ? ELSE source_id END,
             CASE WHEN ancestor_source_id=? THEN ? ELSE ancestor_source_id END,depth
      FROM source_ancestor WHERE (source_id=? OR ancestor_source_id=?)
      AND source_id<>? AND ancestor_source_id<>?
      ON CONFLICT(source_id,ancestor_source_id) DO UPDATE SET depth=min(depth,excluded.depth)`,
    previous,
    next,
    previous,
    next,
    previous,
    previous,
    next,
    next,
  )
}
