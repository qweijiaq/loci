import { afterEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'

describe('schema v2: source status, digest, qa history and notes', () => {
  let db: Db | null = null

  afterEach(() => {
    db?.close()
    db = null
  })

  it('adds status, digest and reading columns to source', () => {
    db = openDb(':memory:')
    const columns = db
      .all<{ name: string }>('PRAGMA table_info(source)')
      .map((row) => row.name)

    expect(columns).toContain('status')
    expect(columns).toContain('status_error')
    expect(columns).toContain('digest')
    expect(columns).toContain('digest_model')
    expect(columns).toContain('digest_version')
    expect(columns).toContain('processed_at')
    expect(columns).toContain('opened_at')
  })

  it('creates qa_thread, qa_message and note tables', () => {
    db = openDb(':memory:')
    const names = db
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .map((row) => row.name)

    expect(names).toContain('qa_thread')
    expect(names).toContain('qa_message')
    expect(names).toContain('note')
  })

  it('defaults new sources to status raw with no digest', () => {
    db = openDb(':memory:')
    const now = Date.now()
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at)
       VALUES ('s1', 'paste://1', 'text', 't', ?, 'h1', '/tmp/x', ?)`,
      now,
      now,
    )

    const row = db.get<{ status: string; digest: string | null; processed_at: number | null }>(
      'SELECT status, digest, processed_at FROM source WHERE id = ?',
      's1',
    )

    expect(row?.status).toBe('raw')
    expect(row?.digest).toBeNull()
    expect(row?.processed_at).toBeNull()
  })

  it('cascades messages when a thread is deleted and nulls thread source on source delete', () => {
    db = openDb(':memory:')
    const now = Date.now()
    db.run(
      `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at)
       VALUES ('s1', 'paste://1', 'text', 't', ?, 'h1', '/tmp/x', ?)`,
      now,
      now,
    )
    db.run(
      `INSERT INTO qa_thread (id, source_id, title, created_at, updated_at)
       VALUES ('t1', 's1', 'thread', ?, ?)`,
      now,
      now,
    )
    db.run(
      `INSERT INTO qa_message (id, thread_id, role, content, created_at)
       VALUES ('m1', 't1', 'user', 'hi', ?)`,
      now,
    )

    db.run('DELETE FROM source WHERE id = ?', 's1')
    expect(db.get<{ source_id: string | null }>('SELECT source_id FROM qa_thread')?.source_id).toBeNull()
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM qa_message')?.n).toBe(1)

    db.run('DELETE FROM qa_thread WHERE id = ?', 't1')
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM qa_message')?.n).toBe(0)
  })

  it('rejects unknown qa_message roles', () => {
    db = openDb(':memory:')
    const now = Date.now()
    db.run(
      `INSERT INTO qa_thread (id, source_id, title, created_at, updated_at)
       VALUES ('t1', NULL, 'thread', ?, ?)`,
      now,
      now,
    )

    expect(() =>
      db!.run(
        `INSERT INTO qa_message (id, thread_id, role, content, created_at)
         VALUES ('m1', 't1', 'system', 'hi', ?)`,
        now,
      ),
    ).toThrow()
  })
})
