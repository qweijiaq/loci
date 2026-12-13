import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDb, type Db } from '../src/core/db/db.js'
import { deleteSource } from '../src/core/db/delete-source.js'
import { ask, type AskContext } from '../src/core/query/ask.js'
import {
  appendMessage,
  createThread,
  deleteThread,
  getThread,
  listNotes,
  listThreads,
  saveNote,
  updateNote,
  deleteNote,
  searchNotes,
  searchThreads,
} from '../src/core/query/threads.js'
import type { ClaimEvidence } from '../src/shared/models.js'

let db: Db

beforeEach(() => {
  db = openDb(':memory:')
})

afterEach(() => {
  db.close()
})

function addSource(id: string, title = id): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at)
     VALUES (?, ?, 'text', ?, ?, ?, ?, ?)`,
    id,
    `paste://${id}`,
    title,
    now,
    `hash-${id}`,
    `/tmp/${id}`,
    now,
  )
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function addClaim(sourceId: string, claimId: string, text: string): void {
  const now = Date.now()
  db.run(
    `INSERT OR IGNORE INTO extraction_run
       (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
     VALUES (?, ?, 'extract', 'mock', 'rules', 'v1', '0.1', ?)`,
    `run-${sourceId}`,
    sourceId,
    now,
  )
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end,
                          section_path, created_at)
     VALUES (?, ?, 0, ?, ?, 0, ?, '[]', ?)`,
    `p-${claimId}`,
    sourceId,
    text,
    text,
    text.length,
    now,
  )
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text,
                        search_text, kind, confidence, salience, fingerprint, created_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'fact', 0.9, 0.9, ?, ?)`,
    claimId,
    `p-${claimId}`,
    `run-${sourceId}`,
    text,
    text.length,
    text,
    text,
    `fp-${claimId}`,
    now,
  )
}

function demoContext(): AskContext {
  return {
    db,
    runtime: { connections: [] },
    fastModel: 'mock:fast',
    strongModel: 'mock:strong',
    demoMode: true,
  }
}

function sampleCitation(): ClaimEvidence {
  return {
    claimId: 'claim-1',
    text: '自注意力机制需要位置编码来区分顺序。',
    quote: '自注意力机制需要位置编码。',
    kind: 'fact',
    confidence: 0.9,
    sourceId: 's1',
    sourceTitle: '注意力笔记',
    sourceUri: 'paste://s1',
    passageId: 'p1',
    passageText: '自注意力机制需要位置编码来区分顺序。',
    evidence: [{ quote: '自注意力机制需要位置编码。', quoteStart: 0, passageId: 'p1' }],
    quoteStart: 0,
    quoteEnd: 14,
    startMs: null,
    endMs: null,
    page: null,
    corroborationCount: 0,
  }
}

