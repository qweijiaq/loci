// 用应用内置的 SQLite 检验 FTS5。开发机的 Node 构建可能未开启 FTS5。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openDb } from '../src/core/db/db.js'
import { inspectBackup, maintainLibrary, restoreBackup } from '../src/main/backup.js'

const home = fs.mkdtempSync(path.join(process.env.KG_FTS_TEST_PARENT || os.tmpdir(), 'loci-fts-'))
const file = path.join(home, 'kg.db')
const start = performance.now()
const stage = (name: string) => console.log(name, Math.round(performance.now() - start), 'ms')
let db: ReturnType<typeof openDb> | undefined
try {
  db = openDb(file)
  stage('INITIALIZED')
  assert(db.ftsAvailable)
  db.exec(`
    INSERT INTO source(id,uri,kind,fetched_at,content_hash,raw_path,created_at)
      VALUES('s','paste://s','note',1,'example','',1);
    INSERT INTO passage(id,source_id,seq,text,search_text,char_start,char_end,created_at)
      VALUES('p','s',0,'coffee','coffee',0,6,1);
    DROP TRIGGER passage_au;
    UPDATE passage SET search_text='tea';
  `)
  db.close()
  db = openDb(file, { deferUpgrade: true })
  const first = await maintainLibrary(db, home)
  assert.equal(first.status, 'repaired', first.error)
  assert.equal(first.indexes, 1)
  stage('FTS_REBUILT')
  const preview = await inspectBackup(first.backup!)
  assert(preview.manifest.needsRepair)
  const exists = (term: string) => !!db?.get('SELECT 1 FROM passage_fts WHERE passage_fts MATCH ?', term)
  assert(!exists('coffee') && exists('tea'))
  db.run("UPDATE passage SET search_text='espresso'")
  assert(!exists('tea') && exists('espresso'))
  db = (await restoreBackup(db, home, first.backup!, preview.digest)).db
  assert(!exists('coffee') && exists('tea'))
  assert.equal((await maintainLibrary(db, home)).status, 'healthy')
  stage('RESTORED')
  // 模拟曾经禁用外键的旧库，并确认预写日志里的新数据也进入快照。
  db.exec(`PRAGMA foreign_keys=OFF;
    INSERT INTO claim(id,passage_id,run_id,quote,quote_start,quote_end,text,search_text,kind,fingerprint,created_at)
      VALUES('orphan','gone','gone','quote',0,5,'fact','fact','fact','fp',1);
    PRAGMA foreign_keys=ON;`)
  const second = await maintainLibrary(db, home)
  assert.equal(second.archivedClaims, 1, second.error)
  assert.equal(second.broken, 2)
  assert((await inspectBackup(second.backup!)).manifest.needsRepair)
  assert.equal(db.get('SELECT count(*) n FROM claim_fts')?.n, 0)
  assert(db.get("SELECT 1 FROM sqlite_master WHERE name GLOB 'loci_archive_*_claim_fts'"))
  assert.equal(db.get('PRAGMA integrity_check')?.integrity_check, 'ok')
  assert.equal(db.all('PRAGMA foreign_key_check').length, 0)
  stage('REPAIR_INTEGRITY_OK')
} finally {
  try { db?.close() }
  finally { fs.rmSync(home, { recursive: true, force: true }) }
}
