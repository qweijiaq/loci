// 端到端功能评测：用真实 Key 把所有产出链路各跑一遍，结果写 .tmp/eval-report.md
import fs from 'node:fs'
import path from 'node:path'

const HOME = path.resolve('.tmp/eval-home')
process.env.KG_HOME = HOME
const keys = JSON.parse(fs.readFileSync(path.join(HOME, 'keys.json'), 'utf8'))
const runtime = {
  connections: Object.entries(keys)
    .filter(([, v]) => typeof v === 'object')
    .map(([name, v]) => ({ name, ...v })),
}

const { openDb } = await import('../src/core/db/db.js')
const { generateDigest } = await import('../src/core/pipeline/digest.js')
const { ask, compareSources } = await import('../src/core/query/ask.js')
const { graphStats } = await import('../src/core/query/read.js')
const { isQuotaError } = await import('../src/core/ai/models.js')

const db = openDb(path.join(HOME, 'kg.db'))
const report: string[] = []
function log(...parts: unknown[]) {
  const line = parts.join(' ')
  report.push(line)
  process.stdout.write(line + '\n')
}

const MODELS: Record<string, string> = {
  '当前(flash)': keys.fastModel,
  '阿里max': 'my-api:qwen3.8-max',
}

async function main() {
  log('# Second Brain 功能评测报告\n')
  log(`生成时间：${new Date().toISOString()}`)
  const s = graphStats(db)
  log(`库存：${s.sources ?? '?'} 篇 · claims ${s.claims ?? '?'} 条\n`)

  // 1) 连通性
  log('## 1. 模型连通性')
  for (const c of runtime.connections as Array<{ name: string; apiKey: string }>) {
    log(`- 连接 ${c.name}: key=${c.apiKey ? '有' : '无'}`)
  }

  // 选一篇内容适中的真实文章做导读 A/B
  const target = db.get<{ id: string; title: string }>(
    `SELECT s.id, s.title FROM source s
     WHERE s.status='ready' AND s.digest IS NOT NULL
       AND (SELECT COUNT(*) FROM claim c JOIN passage p ON p.id=c.passage_id WHERE p.source_id=s.id) BETWEEN 15 AND 60
     ORDER BY s.fetched_at DESC LIMIT 1`,
  )
  if (!target) {
    log('\n找不到合适的评测文章')
    write()
    return
  }
  log(`\n评测样本：《${target.title ?? target.id}》`)

  for (const [label, modelRef] of Object.entries(MODELS)) {
    log(`\n## 2. 导读质量 A/B —— ${label} (${modelRef})`)
    const t0 = Date.now()
    try {
      const digest = await generateDigest(db, target.id, {
        runtime,
        modelRef,
      })
      const ms = Date.now() - t0
      if (!digest) {
        log(`- ❌ 返回 null（${(ms / 1000).toFixed(1)}s）`)
        continue
      }
      log(`- 耗时 ${(ms / 1000).toFixed(1)}s`)
      log(`- tldr：${digest.tldr}`)
      log(`- 学习点 ${digest.learnings.length}：`)
      for (const l of digest.learnings) log(`    · ${l.text}  [依据 ${l.claimIds.length}]`)
      log(`- 事实 ${digest.facts.length} / 观点 ${digest.opinions.length} / 局限 ${digest.limitations.length}`)
      for (const f of digest.facts) log(`    事实：${f.text}`)
      for (const o of digest.opinions) log(`    观点：${o.text}`)
      for (const lim of digest.limitations) log(`    局限：${lim}`)
      log(`- 值得读：${digest.worthReading} · 问题 ${digest.suggestedQuestions.length} 个：${digest.suggestedQuestions.join(' / ')}`)
    } catch (error) {
      log(`- 💥 失败：${error instanceof Error ? error.message : String(error)}${isQuotaError(error) ? '（额度类）' : ''}`)
    }
  }

  // 3) 问答
  log('\n## 3. 问答质量（当前强模型）')
  const questions = [
    '分库分表和一致性哈希各适合什么场景？',
    '这些资料里提到哪些提升系统吞吐的手段？',
    '水平扩展的前提条件是什么？',
  ]
  for (const question of questions) {
    const t0 = Date.now()
    try {
      const answer = await ask(question, {
        db,
        runtime,
        fastModel: keys.fastModel,
        strongModel: keys.strongModel,
        demoMode: false,
      })
      log(`\n### Q：${question}`)
      log(`(${((Date.now() - t0) / 1000).toFixed(1)}s · ${answer.claims.length} 条证据 · 充分=${answer.sufficient})`)
      log(answer.answer)
    } catch (error) {
      log(`\n### Q：${question}\n- 💥 ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  write()
}

function write() {
  fs.mkdirSync('.tmp', { recursive: true })
  fs.writeFileSync('.tmp/eval-report.md', report.join('\n') + '\n')
  db.close()
  process.stdout.write('\n[report written to .tmp/eval-report.md]\n')
}

await main()
