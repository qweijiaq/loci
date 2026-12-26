// Exercise the actual persistent queue, FFmpeg and restart path without a paid API.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { openDb } from '../src/core/db/db.js'
import { storeTask } from '../src/core/tasks.js'

const root = mkdtempSync(join(tmpdir(), 'loci-recovery-'))
const home = join(root, 'library')
process.env.KG_HOME = home
const bin = process.argv[2] || createRequire(import.meta.url)('electron')
const sizes: number[] = []
// The speech path now requires normal mode. Keep every provider on loopback and serve the
// text and embedding calls separately so the restart assertions count only audio uploads.
const segment = '已经完成的片段无需再次上传。'
let generations = 0
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const bytes of req) chunks.push(bytes)
  const raw = Buffer.concat(chunks)
  const request = JSON.parse(raw.toString())
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/compatible-mode/v1/embeddings') {
    const input = Array.isArray(request.input) ? request.input : [request.input]
    res.end(JSON.stringify({ data: input.map((_: unknown, index: number) => ({ index, embedding: [0, 1] })) }))
    return
  }
  assert.equal(req.url, '/compatible-mode/v1/chat/completions')
  if (request.model === 'qwen3-asr-flash') {
    assert.ok(request.messages[0].content[0].input_audio.data.startsWith('data:audio/wav;base64,'))
    sizes.push(raw.length)
    if (sizes.length === 2) return // terminate the application while part two is in flight
    res.end(JSON.stringify({ output: { text: sizes.length === 1 ? segment : '重新启动后继续上传。' } }))
    return
  }
  generations++
  const content = JSON.stringify({
    claims: [], tldr: '重启后继续处理', learnings: [{ text: segment, quote: segment }],
    facts: [], opinions: [], limitations: [], suggestedQuestions: [], readingMinutes: 1,
    worthReading: 'summary_only', sections: [], entities: [], viewpoints: [], dek: '', title: '继续处理',
    closing: [], uncertain: [], missing: [], duplicates: [], errors: [],
  })
  res.end(JSON.stringify({ id: 'local-' + generations, object: 'chat.completion', created: 1,
    model: request.model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 } }))
})
let app: ChildProcess | undefined
async function stop() {
  if (app && app.exitCode === null && !app.signalCode) {
    const exited = once(app, 'exit')
    app.kill('SIGKILL')
    await exited
  }
}
function start() {
  const args = ['--user-data-dir=' + join(root, 'profile'), '--use-mock-keychain','--no-first-run','--no-default-browser-check']
  if (!process.argv[2]) args.push('dist/main/index.cjs')
  app = spawn(bin, args, {
    env: { ...process.env, KG_NO_FOCUS: '1', KG_MOCK: '0', ALIBABA_API_KEY: 'local-test' },
    stdio: 'ignore',
  })
}
async function until(check: () => boolean) {
  for (let i = 0; i < 600; i++) {
    assert.equal(app?.exitCode, null, 'application closed early')
    if (check()) return
    await sleep(100)
  }
  throw Error('Timed out waiting for queue, segment sizes ' + sizes.join(','))
}
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const file = join(root, 'two-parts.wav')
  const n = 122 * 32000
  const wav = Buffer.alloc(n + 44)
  wav.write('RIFF')
  wav.writeUInt32LE(n + 36, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(n, 40)
  writeFileSync(file, wav)
  mkdirSync(home)
  const db = openDb(join(home, 'kg.db'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({
    version: 2, demoMode: false, autoTranslate: false, autoLink: false,
    fastModel: 'local:qwen-plus', strongModel: 'local:qwen-plus', asrModel: 'qwen3-asr-flash', connections: [{
      provider: 'alibaba', enabled: true, name: 'local', models: [], apiKeyEnc: '',
      baseUrl: `http://127.0.0.1:${address.port}/compatible-mode/v1`,
    }],
  }))
  storeTask(db, { id: 'audio', label: 'audio', input: { kind: 'file', path: file } })
  for (let i = 0; i < 25; i++) {
    storeTask(db, { id: 'item-' + i, label: 'text', input: { kind: 'text',
      text: '第' + i + '篇。' + '应用重启后应当继续完成尚未处理的任务。'.repeat(10) } })
  }
  db.close()
  start()
  await until(() => sizes.length === 2)
  await stop()
  start()
  await until(() => sizes.length >= 3)
  const check = openDb(join(home, 'kg.db'), { deferUpgrade: true })
  try {
    await until(() => {
      const failure = check.get<{error:string}>('SELECT error FROM capture_task WHERE error IS NOT NULL')
      if (failure) throw Error(failure.error)
      return !check.get('SELECT 1 FROM capture_task')
    })
    await until(() => !readdirSync(join(home, 'capture-cache')).length)
    assert.ok(generations > 0)
    assert.ok(check.get("SELECT id FROM source WHERE kind='audio' AND status='ready' AND digest IS NOT NULL"))
    assert.equal(sizes.length, 3)
    assert(sizes[0]! > sizes[1]! && sizes[1] === sizes[2])
    assert.equal(check.get<{n:number}>('SELECT count(*) n FROM source')?.n, 26)
    assert.equal(check.get<{n:number}>('SELECT max(end_ms) n FROM passage')?.n, 122000)
    assert.deepEqual(check.all('PRAGMA foreign_key_check'), [])
    console.log('Recovered 26 tasks, 0 broken references, upload sizes', sizes)
  } finally { check.close() }
} finally {
  await stop()
  server.closeAllConnections()
  server.close()
  rmSync(root, { recursive: true, force: true })
}
