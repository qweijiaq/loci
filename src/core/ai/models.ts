import { randomUUID } from 'node:crypto'

import { createAlibaba } from '@ai-sdk/alibaba'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createDeepSeek } from '@ai-sdk/deepseek'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createMoonshotAI } from '@ai-sdk/moonshotai'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { createXai } from '@ai-sdk/xai'
import type { LanguageModel } from 'ai'

import { normalizeBaseUrl, providerInfo, splitModelRef } from './catalog.js'

/** 一个可用的 API 连接（Key 已解密） */
export interface ConnectionConfig {
  /** 唯一名称，模型 ref 的前缀 */
  name: string
  /** 底层协议 */
  provider: string
  baseUrl?: string
  apiKey?: string
}

export interface AiRuntime {
  connections: ConnectionConfig[]
}

/** 从环境变量推断出可用连接，用于 CLI 和首次启动。 */
export function runtimeFromEnv(): AiRuntime {
  const connections: ConnectionConfig[] = []
  for (const provider of providerList()) {
    const apiKey = process.env[provider.envKey]?.trim()
    if (!apiKey) continue
    connections.push({
      name: provider.id,
      provider: provider.id,
      apiKey,
      baseUrl:
        provider.id === 'openai-compatible'
          ? process.env.OPENAI_COMPATIBLE_BASE_URL
          : undefined,
    })
  }
  return { connections }
}

function providerList() {
  return [
    { id: 'anthropic', envKey: 'ANTHROPIC_API_KEY' },
    { id: 'openai', envKey: 'OPENAI_API_KEY' },
    { id: 'deepseek', envKey: 'DEEPSEEK_API_KEY' },
    { id: 'alibaba', envKey: 'ALIBABA_API_KEY' },
    { id: 'google', envKey: 'GOOGLE_GENERATIVE_AI_API_KEY' },
    { id: 'xai', envKey: 'XAI_API_KEY' },
    { id: 'zhipu', envKey: 'ZHIPU_API_KEY' },
    { id: 'moonshotai', envKey: 'MOONSHOT_API_KEY' },
    { id: 'opencode-go', envKey: 'OPENCODE_GO_API_KEY' },
    { id: 'openai-compatible', envKey: 'OPENAI_COMPATIBLE_API_KEY' },
  ]
}

export function resolveApiKey(providerId: string): string | undefined {
  const info = providerInfo(providerId)
  if (!info) return undefined
  return process.env[info.envKey]?.trim() || undefined
}

export function findConnection(runtime: AiRuntime, name: string): ConnectionConfig | undefined {
  return runtime.connections.find((connection) => connection.name === name)
}

export function connectionApiKey(connection: ConnectionConfig): string | undefined {
  return connection.apiKey?.trim() || resolveApiKey(connection.provider)
}

export function isConnectionUsable(connection: ConnectionConfig): boolean {
  return Boolean(connectionApiKey(connection))
}

/** 有没有任何可用的连接。演示模式不需要。 */
export function hasUsableConnection(runtime: AiRuntime): boolean {
  return runtime.connections.some(isConnectionUsable)
}

/** OpenCode Go 建议客户端带自己的 UA 和稳定会话 id，便于路由与缓存。 */
const OPENCODE_SESSION = randomUUID()

function openCodeHeaders(): Record<string, string> {
  return {
    'user-agent': 'knowledge-graph/0.1.0',
    'x-opencode-session': OPENCODE_SESSION,
  }
}

/**
 * 把 `<连接名>:<模型>` 解析成 AI SDK 的 LanguageModel。
 *
 * 连接名是用户自己起的，和底层 provider 解耦 —— 所以两个连接可以各自
 * 有一个同名的模型，ref 依然是不同的。
 */
