// 端到端测试一个真实 B 站视频走完整音视频管线。
// 用法：先 npx electron scripts/eval-decrypt.mjs 生成 keys.json，再：
//   KG_HOME="$PWD/.tmp/video-test" npx tsx scripts/test-video.mts '<视频URL>'
import fs from 'node:fs'
import path from 'node:path'

const HOME = process.env.KG_HOME ? path.resolve(process.env.KG_HOME) : path.resolve('.tmp/video-test')
fs.mkdirSync(HOME, { recursive: true })
process.env.KG_HOME = HOME

const url = process.argv[2]
if (!url || !/bilibili|youtube|xiaohongshu|douyin/.test(url)) {
  console.error('请提供受支持的视频 URL')
  process.exit(1)
}

const keysPath = path.resolve('.tmp/eval-home/keys.json')
if (!fs.existsSync(keysPath)) {
  console.error('缺少 keys.json，先运行: npx electron scripts/eval-decrypt.mjs')
  process.exit(1)
}
const keys = JSON.parse(fs.readFileSync(keysPath, 'utf8'))
const connections = Object.entries(keys)
  .filter(([, v]) => typeof v === 'object')
  .map(([name, v]) => ({ name, ...(v as object) }))
const runtime = { connections }
const alibaba = connections.find(
  (c) => (c as { provider: string }).provider === 'alibaba',
) as { apiKey?: string; baseUrl?: string } | undefined
const asr = alibaba?.apiKey
  ? {
      apiKey: alibaba.apiKey,
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen3-asr-flash',
    }
  : undefined

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36'
async function fetchMedia(target: string, referer?: string): Promise<Buffer> {
  const response = await fetch(target, {
    headers: { 'user-agent': UA, ...(referer ? { referer } : {}) },
    signal: AbortSignal.timeout(180_000),
  })
  if (!response.ok) throw new Error(`媒体下载失败：HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

const { openDb } = await import('../src/core/db/db.js')
const { ingest } = await import('../src/core/pipeline/ingest.js')

const db = openDb(path.join(HOME, 'kg.db'))
const strongModel = String(keys.strongModel || 'my-api:qwen3.8-max')
const fastModel = String(keys.fastModel || strongModel)

const t0 = Date.now()
let result
try {
  result = await ingest({ kind: 'url', url }, {
    db,
    runtime,
    fastModel,
    strongModel,
    demoMode: false,
    fetchMedia,
    asr,
    onProgress: (event) => process.stdout.write(`  [${event.stage}] ${event.message}\n`),
  })
} catch (error) {
  console.error(`\n管线失败：${error instanceof Error ? error.message : String(error)}`)
  db.close()
  process.exit(1)
}

const receipt = result.receipts[0]
if (!receipt) {
  console.error('没有成功入库：', JSON.stringify(result.failures))
  db.close()
  process.exit(1)
}

const source = db.get<{
  title: string | null
  kind: string
  status: string
  meta: string | null
  digest: string | null
  digest_model: string | null
}>('SELECT title, kind, status, meta, digest, digest_model FROM source WHERE id = ?', receipt.sourceId)
const digest = source?.digest ? (JSON.parse(source.digest) as Record<string, unknown>) : null
const meta = source?.meta ? (JSON.parse(source.meta) as Record<string, unknown>) : {}

const lines = [
  '',
  '===== 结果 =====',
  `标题：${source?.title ?? receipt.title}`,
  `类型：${source?.kind} · 状态：${source?.status} · 耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  `来源：${String(meta.source ?? '?')}（${meta.platform ?? '?'}）· 片段 ${receipt.passages} · 要点 ${receipt.claimsKept} · 导读模型 ${source?.digest_model ?? '无'}`,
]
if (Array.isArray(meta.termCorrections) && meta.termCorrections.length > 0) {
  lines.push('', '术语修正：')
  for (const c of meta.termCorrections as Array<Record<string, string>>) {
    lines.push(`  ${c.from} → ${c.to} [${c.status}]`)
  }
}
if (digest) {
  lines.push('', 'tldr：', String(digest.tldr))
  const list = (key: string) => {
    const arr = digest[key] as Array<{ text: string }> | undefined
    if (arr && arr.length) {
      lines.push('', key + '：')
      for (const item of arr) lines.push('  · ' + item.text)
    }
  }
  list('learnings')
  list('facts')
  list('opinions')
  const lim = digest.limitations as string[] | undefined
  if (lim?.length) {
    lines.push('', 'limitations：')
    for (const x of lim) lines.push('  - ' + x)
  }
} else {
  lines.push('', '（没有生成导读——可能无字幕且 ASR/模型不可用）')
}
process.stdout.write(lines.join('\n') + '\n')
db.close()
