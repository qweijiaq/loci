// 音视频导读评测：对 evals/media/sample-*.md 跑术语求证 + 转写导读，落盘供人工核对。
// 用法：先跑 scripts/eval-decrypt.mjs 生成 .tmp/eval-home/keys.json，再：
//   KG_HOME="$PWD/.tmp/eval-home" npx tsx scripts/eval-media.mts
import fs from 'node:fs'
import path from 'node:path'

const HOME = path.resolve('.tmp/eval-home')
process.env.KG_HOME = HOME
const keysPath = path.join(HOME, 'keys.json')
if (!fs.existsSync(keysPath)) {
  console.error('缺少 .tmp/eval-home/keys.json，先运行: npx electron scripts/eval-decrypt.mjs')
  process.exit(1)
}
const keys = JSON.parse(fs.readFileSync(keysPath, 'utf8'))
const runtime = {
  connections: Object.entries(keys)
    .filter(([, v]) => typeof v === 'object')
    .map(([name, v]) => ({ name, ...(v as object) })),
}

const { openDb } = await import('../src/core/db/db.js')
const { correctTranscriptTerms } = await import('../src/core/pipeline/transcript-correct.js')
const { buildTranscriptDigest } = await import('../src/core/pipeline/transcript-digest.js')

const strongModel = (keys.strongModel as string) || 'my-api:qwen3.8-max'
const fastModel = (keys.fastModel as string) || strongModel

function parseTranscript(md: string): Array<{ text: string; startMs: number }> {
  const out: Array<{ text: string; startMs: number }> = []
  for (const line of md.split('\n')) {
    const m = /^(\d+):(\d{2})\s+(.+)$/.exec(line.trim())
    if (!m) continue
    out.push({ text: m[3]!, startMs: (Number(m[1]) * 60 + Number(m[2])) * 1000 })
  }
  return out
}

const db = openDb(':memory:')
const outDir = path.resolve('.tmp/eval-media')
fs.mkdirSync(outDir, { recursive: true })

const samples = fs
  .readdirSync('evals/media')
  .filter((name) => name.startsWith('sample-') && name.endsWith('.md'))

for (const name of samples) {
  const md = fs.readFileSync(path.join('evals/media', name), 'utf8')
  const title = /^#\s+(.+)$/m.exec(md)?.[1] ?? name
  const cues = parseTranscript(md)
  if (cues.length === 0) continue

  const sourceId = `eval-${name.replace(/[^a-z0-9-]/gi, '')}`
  const now = Date.now()
  db.run('DELETE FROM source WHERE id = ?', sourceId)
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, status, created_at, meta)
     VALUES (?, ?, 'video', ?, ?, ?, ?, 'ready', ?, ?)`,
    sourceId,
    'eval://media',
    title,
    now,
    `hash-${sourceId}`,
    '/tmp/eval',
    now,
    JSON.stringify({ platform: 'bilibili', source: 'asr' }),
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, status, started_at)
     VALUES (?, ?, 'extract', 'eval', 'eval', 'eval', 'local', 'ok', ?)`,
    `run-${sourceId}`,
    sourceId,
    now,
  )
  cues.forEach((cue, index) => {
    db.run(
      `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, start_ms, end_ms, modality, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'text', ?)`,
      `p-${sourceId}-${index}`,
      sourceId,
      index,
      cue.text,
      cue.text,
      cue.text.length,
      cue.startMs,
      cue.startMs + 30_000,
      now,
    )
  })

  const t0 = Date.now()
  const corrections = await correctTranscriptTerms(db, sourceId, { runtime, modelRef: fastModel })
  const digest = await buildTranscriptDigest(db, sourceId, { runtime, modelRef: strongModel })
  const ms = Date.now() - t0

  const metaRow = JSON.parse(String(db.get<{ meta: string }>('SELECT meta FROM source WHERE id = ?', sourceId)?.meta ?? '{}')) as {
    termCorrections?: Array<{ from: string; to: string; status: string }>
  }
  const correctionLines = (metaRow.termCorrections ?? []).map((c) => `- ${c.from} → ${c.to} [${c.status}]`)
  if (correctionLines.length === 0) correctionLines.push('（无）')

  const report = [
    `# 评测：${title}`,
    `模型 ${strongModel} · 术语修正 ${corrections} 条 · 耗时 ${(ms / 1000).toFixed(1)}s`,
    '',
    '## 期望核对清单',
    '- [ ] "传没行么" 被修正为 Transformer（supported），导读用正确写法',
    '- [ ] 赞助口播（云数科技/优惠码）不出现在任何条目',
    '- [ ] "可能有效"保留不确定性，未升格为结论',
    '- [ ] learnings 含"先判断访问模式，再选分片策略"',
    '- [ ] 无转写里不存在的编造结论',
    '',
    '## tldr',
    digest?.tldr ?? '（导读生成失败）',
    '',
    '## learnings',
    ...(digest?.learnings.map((l) => `- ${l.text}`) ?? []),
    '',
    '## facts',
    ...(digest?.facts.map((f) => `- ${f.text}`) ?? []),
    '',
    '## opinions',
    ...(digest?.opinions.map((o) => `- ${o.text}`) ?? []),
    '',
    '## limitations',
    ...(digest?.limitations.map((x) => `- ${x}`) ?? []),
    '',
    '## 术语修正',
    ...correctionLines,
  ].join('\n')
  fs.writeFileSync(path.join(outDir, name.replace('.md', '.report.md')), report)
  process.stdout.write(`✓ ${name}: ${digest ? 'ok' : 'FAIL'} → ${path.join('.tmp/eval-media', name.replace('.md', '.report.md'))}\n`)
}

db.close()