describe('qa threads', () => {
  it('creates a thread and appends user/assistant messages in order', () => {
    const threadId = createThread(db, { title: '位置编码为什么重要' })
    const first = appendMessage(db, threadId, { role: 'user', content: '为什么需要位置编码？' })
    const second = appendMessage(db, threadId, {
      role: 'assistant',
      content: '因为自注意力本身没有顺序概念。',
      citations: [sampleCitation()],
      model: 'mock:strong',
    })

    const thread = getThread(db, threadId)
    expect(thread).not.toBeNull()
    expect(thread?.thread.id).toBe(threadId)
    expect(thread?.thread.title).toBe('位置编码为什么重要')
    expect(thread?.thread.sourceId).toBeNull()
    expect(thread?.thread.messageCount).toBe(2)
    expect(thread?.messages.map((message) => message.id)).toEqual([first, second])
    expect(thread?.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(thread?.messages[0]?.content).toBe('为什么需要位置编码？')
    expect(thread?.messages[0]?.model).toBeNull()
    expect(thread?.messages[1]?.model).toBe('mock:strong')
    expect(thread?.messages[1]?.citations).toEqual([sampleCitation()])
    expect(thread?.messages[1]?.createdAt).toBeGreaterThanOrEqual(
      thread?.messages[0]?.createdAt ?? 0,
    )
  })

  it('keeps messages ordered even when appended within the same millisecond', () => {
    const threadId = createThread(db, { title: '连续的追问' })
    const ids = ['第一条', '第二条', '第三条'].map((content) =>
      appendMessage(db, threadId, { role: 'user', content }),
    )

    expect(getThread(db, threadId)?.messages.map((message) => message.id)).toEqual(ids)
  })

  it('falls back to a default title when the title is blank', () => {
    const threadId = createThread(db, { title: '   ' })
    expect(getThread(db, threadId)?.thread.title).toBeTruthy()
  })

  it('returns null for an unknown thread', () => {
    expect(getThread(db, 'missing')).toBeNull()
  })

  it('lists threads newest first with message counts', async () => {
    const older = createThread(db, { title: '旧会话' })
    appendMessage(db, older, { role: 'user', content: '旧问题' })

    await sleep(5)

    const newer = createThread(db, { title: '新会话' })
    appendMessage(db, newer, { role: 'user', content: '新问题' })
    appendMessage(db, newer, { role: 'assistant', content: '新回答' })

    const threads = listThreads(db)
    expect(threads.map((thread) => thread.id)).toEqual([newer, older])
    expect(threads[0]?.messageCount).toBe(2)
    expect(threads[1]?.messageCount).toBe(1)
    expect(listThreads(db, 1).map((thread) => thread.id)).toEqual([newer])
  })

  it('keeps a thread and its messages when the linked source is deleted', () => {
    addSource('s1', '注意力笔记')
    const threadId = createThread(db, { title: '单篇问答', sourceId: 's1' })
    appendMessage(db, threadId, { role: 'user', content: '这篇讲了什么？' })
    appendMessage(db, threadId, { role: 'assistant', content: '讲注意力。' })

    expect(getThread(db, threadId)?.thread.sourceId).toBe('s1')

    deleteSource(db, 's1')

    const after = getThread(db, threadId)
    expect(after).not.toBeNull()
    expect(after?.thread.sourceId).toBeNull()
    expect(after?.messages).toHaveLength(2)
    expect(after?.thread.messageCount).toBe(2)
  })
})

describe('notes', () => {
  it('saves notes with sourceIds as an array and lists them newest first', async () => {
    addSource('s1')
    addSource('s2')

    const first = saveNote(db, {
      title: '位置编码笔记',
      body: '自注意力机制需要位置编码。',
      sourceIds: ['s1', 's2'],
    })

    await sleep(5)

    const second = saveNote(db, {
      title: '无关笔记',
      body: '数据库索引可以加速查询。',
      sourceIds: [],
      threadId: createThread(db, { title: '数据库问题' }),
    })

    const notes = listNotes(db)
    expect(notes.map((note) => note.id)).toEqual([second, first])
    expect(notes[1]?.sourceIds).toEqual(['s1', 's2'])
    expect(Array.isArray(notes[1]?.sourceIds)).toBe(true)
    expect(notes[0]?.sourceIds).toEqual([])
    expect(notes[0]?.threadId).toBeTruthy()
    expect(notes[0]?.updatedAt).toBeGreaterThan(0)
    expect(listNotes(db, 1).map((note) => note.id)).toEqual([second])
  })

  it('deletes a thread and its messages', async () => {
    const id = createThread(db, { title: '待删除' })
    appendMessage(db, id, { role: 'user', content: '问题' })
    appendMessage(db, id, { role: 'assistant', content: '回答' })
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM qa_message')?.n).toBe(2)

    expect(deleteThread(db, id)).toBe(true)
    expect(getThread(db, id)).toBeNull()
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM qa_message')?.n).toBe(0)
    expect(deleteThread(db, id)).toBe(false)
  })

  it('searches thread titles and message contents', async () => {
    const id = createThread(db, { title: 'Transformer 问题' })
    appendMessage(db, id, { role: 'user', content: '自注意力为什么需要位置编码？' })
    appendMessage(db, id, {
      role: 'assistant',
      content: '因为自注意力本身没有顺序概念，需要额外注入位置信息。',
    })

    expect(searchThreads(db, '位置编码')).toHaveLength(1)
    expect(searchThreads(db, '位置编码')[0]?.snippet).toContain('位置')
    expect(searchThreads(db, 'Transformer')).toHaveLength(1)
    expect(searchThreads(db, '数据库')).toEqual([])
  })

  it('updates and deletes notes', async () => {
    const id = saveNote(db, { title: '旧标题', body: '旧正文' })
    await sleep(5)
    expect(updateNote(db, id, { title: '新标题', body: '新正文' })).toBe(true)
    const updated = listNotes(db)[0]
    expect(updated?.title).toBe('新标题')
    expect(updated?.body).toBe('新正文')
    expect(updated?.updatedAt).toBeGreaterThan(0)

    expect(deleteNote(db, id)).toBe(true)
    expect(listNotes(db)).toEqual([])
    expect(deleteNote(db, id)).toBe(false)
  })

  it('never writes notes into the evidence tables', () => {
    addSource('s1')
    const before = db.get<{ passages: number; claims: number }>(
      `SELECT (SELECT COUNT(*) FROM passage) AS passages,
              (SELECT COUNT(*) FROM claim) AS claims`,
    )

    saveNote(db, {
      title: '只属于笔记层的结论',
      body: '这是一条未被原文支持的推断。',
      sourceIds: ['s1'],
    })

    const after = db.get<{ passages: number; claims: number }>(
      `SELECT (SELECT COUNT(*) FROM passage) AS passages,
              (SELECT COUNT(*) FROM claim) AS claims`,
    )
    expect(after).toEqual(before)
    expect(after?.passages).toBe(0)
    expect(after?.claims).toBe(0)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM note')?.n).toBe(1)
  })

  it('searchNotes matches title and body', () => {
    saveNote(db, {
      title: '位置编码笔记',
      body: '自注意力机制需要位置编码来区分顺序。',
    })
    saveNote(db, {
      title: '数据库索引',
      body: 'B 树索引可以加速查询。',
      sourceIds: ['s1'],
    })

    expect(searchNotes(db, '位置编码').map((note) => note.title)).toEqual(['位置编码笔记'])
    expect(searchNotes(db, '加速查询').map((note) => note.title)).toEqual(['数据库索引'])
    expect(searchNotes(db, 'B 树').map((note) => note.title)).toEqual(['数据库索引'])
    expect(searchNotes(db, '不存在的词')).toEqual([])
    expect(searchNotes(db, '   ')).toEqual([])
    expect(searchNotes(db, '笔记', 1)).toHaveLength(1)
  })
})

describe('ask with notes (auxiliary only)', () => {
  it('marks a note-only answer insufficient and keeps evidence empty', async () => {
    saveNote(db, {
      title: '我的旧理解',
      body: '位置编码是用来区分不同位置的。',
    })

    const result = await ask('位置编码', demoContext())

    expect(result.claims).toEqual([])
    expect(result.sufficient).toBe(false)
    expect(result.missing).toBe('这个结论来自你之前的笔记，建议回到原文确认')
    expect(result.answer).toContain('笔记')
  })

  it('never lets a note become claim evidence', async () => {
    addSource('s1', '注意力笔记')
    addClaim('s1', 'claim-1', '位置编码用来区分顺序。')
    saveNote(db, {
      title: '我的旧理解',
      body: '位置编码是模型的记忆。',
      sourceIds: ['s1'],
    })

    const result = await ask('位置编码', demoContext())

    expect(result.claims.map((claim) => claim.claimId)).toEqual(['claim-1'])
    expect(result.claims.some((claim) => claim.text.includes('模型的记忆'))).toBe(false)
    expect(result.answer).toContain('[claim:claim-1]')
  })
})

it('keeps both source references when adding a highlight to an existing note', () => {
  const id = saveNote(db, { title: '阅读', body: '第一篇', sourceIds: ['s1'] })
  updateNote(db, id, { body: '第一篇\n\n> 第二篇', addSource: 's2' })
  updateNote(db, id, { addSource: 's2' })
  expect(listNotes(db, undefined, 's2')[0]?.sourceIds).toEqual(['s1', 's2'])
  expect(listNotes(db, undefined, 's3')).toEqual([])
})
