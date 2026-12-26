import { recordUsage } from '../desk.js'
import { generateObject, generateText, streamText } from 'ai'
import type { z } from 'zod'

import type { Db } from '../db/db.js'
import { sha256 } from '../util/hash.js'
import {
  isQuotaError,
  resolveModel,
  textFallbackRefs,
  type AiRuntime,
} from './models.js'

export interface LlmRequest<T> {
  sourceId?:string
  db: Db
  modelRef: string
  runtime: AiRuntime
  promptVersion: string
  schema: z.ZodType<T>
  system?: string
  prompt: string
  temperature?: number
  /** 输出上限，防止长片段被截断 */
  maxOutputTokens?: number
  /** 单次模型调用的超时；默认 120 秒 */
  timeoutMs?: number
  noCache?: boolean
  /** 输出为空时是否切换备用模型；默认 true。 */
  fallbackOnEmpty?: boolean
  /**
   * 推理强度。默认 'none'：DeepSeek/Qwen 这类模型的思考过程也算输出 token，
   * 长提示下经常把预算全部花在 reasoning 上，正文变成空字符串。
   */
  reasoning?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'provider-default'
  coerce?: (raw: unknown) => unknown
  /** 主模型额度不足、切换备用模型时通知调用方 */
  onModelChange?: (from: string, to: string, error: unknown) => void
}

function stripFences(text: string): string {
  return text
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim()
}

/** 从第一个括号开始，截到与之配对的收尾括号；截断时返回剩余部分。 */
function balancedSlice(text: string): string {
  const start = text.search(/[[{]/)
  if (start < 0) return ''
  const opener = text[start]
  const closer = opener === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === opener) depth++
    else if (ch === closer) {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return text.slice(start)
}

/**
 * 修模型输出的常见 JSON 毛病：
 * - 字符串内部没转义的双引号（中文内容里很常见）
 * - 字符串里的裸换行
 * - 尾随逗号
 * - 被截断的括号
 */
function repairJson(input: string): string {
  const out: string[] = []
  const stack: string[] = []
  let inString = false
  let escaped = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (inString) {
      if (escaped) {
        escaped = false
        out.push(ch)
        continue
      }
      if (ch === '\\') {
        escaped = true
        out.push(ch)
        continue
      }
      if (ch === '"') {
        let j = i + 1
        while (j < input.length && /\s/.test(input[j]!)) j++
        const next = input[j]
        if (
          next === undefined ||
          next === ',' ||
          next === '}' ||
          next === ']' ||
          next === ':'
        ) {
          inString = false
          out.push(ch)
        } else {
          out.push('\\"')
        }
        continue
      }
      if (ch === '\n') {
        out.push('\\n')
        continue
      }
      if (ch === '\r') {
        out.push('\\r')
        continue
      }
      if (ch === '\t') {
        out.push('\\t')
        continue
      }
      out.push(ch)
      continue
    }

    if (ch === '"') {
      inString = true
      out.push(ch)
      continue
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch)
      out.push(ch)
      continue
    }
    if (ch === '}' || ch === ']') {
      stack.pop()
      out.push(ch)
      continue
    }
    out.push(ch)
  }

  if (inString) out.push('"')
  let joined = out.join('').replace(/,\s*([}\]])/g, '$1').replace(/,\s*$/, '')
  while (stack.length > 0) {
    joined += stack.pop() === '{' ? '}' : ']'
  }
  return joined
}

export function extractJson(text: string): unknown {
  const cleaned = stripFences(text)
  const candidates = [cleaned, balancedSlice(cleaned)]
  const arrayStart = cleaned.indexOf('[')
  const arrayEnd = cleaned.lastIndexOf(']')
  if (arrayStart >= 0 && arrayEnd > arrayStart) {
    candidates.push(cleaned.slice(arrayStart, arrayEnd + 1))
  }

  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      return JSON.parse(candidate)
    } catch {
      /* 继续尝试修复 */
    }
    try {
      return JSON.parse(repairJson(candidate))
    } catch {
      /* 继续下一个候选 */
    }
  }

  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start >= 0 && end > start) {
    throw new Error(
      `模型没有返回合法 JSON（${cleaned.slice(Math.max(0, end - 80), end + 1)}）`,
    )
  }
  throw new Error('模型没有返回 JSON')
}

