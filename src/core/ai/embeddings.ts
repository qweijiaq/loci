import type { AiRuntime, ConnectionConfig } from './models.js'
import { connectionApiKey, isConnectionUsable } from './models.js'

export interface EmbeddingProvider {
  connection: ConnectionConfig
  model: string
  modelRef: string
  baseUrl: string
}

let cooldownUntil = 0

const DEFAULT_BASE: Record<string, string> = {
  alibaba: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  openai: 'https://api.openai.com/v1',
}

/** 选一个能用的 embedding 连接；没有就返回 null，检索退回关键词。 */
export function pickEmbeddingProvider(runtime: AiRuntime): EmbeddingProvider | null {
  for (const connection of runtime.connections) {
    if (!isConnectionUsable(connection)) continue

    let model: string | null = null
    if (connection.provider === 'alibaba') model = 'text-embedding-v3'
    else if (connection.provider === 'openai') model = 'text-embedding-3-small'
    else if (connection.provider === 'openai-compatible') {
      model = (connection as ConnectionConfig & { models?: string[] }).models?.find((item) =>
        /embed/i.test(item),
      ) ?? null
    }
    if (!model) continue

    let baseUrl = connection.baseUrl?.trim() ?? DEFAULT_BASE[connection.provider] ?? ''
    if (connection.provider === 'alibaba' && baseUrl && !/compatible-mode/.test(baseUrl)) {
      baseUrl = DEFAULT_BASE.alibaba ?? baseUrl
    }
    baseUrl = baseUrl.replace(/\/+$/, '')
    if (!baseUrl) continue

    return {
      connection,
      model,
      modelRef: `${connection.name}:${model}`,
      baseUrl,
    }
  }
  return null
}

interface EmbeddingResponse {
  data?: Array<{ embedding?: number[]; index?: number }>
}

/** 批量取向量；任何失败都返回 null，不阻塞主流程。 */
export async function embedTexts(
  runtime: AiRuntime,
  texts: string[],
  provider = pickEmbeddingProvider(runtime),
  timeoutMs = 45_000,
): Promise<Float32Array[] | null> {
  if (!provider || texts.length === 0) return null
  if (Date.now() < cooldownUntil) return null
  const apiKey = connectionApiKey(provider.connection)
  if (!apiKey) return null

  const batchSize = 10
  const batches: string[][] = []
  for (let offset = 0; offset < texts.length; offset += batchSize) {
    batches.push(texts.slice(offset, offset + batchSize))
  }
  const results = new Array<Float32Array[]>(batches.length)
  let nextBatch = 0
  let aborted = false
  try {
    const workers = Array.from({ length: Math.min(2, batches.length) }, async () => {
      while (!aborted) {
        const index = nextBatch++
        if (index >= batches.length) return
        const batch = batches[index]!
        const response = await fetch(`${provider.baseUrl}/embeddings`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ model: provider.model, input: batch }),
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!response.ok) {
          aborted = true
          cooldownUntil = Date.now() + 5 * 60_000
          return
        }
        const json = (await response.json()) as EmbeddingResponse
        const data = json.data ?? []
        if (data.length !== batch.length) {
          aborted = true
          return
        }
        const ordered = data.slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        const batchVectors: Float32Array[] = []
        for (const item of ordered) {
          if (!Array.isArray(item.embedding) || item.embedding.length === 0) {
            aborted = true
            return
          }
          batchVectors.push(normalize(Float32Array.from(item.embedding)))
        }
        results[index] = batchVectors
      }
    })
    await Promise.all(workers)
    if (aborted) return null
    return results.flat()
  } catch (error) {
    cooldownUntil = Date.now() + 5 * 60_000
    console.warn(
      '[embedding] failed',
      provider.modelRef,
      error instanceof Error ? error.message : String(error),
    )
    return null
  }
}

const queryCache = new Map<string, Float32Array>()

export async function embedQuery(runtime: AiRuntime, text: string): Promise<Float32Array | null> {
  const provider = pickEmbeddingProvider(runtime)
  if (!provider) return null
  const key = `${provider.modelRef}\u0000${text}`
  const cached = queryCache.get(key)
  if (cached) return cached

  const vectors = await embedTexts(runtime, [text], provider, 4_000)
  const vector = vectors?.[0]
  if (!vector) return null
  if (queryCache.size > 200) queryCache.clear()
  queryCache.set(key, vector)
  return vector
}

export function normalize(vector: Float32Array): Float32Array {
  let norm = 0
  for (const value of vector) norm += value * value
  norm = Math.sqrt(norm)
  if (norm === 0) return vector
  const out = new Float32Array(vector.length)
  for (let index = 0; index < vector.length; index++) {
    out[index] = (vector[index] ?? 0) / norm
  }
  return out
}

export function toBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength))
}

export function fromBlob(blob: Uint8Array): Float32Array {
  return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4)
}

export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0
  let dot = 0
  for (let index = 0; index < a.length; index++) dot += (a[index] ?? 0) * (b[index] ?? 0)
  return dot
}
