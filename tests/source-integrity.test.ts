import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Db } from '../src/core/db/db.js'
import { deleteSource, replaceSource } from '../src/core/db/delete-source.js'
import { saveReadingState } from '../src/core/query/inbox.js'
import { mergeSources } from '../src/core/query/source-merge.js'

let db: Db

beforeEach(() => {
  db = new Db(':memory:')
  db.exec(`
    INSERT INTO source(id, uri, kind, fetched_at, content_hash, raw_path, created_at)
      VALUES ('a', 'paste://a', 'note', 1, 'ha', '', 1), ('b', 'paste://b', 'note', 1, 'hb', '', 1);
    INSERT INTO passage(id, source_id, seq, text, char_start, char_end, created_at)
      VALUES ('pa', 'a', 0, '甲', 0, 1, 1), ('pb', 'b', 0, '乙', 0, 1, 1);
    INSERT INTO discovery_run(id, trigger, created_at) VALUES ('run', 'manual', 1);
    INSERT INTO discovery_candidate(id, run_id, title, url, source_id, created_at)
      VALUES ('candidate', 'run', '甲', 'https://example.org/a', 'a', 1);
    INSERT INTO reading_state(source_id, passage_id, mode, updated_at) VALUES ('a', 'pa', 'zh', 1);
  `)
})

afterEach(() => db.close())