/** OpenAI 兼容类端点支持 JSON mode，能从源头保证输出是合法 JSON。 */
function jsonModeOptions<T>(
  req: LlmRequest<T>,
  modelRef: string,
): Record<string, { response_format: { type: 'json_object' } }> | undefined {
  const name = modelRef.split(':')[0] ?? ''
  const model = modelRef.slice(name.length + 1)
  const provider = req.runtime.connections.find((item) => item.name === name)?.provider
  const responseFormat = {
    response_format: { type: 'json_object' as const },
  }
  if (provider === 'openai-compatible') return { [name]: responseFormat }
  if (provider === 'opencode-go') return { 'opencode-go': responseFormat }
  if (provider === 'zhipu') return { zhipu: responseFormat }
  if (provider === 'deepseek' || provider === 'alibaba' || provider === 'moonshotai') {
    return { [provider]: responseFormat }
  }
  if (provider === 'alibaba' && /vl/i.test(model)) return { 'alibaba-vl': responseFormat }
  return undefined
}

function firstIssue(error: unknown): string {
  const issues = (error as { issues?: Array<{ path?: Array<string | number>; message?: string }> })
    ?.issues
  const issue = issues?.[0]
  if (issue) {
    const path = issue.path?.join('.') ?? ''
    return path ? `${path}: ${issue.message ?? ''}` : (issue.message ?? '')
  }
  return String(error instanceof Error ? error.message : error).slice(0, 200)
}

function parseObject<T>(req: LlmRequest<T>, raw: unknown): T {
  const shaped = req.coerce ? req.coerce(raw) : raw
  try {
    return req.schema.parse(shaped) as T
  } catch (error) {
    throw new Error(`模型返回格式不符合要求（${firstIssue(error)}）`)
  }
}

const MODEL_TIMEOUT_MS = 120_000

let lastCachePruneAt = 0
const CACHE_TTL_MS = 90 * 24 * 3600_000

/** 清掉 90 天前的 LLM 缓存；10 分钟内最多执行一次。 */
export function pruneLlmCache(db: Db): void {
  const now = Date.now()
  if (now - lastCachePruneAt < 10 * 60_000) return
  lastCachePruneAt = now
  db.run('DELETE FROM llm_cache WHERE created_at < ?', now - CACHE_TTL_MS)
}

function isTruncated(result: { finishReason?: string; text?: string }): boolean {
  return result.finishReason === 'length' && !(result.text ?? '').trim()
}

function isEmptyOutput(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.includes('EMPTY_MODEL_OUTPUT') ||
      error.message.includes('MODEL_OUTPUT_TRUNCATED'))
  )
}

function statusOf(error: unknown): number | undefined {
  const e = error as { statusCode?: number; cause?: { statusCode?: number } }
  return e?.statusCode ?? e?.cause?.statusCode
}

async function retryRateLimit<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (statusOf(error) !== 429) throw error
    await new Promise((resolve) => setTimeout(resolve, 1500))
    return run()
  }
}

