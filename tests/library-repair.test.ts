import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openDb, type Db } from '../src/core/db/db.js'
import { createBackup, inspectBackup, restoreBackup, maintainLibrary } from '../src/main/backup.js'

let home: string, db: Db
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'loci-maintenance-'))
  fs.mkdirSync(path.join(home, 'raw'))
  fs.writeFileSync(path.join(home, 'raw/test.md'), '原文')
  db = openDb(path.join(home, 'kg.db'))
  db.exec(`
    INSERT INTO source(id,uri,kind,fetched_at,content_hash,raw_path,created_at)
      VALUES('live','paste://live','note',1,'abc','',1);
    INSERT INTO discovery_run(id,trigger,created_at) VALUES('run','manual',1);
    PRAGMA foreign_keys=OFF;
    INSERT INTO discovery_candidate(id,run_id,title,url,source_id,created_at)
      VALUES('d','run','推荐','https://example.org','lost',1);
    INSERT INTO reading_state VALUES('lost','lost-p','zh',2),('live','lost-p','zh',3);
    INSERT INTO claim(id,passage_id,run_id,quote,quote_start,quote_end,text,kind,fingerprint,embedding,created_at)
      VALUES('orphan','lost-p','lost-run','原文',0,2,'观点','fact','fp',x'00ff01',1);
    PRAGMA foreign_keys=ON;
  `)
})
afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  fs.rmSync(home, { recursive: true, force: true })
})

const broken = () => db.all('PRAGMA foreign_key_check').length
const archives = () =>
  db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE name GLOB 'loci_archive_*'")

it('修复前快照包含异常库和原文，保留可用的阅读偏好与完整归档，重复检查不再备份', async () => {
  expect(broken()).toBe(6)
  const [result, concurrent] = await Promise.all([maintainLibrary(db, home), maintainLibrary(db, home)])
  expect(result).toMatchObject({ status: 'repaired', broken: 6, archivedClaims: 1 })
  expect(result).toEqual(concurrent)
  expect(broken()).toBe(0)
  const backup = await inspectBackup(result.backup!)
  expect(await backup.zip.file('raw/test.md')!.async('string')).toBe('原文')
  const file = path.join(home, 'before.db')
  fs.writeFileSync(file, backup.bytes)
  const original = new DatabaseSync(file, { readOnly: true })
  try {
    expect(original.prepare('PRAGMA foreign_key_check').all()).toHaveLength(6)
    for (const table of ['reading_state', 'claim', 'discovery_candidate']) {
      const archive = archives().find((a) => a.name.endsWith('_' + table))!.name
      expect(db.all(`SELECT * FROM ${archive} ORDER BY orig_rowid`)).toEqual(
        original.prepare(`SELECT rowid AS orig_rowid,* FROM ${table} ORDER BY rowid`).all(),
      )
    }
  } finally {
    original.close()
  }
  expect(db.all('SELECT * FROM reading_state')).toEqual([
    { source_id: 'live', passage_id: null, mode: 'zh', updated_at: 3 },
  ])
  expect(db.get('SELECT source_id,title FROM discovery_candidate')).toEqual({
    source_id: null,
    title: '推荐',
  })
  expect((await maintainLibrary(db, home)).status).toBe('healthy')
  expect(fs.readdirSync(path.dirname(result.backup!))).toHaveLength(1)
  db = (await restoreBackup(db, home, result.backup!, backup.digest)).db
  expect(broken()).toBe(0)
  expect(archives().length).toBeGreaterThanOrEqual(3)
})

it('普通备份不会把异常关联当成健康数据交付', async () => {
  const output = path.join(home, 'regular.zip')
  await createBackup(db, home, output)
  expect(broken()).toBe(0)
  expect((await inspectBackup(output)).manifest.sources).toBe(1)
})

it('备份目录不可写时不做任何修复', async () => {
  fs.writeFileSync(path.join(home, 'repair-backups'), 'occupied')
  expect(await maintainLibrary(db, home)).toMatchObject({
    status: 'blocked',
    error: expect.stringContaining('备份'),
  })
  expect(broken()).toBe(6)
  expect(archives()).toEqual([])
})

it.each([
  'INSERT INTO writing_draft VALUES(\'draft\',\'{"claimIds":["orphan"]}\',1)',
  "INSERT INTO mention(id,claim_id,surface,created_at) VALUES('m','orphan','名称',1)",
  "PRAGMA foreign_keys=OFF; UPDATE discovery_candidate SET run_id='unknown'; PRAGMA foreign_keys=ON",
  "CREATE TRIGGER unexpected AFTER DELETE ON claim BEGIN SELECT RAISE(ABORT, 'fail'); END",
])('有引用、未知关系或写入失败则保留原库和快照 %s', async (sql) => {
  db.exec(sql)
  const count = broken()
  const result = await maintainLibrary(db, home)
  expect(result.status).toBe('blocked')
  expect(fs.existsSync(result.backup!)).toBe(true)
  expect(broken()).toBe(count)
  expect(archives()).toEqual([])
  expect(db.get('SELECT source_id FROM discovery_candidate')?.source_id).toBe('lost')
  await expect(restoreBackup(db, home, result.backup!)).rejects.toThrow()
  expect(broken()).toBe(count)
})