describe('来源关联完整性', () => {
  it.each(['删除', '合并'])('外键关闭时拒绝%s，保留全部关联', (action) => {
    db.exec('PRAGMA foreign_keys = OFF')
    const before = db.get('SELECT total_changes()')
    expect(() => {
      if (action === '删除') deleteSource(db, 'a')
      else mergeSources(db, 'b', 'a')
    }).toThrow()
    expect(db.get('SELECT total_changes()')).toEqual(before)
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('删除时清理阅读位置，保留发现记录并解除来源关联', () => {
    deleteSource(db, 'a')
    expect(db.all('SELECT * FROM reading_state')).toEqual([])
    expect(db.all('SELECT source_id FROM discovery_candidate')).toEqual([{ source_id: null }])
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('合并后阅读位置和发现记录仍指向原片段所在的来源', () => {
    mergeSources(db, 'b', 'a')
    expect(db.get('SELECT source_id FROM passage WHERE id = ?', 'pa')).toEqual({ source_id: 'b' })
    expect(db.all('SELECT source_id, passage_id FROM reading_state')).toEqual([
      { source_id: 'b', passage_id: 'pa' },
    ])
    expect(db.all('SELECT source_id FROM discovery_candidate')).toEqual([{ source_id: 'b' }])
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it.each(['pb', 'expired'])('忽略跨来源或已失效的片段 %s，保留有效位置', (id) => {
    const before = db.all('SELECT * FROM reading_state')
    saveReadingState(db, 'a', id, 'original')
    expect(db.all('SELECT * FROM reading_state')).toEqual(before)
  })

  it('忽略来源已删除后才送达的阅读位置', () => {
    deleteSource(db, 'b')
    const before = db.all('SELECT * FROM reading_state')
    saveReadingState(db, 'b', null, 'original')
    expect(db.all('SELECT * FROM reading_state')).toEqual(before)
  })
})

describe('重新抽取', () => {
  it('按相同片段迁移阅读位置、发现记录和判断，删除旧源前确认新源存在', () => {
    db.exec(
      "UPDATE passage SET text='甲' WHERE id='pb'; INSERT INTO judgment(id,source_id,text,written_at) VALUES('j','a','判断',1)",
    )
    expect(() => replaceSource(db, 'a', 'a')).toThrow()
    expect(() => replaceSource(db, 'a', 'gone')).toThrow()
    replaceSource(db, 'a', 'b')
    expect(db.get('SELECT source_id,passage_id FROM reading_state')).toEqual({
      source_id: 'b',
      passage_id: 'pb',
    })
    expect(db.get('SELECT source_id FROM discovery_candidate')?.source_id).toBe('b')
    expect(db.get('SELECT source_id FROM judgment')?.source_id).toBe('b')
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('迁移失败时回滚整批写入', () => {
    db.exec("INSERT INTO reading_state VALUES('b','pb','zh',2)")
    expect(() => replaceSource(db, 'a', 'b')).toThrow()
    expect(db.get('SELECT source_id FROM discovery_candidate')?.source_id).toBe('a')
    expect(db.all('SELECT id FROM source')).toHaveLength(2)
    expect(db.get("SELECT passage_id FROM reading_state WHERE source_id='a'")?.passage_id).toBe('pa')
  })
})

describe.each(['重新抽取', '合并'])('%s 时保留个人资料', (action) => {
  const move = () => (action === '合并' ? mergeSources(db, 'b', 'a') : replaceSource(db, 'a', 'b'))
  beforeEach(() => {
    db.exec(`
      INSERT INTO note VALUES('note','标题','原文 a 不替换','["a","b"]',NULL,1,1);
      INSERT INTO quote_anchor VALUES('note','a','甲','{"sourceId":"a","quote":"甲"}');
      INSERT INTO qa_thread VALUES('q','a','提问',1,1);
      INSERT INTO qa_message VALUES('m','q','assistant','a','[{"sourceId":"a","quote":"a"}]',NULL,1);
      INSERT INTO judgment(id,source_id,text,written_at) VALUES('j','a','我的看法',1);
      INSERT INTO reflection(source_id,due,support) VALUES('a',1,'支持证据');
      INSERT INTO reflection_link VALUES('a','a','support');
      INSERT INTO dossier VALUES('project','专题','','','','','["a","b"]',1,0);
      INSERT INTO writing_draft VALUES('kg.writeDraft:c,a:topic:a','{"sources":["a","c"],"draft":{"markdown":"a","claims":[{"sourceId":"a"}]}}',1);
      INSERT INTO revision(kind,target,payload,saved) SELECT 'draft',key,payload,1 FROM writing_draft;
    `)
  })
  it('笔记、专题、草稿历史、复习和研究记录都能找到新资料', () => {
    move()
    expect(db.get('SELECT source_ids,body FROM note')).toEqual({
      source_ids: '["b"]',
      body: '原文 a 不替换',
    })
    expect(db.get("SELECT source_id,json_extract(payload,'$.sourceId') ref FROM quote_anchor")).toEqual({
      source_id: 'b',
      ref: 'b',
    })
    expect(db.get('SELECT source_id FROM qa_thread')?.source_id).toBe('b')
    expect(db.get('SELECT citations FROM qa_message')?.citations).toBe('[{"sourceId":"b","quote":"a"}]')
    expect(db.get('SELECT source_id FROM judgment')?.source_id).toBe('b')
    expect(db.get('SELECT source_id,support FROM reflection')).toEqual({
      source_id: 'b',
      support: '支持证据',
    })
    expect(db.get('SELECT * FROM reflection_link')).toEqual({
      owner_id: 'b',
      source_id: 'b',
      role: 'support',
    })
    expect(db.get('SELECT ids FROM dossier')?.ids).toBe('["b"]')
    for (const row of [
      db.get('SELECT key,payload FROM writing_draft'),
      db.get('SELECT target AS key,payload FROM revision'),
    ]) {
      expect(row?.key).toBe('kg.writeDraft:b,c:topic:a')
      expect(JSON.parse(String(row?.payload))).toEqual({
        sources: ['b', 'c'],
        draft: { markdown: 'a', claims: [{ sourceId: 'b' }] },
      })
    }
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('目标已有独立草稿时不覆盖任何一份', () => {
    db.run("INSERT INTO writing_draft VALUES('kg.writeDraft:b,c:topic:a','{}',1)")
    expect(move).toThrow(/草稿/)
    expect(db.all('SELECT * FROM writing_draft')).toHaveLength(2)
    expect(db.get('SELECT source_id FROM reflection')?.source_id).toBe('a')
    expect(db.get("SELECT source_id FROM passage WHERE id='pa'")?.source_id).toBe('a')
  })
})