async function textPath<T>(req: LlmRequest<T>, modelRef: string): Promise<T> {
  const model = resolveModel(modelRef, req.runtime)
  const providerOptions = jsonModeOptions(req, modelRef)
  const basePrompt = `${req.prompt}\n\n只输出 json，不要输出任何解释或代码块标记。字段名必须与示例完全一致。`
  let lastError: unknown

  // 模型偶尔会输出坏 JSON（多半是字符串里的引号没转义）。给它一次重来的机会。
  for (let round = 0; round < 2; round++) {
    const result = await retryRateLimit(() =>
      generateText({
        model,
        system: req.system,
        prompt:
          round === 0
            ? basePrompt
            : `${basePrompt}\n\n上一次输出不是合法 JSON。请重新输出完整 JSON：字符串内部的引号要转义，不要尾随逗号，不要截断。`,
        temperature: req.temperature ?? 0,
        maxOutputTokens: req.maxOutputTokens,
        reasoning: req.reasoning ?? 'none',
        ...(providerOptions ? { providerOptions } : {}),
        abortSignal: AbortSignal.timeout(req.timeoutMs ?? MODEL_TIMEOUT_MS),
      }),
    )
    recordUsage(req.db,modelRef,req.promptVersion,result.usage,req.sourceId)
    if (!result.text.trim()) {
      throw new Error(isTruncated(result) ? 'MODEL_OUTPUT_TRUNCATED' : 'EMPTY_MODEL_OUTPUT')
    }
    try {
      return parseObject(req, extractJson(result.text))
    } catch (error) {
      lastError = error
      const message = error instanceof Error ? error.message : String(error)
      if (!/JSON|格式不符合要求/i.test(message)) throw error
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

async function attempt<T>(req: LlmRequest<T>, modelRef: string): Promise<T> {
  const connectionName = modelRef.split(':')[0] ?? ''
  const connection = req.runtime.connections.find((item) => item.name === connectionName)
  const provider = connection?.provider ?? ''

  // 这些协议对 structured output 支持不完整：先失败再重试等于双倍耗时
  const preferText =
    provider === 'openai-compatible' || provider === 'opencode-go' || provider === 'zhipu'
  if (preferText) return textPath(req, modelRef)

  const model = resolveModel(modelRef, req.runtime)
  try {
    const result = await retryRateLimit(() =>
      generateObject({
        model,
        schema: req.schema,
        system: req.system,
        prompt: req.prompt,
        temperature: req.temperature ?? 0,
        maxOutputTokens: req.maxOutputTokens,
        reasoning: req.reasoning ?? 'none',
        abortSignal: AbortSignal.timeout(req.timeoutMs ?? MODEL_TIMEOUT_MS),
      }),
    )
    recordUsage(req.db,modelRef,req.promptVersion,result.usage,req.sourceId)
    return result.object as T
  } catch (error) {
    const anyError = error as {
      text?: string
      statusCode?: number
      cause?: { text?: string; statusCode?: number }
    }
    if (anyError.statusCode || anyError.cause?.statusCode) throw error

    const rawText =
      typeof anyError.text === 'string'
        ? anyError.text
        : typeof anyError.cause?.text === 'string'
          ? anyError.cause.text
          : ''
    if (rawText.trim()) {
      try {
        return parseObject(req, extractJson(rawText))
      } catch {
        /* 继续走纯文本 */
      }
    }
    return textPath(req, modelRef)
  }
}

/** 生成纯文本（不包 JSON），用于长文写作；失败/空输出时切备用模型。 */
export async function generateMarkdown(req: {
  db: Db
  runtime: AiRuntime
  modelRef: string
  system?: string
  prompt: string
  maxOutputTokens?: number
  timeoutMs?: number
  reasoning?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'provider-default'
  onModelChange?: (from: string, to: string, error: unknown) => void
}): Promise<string> {
  const candidates = [req.modelRef, ...textFallbackRefs(req.runtime, req.modelRef)]
  let lastError: unknown

  for (const [index, modelRef] of candidates.entries()) {
    try {
      const model = resolveModel(modelRef, req.runtime)
      const result = await retryRateLimit(() =>
        generateText({
          model,
          system: req.system,
          prompt: req.prompt,
          temperature: 0,
          maxOutputTokens: req.maxOutputTokens ?? 6000,
          reasoning: req.reasoning ?? 'none',
          abortSignal: AbortSignal.timeout(req.timeoutMs ?? 90_000),
        }),
      )
      recordUsage(req.db,modelRef,'markdown',result.usage)
      const text = result.text.trim()
      if (text) checkTextFinish(result.finishReason)
      if (!text) {
        throw new Error(
          result.finishReason === 'length'
            ? 'MODEL_OUTPUT_TRUNCATED'
            : 'EMPTY_MODEL_OUTPUT',
        )
      }
      return text
    } catch (error) {
      lastError = error
      const next = candidates[index + 1]
      const emptyOutput = isEmptyOutput(error)
      if (!next || (!isQuotaError(error) && !emptyOutput)) throw error
      req.onModelChange?.(
        modelRef,
        next,
        emptyOutput ? new Error('模型返回空内容') : error,
      )
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/** Some providers close the stream normally even when they truncate the content. */
export function checkTextFinish(reason?: string) {
  if (reason === 'length') throw new Error('模型输出达到上限，文字已截断，请缩短内容后重试')
  if (reason === 'content-filter') throw new Error('模型未能输出完整内容，请调整请求后重试')
  if (reason === 'error' || reason === 'interrupted' || reason === 'tool-calls') {
    throw new Error('模型生成中断，请重试')
  }
}

/** 流式生成纯文本（不包 JSON），用于长文写作，降低首字延迟。 */
export async function streamMarkdown(req: {
  db: Db
  runtime: AiRuntime
  modelRef: string
  system?: string
  prompt: string
  maxOutputTokens?: number
  timeoutMs?: number
  reasoning?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'provider-default'
  onDelta?: (delta: string) => void
  onModelChange?: (from: string, to: string, error: unknown) => void
}): Promise<string> {
  const candidates = [req.modelRef, ...textFallbackRefs(req.runtime, req.modelRef)]
  let lastError: unknown

  for (const [index, modelRef] of candidates.entries()) {
    let emitted = false
    try {
      const model = resolveModel(modelRef, req.runtime)
      const result = streamText({
        model,
        system: req.system,
        prompt: req.prompt,
        temperature: 0,
        maxOutputTokens: req.maxOutputTokens ?? 6000,
        reasoning: req.reasoning ?? 'none',
        abortSignal: AbortSignal.timeout(req.timeoutMs ?? 90_000),
      })
      let full = ''
      for await (const chunk of result.textStream) {
        if (!chunk) continue
        emitted = true
        full += chunk
        req.onDelta?.(chunk)
      }
      recordUsage(req.db,modelRef,'write',await Promise.resolve(result.totalUsage).catch(()=>undefined))
      const text = full.trim()
      const finishReason = await result.finishReason
      if (text) checkTextFinish(finishReason)
      if (!text) {
        throw new Error(
          finishReason === 'length' ? 'MODEL_OUTPUT_TRUNCATED' : 'EMPTY_MODEL_OUTPUT',
        )
      }
      return text
    } catch (error) {
      lastError = error
      const next = candidates[index + 1]
      const emptyOutput = isEmptyOutput(error)
      if (emitted || !next || (!isQuotaError(error) && !emptyOutput)) throw error
      req.onModelChange?.(
        modelRef,
        next,
        emptyOutput ? new Error('模型返回空内容') : error,
      )
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/** 结构化生成 + 按内容哈希缓存；额度不足时自动切备用模型。 */
export async function generateJson<T>(req: LlmRequest<T>): Promise<T> {
  const key = sha256([req.modelRef, req.promptVersion, req.system ?? '', req.prompt].join('\u0000'))

  if (!req.noCache) {
    const cached = req.db.get<{ response: string }>(
      'SELECT response FROM llm_cache WHERE cache_key = ?',
      key,
    )
    if (cached) {
      recordUsage(req.db,req.modelRef,req.promptVersion,undefined,req.sourceId,true)
      return JSON.parse(cached.response) as T
    }
  }

  const candidates = [req.modelRef, ...textFallbackRefs(req.runtime, req.modelRef)]
  let lastError: unknown

  for (const [index, modelRef] of candidates.entries()) {
    try {
      const object = await attempt(req, modelRef)
      // 备用模型的答案不能写进主模型的缓存键，否则切回主模型后仍命中旧答案
      if (modelRef === req.modelRef) {
        req.db.run(
          `INSERT INTO llm_cache (cache_key, provider, model, response, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(cache_key) DO UPDATE SET response = excluded.response`,
          key,
          modelRef.split(':')[0] ?? 'unknown',
          modelRef,
          JSON.stringify(object),
          Date.now(),
        )
        pruneLlmCache(req.db)
      }
      return object
    } catch (error) {
      lastError = error
      const next = candidates[index + 1]
      const emptyOutput = isEmptyOutput(error)
      const canFallbackOnEmpty = emptyOutput && req.fallbackOnEmpty !== false
      if (
        !next ||
        (!isQuotaError(error) && !canFallbackOnEmpty)
      ) {
        throw error
      }
      console.warn(
        '[model] fallback',
        modelRef,
        '->',
        next,
        error instanceof Error ? error.message : String(error),
      )
      req.onModelChange?.(
        modelRef,
        next,
        emptyOutput ? new Error('模型返回空内容') : error,
      )
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}