it('打包期间有新的写入，放弃本次修复', async () => {
  const task = maintainLibrary(db, home)
  db.run("UPDATE source SET title='并发写入'")
  expect((await task).status).toBe('blocked')
  expect(broken()).toBe(6)
  expect(archives()).toEqual([])
  expect(db.get('SELECT title FROM source')?.title).toBe('并发写入')
})

it('仅丢失抽取批次的知识点仍有可用原文，不能自动归档', async () => {
  db.exec(`INSERT INTO passage(id,source_id,seq,text,char_start,char_end,created_at)
            VALUES('lost-p','live',0,'原文',0,2,1);
           DELETE FROM reading_state`)
  const report = await maintainLibrary(db, home)
  expect(report.status).toBe('blocked')
  expect(db.get("SELECT text FROM claim WHERE id='orphan'")?.text).toBe('观点')
  expect(archives()).toEqual([])
})

it('备份后修复中断，归档和变更一起回滚', async () => {
  const run = db.run.bind(db)
  vi.spyOn(db, 'run').mockImplementation((sql, ...params) => {
    if (sql.startsWith('DELETE FROM claim WHERE rowid')) throw new Error('模拟写入失败')
    return run(sql, ...params)
  })
  expect((await maintainLibrary(db, home)).status).toBe('blocked')
  expect(archives()).toEqual([])
  expect(broken()).toBe(6)
  expect(db.all('SELECT * FROM reading_state')).toHaveLength(2)
  expect(db.get('SELECT source_id FROM discovery_candidate')?.source_id).toBe('lost')
})

it('Electron 内置 SQLite 能修复全文索引、还原快照并校验关联', () => {
  const electron = createRequire(import.meta.url)('electron') as string
  // 冷启动与建库也计入子进程超时。在本用例目录内建子库，中途退出时由 afterEach 兜底清理。
  const output = execFileSync(electron, ['--import', 'tsx', 'tests/repair-electron.mts'], {
    env: { ...process.env, KG_HOME: home, KG_FTS_TEST_PARENT: home, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 60000,
    encoding: 'utf8',
  })
  expect(output).toContain('REPAIR_INTEGRITY_OK')
}, 65000)

it('同一份异常库重复检查，不能覆盖上次已验证的快照', async () => {
  db.run("INSERT INTO mention(id,claim_id,surface,created_at) VALUES('m','orphan','名称',1)")
  const first = await maintainLibrary(db, home)
  const zip = fs.readFileSync(first.backup!)
  const second = await maintainLibrary(db, home)
  expect(second.backup).toBe(first.backup)
  expect(fs.readFileSync(first.backup!).equals(zip)).toBe(true)
})

it('不允许未知级联关系随阅读位置一起丢失', async () => {
  db.exec(`CREATE TABLE saved_marker(source_id TEXT REFERENCES reading_state(source_id) ON DELETE CASCADE);
           INSERT INTO saved_marker VALUES('lost')`)
  expect((await maintainLibrary(db, home)).status).toBe('blocked')
  expect(db.get('SELECT * FROM saved_marker')?.source_id).toBe('lost')
})

it('旧的历史草稿里嵌套的证据不能误归档', async () => {
  const history = JSON.stringify({ draft: JSON.stringify({ claimIds: ['orphan'] }) })
  db.run("INSERT INTO revision(kind,target,payload,saved) VALUES('draft','abc',?,1)", history)
  expect((await maintainLibrary(db, home)).status).toBe('blocked')
  expect(broken()).toBe(6)
})

it('旧版表结构升级前的快照仍包含原表和关联，备份写入失败时不升级', async () => {
  db.exec(`DROP TABLE knowledge_unit_claim; DROP TABLE knowledge_unit;
           CREATE TABLE knowledge_unit(id TEXT PRIMARY KEY, legacy_text TEXT);
           INSERT INTO knowledge_unit VALUES('u','早期版本内容')`)
  db.close()
  const file = path.join(home, 'kg.db')
  db = openDb(file, { deferUpgrade: true })
  const folder = path.join(home, 'repair-backups')
  fs.writeFileSync(folder, 'occupied')
  expect((await maintainLibrary(db, home)).status).toBe('blocked')
  expect(db.get('SELECT legacy_text FROM knowledge_unit')?.legacy_text).toBe('早期版本内容')
  fs.unlinkSync(folder)
  const report = await maintainLibrary(db, home)
  expect(report.status).toBe('repaired')
  const snapshot = await inspectBackup(report.backup!)
  fs.writeFileSync(path.join(home, 'legacy.db'), snapshot.bytes)
  const legacy = new DatabaseSync(path.join(home, 'legacy.db'), { readOnly: true })
  try {
    expect(legacy.prepare('SELECT legacy_text FROM knowledge_unit').get()?.legacy_text).toBe(
      '早期版本内容',
    )
    expect(legacy.prepare('PRAGMA foreign_key_check').all()).toHaveLength(6)
  } finally {
    legacy.close()
  }
  expect(db.get("SELECT 1 FROM pragma_table_info('knowledge_unit') WHERE name='topic_id'")).toBeTruthy()
  expect(broken()).toBe(0)
})
