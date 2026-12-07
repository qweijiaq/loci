import { generateText } from 'ai'

import { normalizeBaseUrl, providerInfo } from '../core/ai/catalog.js'
import { resolveApiKey, resolveModel, type ConnectionConfig } from '../core/ai/models.js'

export interface TestResult {
  ok: boolean
  provider: string
  model: string
  latencyMs: number
  message: string
}

export interface ModelList {
  provider: string
  models: string[]
  source: 'live' | 'catalog'
  note?: string
}

const BASE_URL: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
  moonshotai: 'https://api.moonshot.ai/v1',
  xai: 'https://api.x.ai/v1',
  alibaba: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  'opencode-go': 'https://opencode.ai/inference/go/openai/v1',
}

/** 某个连接下可选的模型：手动补充的 + 内置目录。 */
export function catalogModels(connection: {
  provider: string
  models: string[]
}): string[] {
  const info = providerInfo(connection.provider)
  return Array.from(new Set([...connection.models, ...(info?.models ?? [])]))
}

/** 真实调用一次模型，验证 Key / 网络 / 模型 id 是否都可用。 */
export async function testConnection(
  connection: ConnectionConfig & { models?: string[] },
  modelRef?: string,
): Promise<TestResult> {
  const started = Date.now()
  const provider = connection.provider
  const info = providerInfo(provider)

  const apiKey = connection.apiKey?.trim() || resolveApiKey(provider)
  if (!apiKey) {
    return {
      ok: false,
      provider: connection.name,
      model: '',
      latencyMs: 0,
      message: '这个连接还没有配置 API Key',
    }
  }

  let modelId = connection.models?.[0] ?? info?.defaultModel ?? ''
  if (modelRef) {
    const index = modelRef.indexOf(':')
    modelId = index >= 0 ? modelRef.slice(index + 1) : modelRef
  }
  if (!modelId) {
    return {
      ok: false,
      provider: connection.name,
      model: '',
      latencyMs: 0,
      message: '还没有为这个连接指定模型',
    }
  }

  try {
    const model = resolveModel(`${connection.name}:${modelId}`, {
      connections: [{ ...connection, apiKey }],
    })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    try {
      await generateText({
        model,
        prompt: 'Reply with the single word OK.',
        maxOutputTokens: 12,
        temperature: 0,
        abortSignal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
    return {
      ok: true,
      provider: connection.name,
      model: modelId,
      latencyMs: Date.now() - started,
      message: '连接正常',
    }
  } catch (error) {
    return {
      ok: false,
      provider: connection.name,
      model: modelId,
      latencyMs: Date.now() - started,
      message: explain(error),
    }
  }
}

/** 拉取模型列表。优先问 provider 的 /models 端点；失败退回内置目录。 */
export async function listConnectionModels(
  connection: ConnectionConfig & { models?: string[] },
): Promise<ModelList> {
  const provider = connection.provider
  const info = providerInfo(provider)
  const fallback = catalogModels({ provider, models: connection.models ?? [] })
  const apiKey = connection.apiKey?.trim() || resolveApiKey(provider)

  if (!apiKey && provider !== 'opencode-go') {
    return {
      provider: connection.name,
      models: fallback,
      source: 'catalog',
      note: '未配置 Key，显示内置列表',
    }
  }

  try {
    const live = await fetchLiveModels(
      provider,
      apiKey ?? '',
      normalizeBaseUrl(connection.baseUrl) || info?.baseURL,
    )
    if (live.length === 0) {
      return {
        provider: connection.name,
        models: fallback,
        source: 'catalog',
        note: '端点没有返回模型，显示内置列表',
      }
    }
    return {
      provider: connection.name,
      models: Array.from(new Set([...connection.models ?? [], ...live, ...fallback])),
      source: 'live',
    }
  } catch (error) {
    return {
      provider: connection.name,
      models: fallback,
      source: 'catalog',
      note: explain(error),
    }
  }
}

/** 未保存的表单也能按协议+地址试拉模型列表。 */
export async function previewProviderModels(input: {
  provider: string
  baseUrl?: string
  apiKey?: string
}): Promise<ModelList> {
  const info = providerInfo(input.provider)
  const fallback = info?.models ?? []
  const apiKey = input.apiKey?.trim() || resolveApiKey(input.provider)
  if (!apiKey && input.provider !== 'opencode-go') {
    return { provider: input.provider, models: fallback, source: 'catalog', note: '未配置 Key，显示内置列表' }
  }
  try {
    const live = await fetchLiveModels(
      input.provider,
      apiKey ?? '',
      normalizeBaseUrl(input.baseUrl) || info?.baseURL,
    )
    if (live.length === 0) {
      return { provider: input.provider, models: fallback, source: 'catalog', note: '端点没有返回模型，显示内置列表' }
    }
    return { provider: input.provider, models: Array.from(new Set([...live, ...fallback])), source: 'live' }
  } catch (error) {
    return { provider: input.provider, models: fallback, source: 'catalog', note: explain(error) }
  }
}

async function fetchLiveModels(providerId: string, key: string, customBase?: string): Promise<string[]> {  const base = normalizeBaseUrl(customBase) || BASE_URL[providerId]
  if (!base) throw new Error('没有可用的模型列表端点')

  const headers: Record<string, string> = { accept: 'application/json' }
  let url: string

  if (providerId === 'google') {
    url = `${base}/models?pageSize=200&key=${encodeURIComponent(key)}`
  } else if (providerId === 'anthropic') {
    url = `${base}/models?limit=200`
    headers['x-api-key'] = key
    headers['anthropic-version'] = '2023-06-01'
  } else if (providerId === 'opencode-go') {
    // Go 的模型目录不在 openai 兼容前缀下，而且是公开的
    url = 'https://opencode.ai/inference/go/v1/models'
    if (key) headers.authorization = `Bearer ${key}`
  } else {
    url = `${base}/models`
    headers.authorization = `Bearer ${key}`
  }

  const response = await fetch(url, { headers, signal: AbortSignal.timeout(9000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const data = (await response.json()) as Record<string, unknown>

  const raw = Array.isArray(data.data)
    ? (data.data as Array<Record<string, unknown>>).map((item) => String(item.id ?? ''))
    : Array.isArray(data.models)
      ? (data.models as Array<Record<string, unknown>>).map((item) =>
          String(item.name ?? '').replace(/^models\//, ''),
        )
      : []

  return raw
    .filter((id) => id.length > 0)
    .map((id) => id.replace(/^models\//, ''))
    .filter((id) => !/embed|whisper|tts|audio|image|rerank|moderation|asr/i.test(id))
    .slice(0, 300)
}

function explain(error: unknown): string {
  const anyError = error as {
    message?: string
    statusCode?: number
    responseBody?: string
    url?: string
    cause?: { message?: string; statusCode?: number; responseBody?: string }
  }

  const status = anyError?.statusCode ?? anyError?.cause?.statusCode
  const body = String(anyError?.responseBody ?? anyError?.cause?.responseBody ?? '')
  const url = String(anyError?.url ?? '')
  const message = [anyError?.message, anyError?.cause?.message].filter(Boolean).join(' ')
  const detail = extractApiMessage(body)

  if (status === 400) return `请求被拒绝（400）：${detail || '参数或端点不正确'}`
  if (status === 404) return `404 找不到接口或模型${url ? `（${truncateUrl(url)}）` : ''}`
  if (status === 401 || status === 403) {
    return detail ? `无权限（${status}）：${detail}` : 'Key 无效或没有该模型的权限'
  }
  if (/abort|timeout|timed out/i.test(message)) return '请求超时（20s）'
  if (/401|unauthorized|invalid.*api.?key|authentication|incorrect api key/i.test(message))
    return 'Key 无效或已过期'
  if (/403|permission|forbidden|not authorized/i.test(message)) return 'Key 没有这个模型的权限'
  if (/404|not found|does not exist|model_not_found/i.test(message)) return '模型不存在或未开通'
  if (/429|rate.?limit|quota/i.test(message)) return '触发限流或额度不足'
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|network/i.test(message)) return '网络不可达'
  if (/insufficient|balance|欠费|余额/i.test(message)) return '账户余额不足或未订阅'
  return (detail || message).replace(/\s+/g, ' ').slice(0, 180) || '未知错误'
}

function extractApiMessage(body: string): string {
  if (!body) return ''
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string } | string
      message?: string
    }
    if (typeof parsed.error === 'string') return parsed.error
    return parsed.error?.message ?? parsed.message ?? ''
  } catch {
    return body.slice(0, 160)
  }
}

function truncateUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname}`
  } catch {
    return url.slice(0, 120)
  }
}
