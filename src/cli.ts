import fs from 'node:fs'

import { resolveApiKey, runtimeFromEnv } from './core/ai/models.js'
import { openDb } from './core/db/db.js'
import { ingest } from './core/pipeline/ingest.js'
import { ask } from './core/query/ask.js'
import { graphStats, listCoverage, listSources } from './core/query/read.js'
import { listConnectionModels, testConnection } from './main/connectivity.js'
import { maintainLibrary } from './main/backup.js'
import { dbPath, kgHome } from './core/util/paths.js'

function loadEnv(): void {
  try {
    const content = fs.readFileSync('.env', 'utf8')
    for (const line of content.split('\n')) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
      if (!match) continue
      const key = match[1]
      const value = (match[2] ?? '').replace(/^["']|["']$/g, '')
      if (key && value && !process.env[key]) process.env[key] = value
    }
  } catch {
    /* no .env */
  }
}

async function main(): Promise<void> {
  loadEnv()
  const [command, ...rest] = process.argv.slice(2)
  const db = openDb(dbPath(), { deferUpgrade: true })
  const runtime = runtimeFromEnv()
  const fastModel = process.env.KG_FAST_MODEL?.trim() || 'deepseek:deepseek-flash'
  const strongModel = process.env.KG_STRONG_MODEL?.trim() || 'anthropic:claude-sonnet-5-5'
  const demoMode = process.env.KG_MOCK === '1'

  try {
    if (command === 'ingest' || db.requiresLegacyRebuild()) {
      const report = await maintainLibrary(db, kgHome())
      if (report.status === 'blocked') throw new Error(report.error)
      if (report.backup) console.log('资料库已修复，原始快照', report.backup)
    } else if (db.needsUpgrade) {
      db.finishUpgrade(() => {})
    }
    switch (command) {
      case 'ingest': {
        const target = rest[0]
        if (!target) throw new Error('用法: kg ingest <文件路径|URL|--text "...">')
        const input =
          target === '--text'
            ? { kind: 'text' as const, text: rest.slice(1).join(' ') }
            : /^https?:\/\//i.test(target)
              ? { kind: 'url' as const, url: target }
              : { kind: 'file' as const, path: target }
        const batch = await ingest(input, {
          db,
          runtime,
          fastModel,
          strongModel,
          demoMode,
          onProgress: (event) => {
            if (process.stdout.isTTY) process.stdout.write(`\r${event.message}          `)
          },
        })
        if (process.stdout.isTTY) process.stdout.write('\r')
        console.log(JSON.stringify({ receipts: batch.receipts, failures: batch.failures }, null, 2))
        if (batch.receipts.length === 0 && batch.failures.length > 0) process.exitCode = 1
        break
      }

      case 'ask': {
        const question = rest.join(' ')
        if (!question) throw new Error('用法: kg ask "你的问题"')
        const answer = await ask(question, { db, runtime, fastModel, strongModel, demoMode })
        console.log(answer.answer)
        console.log(
          `\n-- ${answer.claims.length} 条证据 · ${answer.mode} · ${(answer.elapsedMs / 1000).toFixed(1)}s`,
        )
        for (const [index, claim] of answer.claims.entries()) {
          console.log(`[${index + 1}] ${claim.sourceTitle ?? claim.sourceUri}: ${claim.quote.slice(0, 80)}`)
        }
        break
      }

      case 'stats': {
        console.log(JSON.stringify(graphStats(db), null, 2))
        console.log('connections:', runtime.connections.map((item) => item.name))
        console.log('db:', dbPath())
        console.log('fts:', db.ftsAvailable ? 'on' : 'off')
        break
      }

      case 'list': {
        console.table(listSources(db, 30).map((s) => ({ title: s.title, kind: s.kind, claims: s.claimCount })))
        console.table(listCoverage(db, 20).map((c) => ({ concept: c.name, slots: c.filled.length, sources: c.sourceCount })))
        break
      }

      case 'test': {
        const provider = rest[0]
        if (!provider) throw new Error('用法: kg test <provider> [model]')
        const result = await testConnection(
          { name: provider, provider, apiKey: resolveApiKey(provider) },
          rest[1],
        )
        console.log(JSON.stringify(result, null, 2))
        if (!result.ok) process.exitCode = 1
        break
      }

      case 'models': {
        const provider = rest[0]
        if (!provider) throw new Error('用法: kg models <provider>')
        const result = await listConnectionModels({
          name: provider,
          provider,
          apiKey: resolveApiKey(provider),
        })
        console.log(`${result.source}${result.note ? ` · ${result.note}` : ''}`)
        for (const model of result.models) console.log(`  ${model}`)
        break
      }

      default:
        console.log(`Loci CLI

  kg ingest <文件路径|URL>
  kg ingest --text "一段文本"
  kg ask "问题"
  kg stats
  kg list
  kg test <provider> [model]
  kg models <provider>

环境变量：
  KG_MOCK=1               演示模式（不调用模型）
  KG_FAST_MODEL           抽取用模型
  KG_STRONG_MODEL         问答用模型
  DEEPSEEK_API_KEY 等     各 provider 的 Key
`)
    }
  } finally {
    db.close()
  }
}

main().catch((error) => {
  console.error('失败:', error instanceof Error ? error.message : error)
  process.exit(1)
})
