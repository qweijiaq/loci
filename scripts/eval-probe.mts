// 诊断问答：抓原始模型返回 + 检索质量 + 向量可用性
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
const { generateJson } = await import('../src/core/ai/llm.js')
const { retrieve } = await import('../src/core/query/ask.js')
const { embedQuery } = await import('../src/core/ai/embeddings.js')
const { pickEmbeddingProvider } = await import('../src/core/ai/embeddings.js')
const { z } = await import('zod')

const db = openDb(path.join(HOME, 'kg.db'))
const question = '水平扩展的前提条件是什么？'

console.log('embedding provider:', pickEmbeddingProvider(runtime) ?? '(无，退回关键词)')

const qv = await embedQuery(runtime, question)
console.log('query 向量维度:', qv?.length ?? 'null（说明 embedQuery 失败→纯关键词检索）')

const ranked = retrieve(db, question, undefined, qv)
console.log('\nretrieve 前 14 条 claimId 及来源:')
for (const r of ranked.slice(0, 14)) {
  const c = db.get<{ text: string; s: string }>(
    `SELECT c.text, s.title s FROM claim c JOIN passage p ON p.id=c.passage_id JOIN source s ON s.id=p.source_id WHERE c.id=?`,
    r.claimId,
  )
  console.log(`  score=${r.score.toFixed(3)} 《${c?.s?.slice(0, 16)}》 ${c?.text?.slice(0, 40)}`)
}

// 抓原始模型返回
const schema = z.object({
  sufficient: z.boolean().default(true),
  answer: z.string().default(''),
  missing: z.string().default(''),
  used_claims: z.array(z.string()).default([]),
})
for (const [label, modelRef] of [
  ['当前 flash', keys.strongModel],
  ['阿里 max', 'my-api:qwen3.8-max'],
]) {
  try {
    const context = ranked
      .slice(0, 14)
      .map((r) => {
        const c = db.get<{ text: string; id: string }>(
          `SELECT c.text FROM claim c WHERE c.id=?`,
          r.claimId,
        )
        return `[claim:${r.claimId}] ${c?.text ?? ''}`
      })
      .join('\n')
    const raw = await generateJson({
      db,
      runtime,
      modelRef,
      promptVersion: 'probe',
      schema,
      system: '根据证据回答问题，输出 JSON。',
      prompt: `问题：${question}\n\n证据：\n${context}\n\n输出 {"answer":"...","sufficient":true,"missing":"","used_claims":[]}`,
      temperature: 0,
    })
    console.log(`\n[${label}] answerLen=${raw.answer.length} sufficient=${raw.sufficient}`)
    console.log(`  answer: ${raw.answer.slice(0, 240)}`)
  } catch (error) {
    console.log(`\n[${label}] 异常：${error instanceof Error ? error.message : String(error)}`)
  }
}
db.close()
