import { agenda } from '../src/core/desk.js'
import { exportLibraryMarkdown, importMarkdownNotes } from '../src/main/library-export.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import JSZip from 'jszip'
import { openDb, type Db } from '../src/core/db/db.js'
import { saveNote, updateNote, deleteNote } from '../src/core/query/threads.js'
import { searchPage } from '../src/core/query/inbox.js'
import {
  saveReview,
  saveProject,
  desk,
  anchors,
  saveAnchor,
  recordUsage,
  setBudget,
  getDraft,
  putDraft,
  revisions,
} from '../src/core/desk.js'
import { readTasks, storeTask, failTask, failureKind } from '../src/core/tasks.js'
import { createBackup, inspectBackup, libraryHealth, restoreBackup } from '../src/main/backup.js'

let db: Db, home: string, file: string
const key = 'kg.writeDraft:s'
const draft = (text: string) =>
  JSON.stringify({ version: 1, topic: '研究', draft: { markdown: text, claims: [] } })
const job = { id: 't', label: '资料', input: { kind: 'text' as const, text: '原文' } }
const sourceSql = `INSERT INTO source(id,uri,kind,title,fetched_at,content_hash,raw_path,status,created_at)
VALUES(?,?,'markdown',?,?,?,'','ready',?)`
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'loci-check-'))
  file = path.join(home, 'kg.db')
  db = openDb(file)
  db.run(sourceSql, 's', 'paste://s', '原文', 1, 'h', 1)
})
afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('本地资料库', () => {
  it('短时间内载入草稿历史版本，仍然能够找回被替换的内容', () => {
    putDraft(db, { key, value: draft('甲') })
    putDraft(db, { key, value: draft('乙') })
    putDraft(db, { key, value: draft('甲'), checkpoint: true })
    expect(revisions(db, { kind: 'draft', key })[0]?.payload).toBe(draft('乙'))
  })
  it('Markdown 分文件导出后可以还原标题和正文，不重复导入', async () => {
    const id = saveNote(db, { title: '测试标题', body: '第一段\n\n## 引用\n\n> 一句话' })
    const { dir } = await exportLibraryMarkdown(db, home)
    const name = fs.readdirSync(path.join(dir, 'notes'))[0]!
    const body = fs.readFileSync(path.join(dir, 'notes', name), 'utf8')
    deleteNote(db, id)
    expect(
      importMarkdownNotes(db, [
        { name, body },
        { name, body },
      ]),
    ).toBe(1)
    expect(db.get('SELECT title,body FROM note')).toMatchObject({
      title: '测试标题',
      body: '第一段\n\n## 引用\n\n> 一句话',
    })
  })
  it('多处搜索命中与分词降级分页一致', () => {
    for (let i = 0; i < 3; i++)
      db.run(
        "INSERT INTO passage(id,source_id,seq,text,search_text,char_start,char_end,created_at) VALUES(?,'s',?,'复习练习','复习 练习',0,4,0)",
        'p' + i,
        i,
      )
    expect(searchPage(db, { query: '复习' }).items[0]?.matches).toHaveLength(3)
    expect(searchPage(db, { query: '复' }).items).toHaveLength(1)
    expect(searchPage(db, { query: '复习', offset: 1 }).items).toHaveLength(0)
  })
  it('复习关联证据持久化，今日推荐不超过三条', () => {
    for (let i = 0; i < 4; i++) {
      db.run(sourceSql, 'a' + i, 'paste://a' + i, '复习', 1, 'a' + i, 1)
      db.run('INSERT INTO reflection(source_id,due) VALUES(?,0)', 'a' + i)
    }
    expect(agenda(db).count).toBe(3)
    const list = desk(db).reviews
    for (const row of list.slice(0, 3))
      saveReview(db, { row: { ...row, links: { s: 'support' } }, action: 'again' })
    expect(agenda(db).count).toBe(0)
    expect(desk(db).reviews.find((r) => r.sourceId === 'a0')?.links).toEqual({ s: 'support' })
  })
  it('打开旧库自动增加新表，保留旧数据，重复启动可用', () => {
    db.exec(
      'DROP TABLE reflection; DROP TABLE capture_task; DROP TABLE writing_draft; DROP TABLE model_meter; DROP TABLE dossier; DROP TRIGGER note_history; DROP TRIGGER note_history_delete; DROP TABLE revision',
    )
    db.close()
    db = openDb(file)
    expect(desk(db).drafts).toEqual([])
    expect(searchPage(db, {}).items[0]?.title).toBe('原文')
  })
  it('采集跨进程保留，网络只重试两次，权限失败直接保留', () => {
    storeTask(db, job)
    expect(failTask(db, 't', '连接超时', 0)).toBe(true)
    db.close()
    db = openDb(file)
    expect(readTasks(db)[0]).toMatchObject({ ...job, attempts: 1 })
    expect(failTask(db, 't', 'network', 1)).toBe(true)
    expect(failTask(db, 't', 'ECONNRESET', 2)).toBe(false)
    expect(readTasks(db)[0]?.error).toBe('ECONNRESET')
    expect(failTask(db, 't', '401', 0)).toBe(false)
    expect(failureKind('ENOENT')).toBe('文件不可用')
  })
  it('笔记修订可查，删除时清理历史与摘录', () => {
    const noteId = saveNote(db, { title: '笔记', body: '第一版', sourceIds: ['s'] })
    saveAnchor(db, {
      noteId,
      sourceId: 's',
      passage: 'p',
      offset: 1,
      quote: '文字',
      before: '',
      after: '',
      block: 1,
    })
    expect(anchors(db, 's')).toHaveLength(1)
    updateNote(db, noteId, { body: '第二版' })
    const read = () => revisions(db, { kind: 'note', key: noteId })
    expect(JSON.parse(read()[0]!.payload).body).toBe('第一版')
    deleteNote(db, noteId)
    expect(read()).toHaveLength(0)
    expect(anchors(db, 's')).toHaveLength(0)
  })
  it('复习同时写入判断，记得、遗忘与暂停采用不同计划', () => {
    db.run("INSERT INTO reflection(source_id,due) VALUES('s',0)")
    const current = () => desk(db).reviews[0]!
    const now = Date.now()
    saveReview(
      db,
      { row: { ...current(), text: '学习', confidence: 1, support: '证据' }, action: 'remember' },
      now,
    )
    expect(current()).toMatchObject({ text: '学习', level: 1, due: now + 3 * 86400000 })
    saveReview(db, { row: { ...current(), text: '复盘' }, action: 'again' }, now)
    expect(current()).toMatchObject({ level: 0, due: now + 86400000 })
    expect(JSON.parse(revisions(db, { kind: 'review', key: 's' })[0]!.payload).support).toBe('证据')
    saveReview(db, { row: current(), action: 'archive' })
    expect(current().due).toBe(Number.MAX_SAFE_INTEGER)
  })
  it('专题去重、归档并保留结论版本', () => {
    const p = {
      title: '知识',
      goal: '阅读',
      conclusion: '初稿',
      questions: '',
      disputes: '',
      ids: ['s', 's'],
      archived: 0,
      id: '',
      updated: 0,
    }
    const id = saveProject(db, p)
    saveProject(db, { ...p, id, conclusion: '修改', archived: 1 })
    expect(desk(db).dossiers[0]).toMatchObject({ archived: 1, ids: ['s'] })
    expect(JSON.parse(revisions(db, { kind: 'project', key: id })[0]!.payload).conclusion).toBe('初稿')
  })
  it('用量按模型计数，缓存和缺失 token 独立统计', () => {
    recordUsage(db, '模型', 'report', { inputTokens: 234, outputTokens: 54 }, 's')
    recordUsage(db, '模型', 'report', undefined, 's', true)
    recordUsage(db, '模型', '写作')
    setBudget(db, { monthly: 5, prices: { 模型: { input: 1, output: 2 } } })
    const current = desk(db)
    expect(current.month[0]).toMatchObject({ calls: 2, hits: 1, missing: 1, input: 234, output: 54 })
    expect(current.today).toEqual(current.month)
    expect(current.reports[0]).toMatchObject({ hits: 1, calls: 1, title: '原文' })
    expect(current.budget.monthly).toBe(5)
    expect(() => setBudget(db, { monthly: -1, prices: {} })).toThrow()
  })
  it('备份可预览并恢复版本与原件，队列不随备份迁移', async () => {
    fs.mkdirSync(path.join(home, 'raw'))
    fs.writeFileSync(path.join(home, 'raw', 'a.txt'), '原件')
    storeTask(db, job)
    putDraft(db, { key, value: draft('1') })
    putDraft(db, { key, value: draft('2') })
    const zip = path.join(home, 'archive.zip')
    await createBackup(db, home, zip)
    const preview = await inspectBackup(zip)
    expect(preview.manifest).toMatchObject({ drafts: 1, sources: 1, rawFiles: 1 })
    putDraft(db, { key, value: null })
    await expect(restoreBackup(db, home, zip, 'different')).rejects.toThrow('已变更')
    expect(getDraft(db, key)).toBeNull()
    db = (await restoreBackup(db, home, zip, preview.digest)).db
    expect(getDraft(db, key)).toBe(draft('2'))
    expect(revisions(db, { kind: 'draft', key })[0]?.payload).toBe(draft('1'))
    expect(libraryHealth(db)).toMatchObject({ tasks: 0, broken: 0, missing: 0 })
    expect(fs.readFileSync(path.join(home, 'raw', 'a.txt'), 'utf8')).toBe('原件')
  })
  it('中途替换失败时重新绑定原库', async () => {
    const zip = path.join(home, 'archive.zip')
    await createBackup(db, home, zip)
    putDraft(db, { key, value: draft('保留') })
    const move = fs.renameSync
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b) === path.join(home, 'raw') && String(a).includes('.restore-'))
        throw new Error('换库失败')
      move(a, b)
    })
    await expect(
      restoreBackup(db, home, zip, undefined, (previous) => {
        db = previous
      }),
    ).rejects.toThrow('换库失败')
    expect(getDraft(db, key)).toBe(draft('保留'))
  })
  it('损坏的原件拒绝恢复', async () => {
    const zip = path.join(home, 'archive.zip')
    await createBackup(db, home, zip)
    const file = await JSZip.loadAsync(fs.readFileSync(zip))
    const token = 'abc-source-bytes-123'
    file.file('raw/source', token)
    const bytes = await file.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
    bytes[bytes.indexOf(token)] = 0
    fs.writeFileSync(zip, bytes)
    await expect(inspectBackup(zip)).rejects.toThrow(/CRC/)
  })
  it('一万条资料先筛选再分页，首尾命中均可打开，顺序稳定', () => {
    db.tx(() => {
      const add = db.raw.prepare(sourceSql)
      const passage = db.raw.prepare(
        'INSERT INTO passage(id,source_id,seq,text,search_text,char_start,char_end,created_at) VALUES(?,?,0,?,?,0,5,1)',
      )
      for (let i = 0; i < 10000; i++) {
        const id = 's' + i
        add.run(id, (i < 251 ? 'yes' : 'no') + '://' + i, '文献' + i, i, 'h' + i, 1)
        passage.run('p' + i, id, '学习原文', '学习 原文')
      }
    })
    const query = { origin: 'yes:', kind: 'markdown', status: 'ready', query: '学习', limit: 100 }
    const start = performance.now()
    const pages = [0, 100, 200].map((offset) => searchPage(db, { ...query, offset }))
    console.log('10000 sources / 3 pages (ms)', Math.round(performance.now() - start))
    expect(pages.map((p) => p.total)).toEqual([251, 251, 251])
    expect(new Set(pages.flatMap((p) => p.items.map((r) => r.id))).size).toBe(251)
    expect(pages[2]!.items.at(-1)?.matchPassageId).toBe('p0')
  }, 20000)
})