export function resolveModel(modelRef: string, runtime: AiRuntime): LanguageModel {
  const { provider: name, model } = splitModelRef(modelRef)
  const connection = findConnection(runtime, name)
  if (!connection) {
    const names = runtime.connections.map((item) => item.name).join(', ') || '（无）'
    throw new Error(`找不到名为「${name}」的 API 连接。已配置：${names}`)
  }

  const provider = connection.provider
  const apiKey = connectionApiKey(connection)
  if (!apiKey) {
    throw new Error(`连接「${name}」还没有配置 API Key`)
  }

  const base = normalizeBaseUrl(connection.baseUrl)
  const withBase = <T extends Record<string, unknown>>(options: T): T =>
    base ? ({ ...options, baseURL: base } as T) : options

  switch (provider) {
    case 'anthropic':
      return createAnthropic(withBase({ apiKey }))(model)
    case 'openai':
      return createOpenAI(withBase({ apiKey }))(model)
    case 'deepseek':
      return createDeepSeek(withBase({ apiKey }))(model)
    case 'alibaba':
      // Qwen-VL 走兼容模式更稳（image_url + data URI）
      if (/vl/i.test(model)) {
        const vlBase = base?.includes('/compatible-mode/')
          ? base
          : 'https://dashscope.aliyuncs.com/compatible-mode/v1'
        return createOpenAICompatible({ name: 'alibaba-vl', apiKey, baseURL: vlBase })(model)
      }
      return createAlibaba(withBase({ apiKey }))(model)
    case 'google':
      return createGoogleGenerativeAI(withBase({ apiKey }))(model)
    case 'xai':
      return createXai(withBase({ apiKey }))(model)
    case 'moonshotai':
      return createMoonshotAI(withBase({ apiKey }))(model)
    case 'zhipu':
      return createOpenAICompatible({
        name: 'zhipu',
        apiKey,
        baseURL: base || 'https://open.bigmodel.cn/api/paas/v4',
      })(model)
    case 'opencode-go':
      return createOpenAICompatible({
        name: 'opencode-go',
        apiKey,
        baseURL: base || 'https://opencode.ai/inference/go/openai/v1',
        headers: openCodeHeaders(),
      })(model)
    case 'openai-compatible': {
      if (!base) {
        throw new Error(`连接「${name}」是自定义兼容协议，必须填写 Base URL`)
      }
      return createOpenAICompatible({ name, apiKey, baseURL: base })(model)
    }
    default:
      throw new Error(`连接「${name}」的协议「${provider}」暂不支持`)
  }
}

const QUOTA_PATTERN = /quota|insufficient|balance|额度|余额|rate.?limit|too many requests/i

/** 额度 / 限流类错误——这类才值得换一个模型重试。 */
export function isQuotaError(error: unknown): boolean {
  const e = error as {
    statusCode?: number
    message?: string
    responseBody?: string
    cause?: { statusCode?: number; message?: string; responseBody?: string }
  }
  const status = e?.statusCode ?? e?.cause?.statusCode
  if (status === 402 || status === 429) return true
  const text = [e?.message, e?.cause?.message, e?.responseBody, e?.cause?.responseBody]
    .filter(Boolean)
    .join(' ')
  return QUOTA_PATTERN.test(text)
}

/** 给用户看的切换原因，避免把所有回退都说成「额度不足」。 */
export function fallbackReason(error: unknown): string {
  const message = [
    (error as { message?: string })?.message,
    (error as { cause?: { message?: string } })?.cause?.message,
    String(error ?? ''),
  ]
    .filter(Boolean)
    .join(' ')
  if (/EMPTY_MODEL_OUTPUT|没有返回内容|空内容/i.test(message)) return '模型没有返回内容'
  if (/quota|insufficient|balance|额度|余额/i.test(message)) return '模型额度不足'
  if (/429|rate.?limit|too many requests|限流/i.test(message)) return '模型限流'
  return '模型调用失败'
}

/** 主模型额度用尽时的备用文本模型（优先别的可用连接）。 */
export function textFallbackRefs(runtime: AiRuntime, primary: string): string[] {
  const primaryName = primary.split(':')[0]
  const out: string[] = []
  for (const connection of runtime.connections) {
    if (connection.name === primaryName) continue
    if (!isConnectionUsable(connection)) continue
    const preferred =
      connection.provider === 'alibaba'
        ? 'qwen3.8-flash'
        : connection.provider === 'deepseek'
          ? 'deepseek-flash'
          : connection.provider === 'opencode-go'
            ? 'deepseek-v4.1-flash'
            : providerInfo(connection.provider)?.models[0]
    if (!preferred) continue
    const ref = `${connection.name}:${preferred}`
    if (ref !== primary && !out.includes(ref)) out.push(ref)
  }
  return out
}

/**
 * 自动挑一个视觉模型：优先百炼的 qwen3-vl-flash（中文 OCR 和图表性价比最高），
 * 其次 OpenCode Go 的 Gemini，再次智谱的 GLM-V。
 */
export function pickVisionModel(runtime: AiRuntime): string | null {
  const pick = (provider: string, model: string): string | null => {
    const connection = runtime.connections.find(
      (item) => item.provider === provider && isConnectionUsable(item),
    )
    return connection ? `${connection.name}:${model}` : null
  }
  return (
    pick('alibaba', 'qwen3-vl-flash') ??
    pick('opencode-go', 'gemini-4-argon') ??
    pick('zhipu', 'glm-5v-turbo') ??
    null
  )
}
