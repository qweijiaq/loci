import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { safeStorage } from 'electron'

import { PROVIDERS, PROVIDER_DEFAULT_BASE, normalizeBaseUrl, providerInfo } from '../core/ai/catalog.js'
import { resolveApiKey, type AiRuntime, type ConnectionConfig } from '../core/ai/models.js'
import { settingsPath } from '../core/util/paths.js'
import { ulid } from '../core/util/id.js'
import type {
  ConcurrencySettings,
  ConnectionInput,
  ConnectionPublic,
  PublicSettings,
  SettingsPatch,
} from '../shared/protocol.js'
import type { AppTheme, SearchProvider } from '../shared/models.js'

interface StoredConnection {
  id: string
  name: string
  provider: string
  baseUrl: string
  /** safeStorage 加密后的 Key；空字符串表示走环境变量 */
  apiKeyEnc: string
  /** 用户手动补充的模型 id */
  models: string[]
  enabled: boolean
}

interface StoredSettings {
  version: 2
  fastModel: string
  strongModel: string
  demoMode: boolean
  asrWorkspace: string
  theme: AppTheme
  ocr: boolean
  autoTranslate: boolean
  autoLink: boolean
  asrModel: string
  lanCapture: boolean
  /** 本机采集服务的访问 token，首次启动自动生成 */
  captureToken: string
  weeklyBriefEnabled: boolean
  weeklyBriefDay: number
  weeklyBriefHour: number
  weeklyBriefExport: 'none' | 'docx' | 'pdf' | 'both'
  lastWeeklyBriefAt: number | null
  discoveryEnabled: boolean
  autoResearch: boolean
  preferChinese: boolean
  interestTech: boolean
  interestGrowth: boolean
  interestHealth: boolean
  discoveryCategories: string[]
  discoveryTags: string[]
  discoveryHour: number
  discoveryLimit: number
  discoveryFeeds: string[]
  searchProvider: SearchProvider
  searchApiKeyEnc: string
  lastDiscoveryAt: number | null
  autoBackupEnabled: boolean
  autoBackupDir: string
  lastAutoBackupAt: number | null
  /** 分享到七牛：AccessKey / SecretKey 走 safeStorage 加密，其余是公开信息 */
  shareQiniuAkEnc: string
  shareQiniuSkEnc: string
  shareQiniuBucket: string
  shareQiniuDomain: string
  shareQiniuPrefix: string
  concurrency: ConcurrencySettings
  connections: StoredConnection[]
  legacyUpgradedAt?: number | null
  digestRepairedAt?: number | null
}

/** v1 的旧结构，只用于迁移 */
interface LegacySettings {
  fastModel?: string
  strongModel?: string
  demoMode?: boolean
  asrWorkspace?: string
  keys?: Record<string, string>
  baseUrls?: Record<string, string>
}

const DEFAULTS: StoredSettings = {
  version: 2,
  fastModel: process.env.KG_FAST_MODEL?.trim() || 'deepseek:deepseek-flash',
  strongModel: process.env.KG_STRONG_MODEL?.trim() || 'anthropic:claude-sonnet-5-5',
  demoMode: process.env.KG_MOCK === '1',
  asrWorkspace: process.env.DASHSCOPE_WORKSPACE?.trim() || '',
  theme: 'system',
  ocr: process.env.KG_OCR === '1',
  autoTranslate: true,
  autoLink: true,
  asrModel: 'qwen3-asr-flash',
  lanCapture: false,
  captureToken: '',
  weeklyBriefEnabled: false,
  weeklyBriefDay: 1,
  weeklyBriefHour: 9,
  weeklyBriefExport: 'none',
  lastWeeklyBriefAt: null,
  discoveryEnabled: false,
  autoResearch: false,
  preferChinese: true,
  interestTech: true,
  interestGrowth: true,
  interestHealth: true,
  discoveryCategories: ['tech', 'growth', 'health'],
  discoveryTags: [],
  discoveryHour: 9,
  discoveryLimit: 2,
  discoveryFeeds: [],
  searchProvider: 'none',
  searchApiKeyEnc: '',
  lastDiscoveryAt: null,
  autoBackupEnabled: false,
  autoBackupDir: '',
  lastAutoBackupAt: null,
  shareQiniuAkEnc: '',
  shareQiniuSkEnc: '',
  shareQiniuBucket: '',
  shareQiniuDomain: '',
  shareQiniuPrefix: 'loci',
  concurrency: {
    docs: clampInt(process.env.KG_DOC_CONCURRENCY, 2, 1, 8),
    extracts: clampInt(process.env.KG_EXTRACT_CONCURRENCY, 4, 1, 12),
    backfill: clampInt(process.env.KG_BACKFILL_CONCURRENCY, 2, 1, 8),
  },
  connections: [],
  legacyUpgradedAt: null,
  digestRepairedAt: null,
}

function normalizeCategories(values: unknown): string[] {
  if (!Array.isArray(values)) return [...DEFAULTS.discoveryCategories]
  const allowed = new Set([
    'tech', 'ai', 'systems', 'product', 'growth', 'health', 'science', 'humanities',
  ])
  const result = values
    .filter((value): value is string => typeof value === 'string')
    .filter((value) => allowed.has(value))
  return result.length > 0 ? Array.from(new Set(result)) : []
}

function normalizeTags(values: unknown): string[] {
  if (!Array.isArray(values)) return []
  return Array.from(
    new Set(
      values
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim().replace(/^#/, ''))
        .filter((value) => value.length >= 2 && value.length <= 24),
    ),
  ).slice(0, 12)
}

function normalizeFeedUrls(feeds: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of feeds) {
    const value = raw.trim()
    if (!value) continue
    try {
      const url = new URL(value)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
      const normalized = url.toString()
      if (seen.has(normalized)) continue
      seen.add(normalized)
      result.push(normalized)
    } catch {
      /* 非 URL 直接忽略 */
    }
    if (result.length >= 20) break
  }
  return result
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, Math.round(parsed)))
}

let cache: StoredSettings | null = null
let settingsRevision = 0

export function loadDotEnv(): void {
  // 打包后 cwd 不可靠，同时基于模块目录向上找
  const moduleDir = typeof __dirname === 'string' ? __dirname : process.cwd()
  const candidates = [
    path.join(process.cwd(), '.env'),
    path.join(moduleDir, '..', '.env'),
    path.join(moduleDir, '..', '..', '.env'),
    path.join(moduleDir, '..', '..', '..', '.env'),
  ]
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue
    seen.add(candidate)
    try {
      const content = fs.readFileSync(candidate, 'utf8')
      for (const line of content.split('\n')) {
        const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
        if (!match) continue
        const key = match[1]
        const value = (match[2] ?? '').replace(/^["']|["']$/g, '')
        if (key && value && !process.env[key]) process.env[key] = value
      }
      break
    } catch {
      /* no .env */
    }
  }
}

function envConnections(): StoredConnection[] {
  const list: StoredConnection[] = []
  for (const provider of PROVIDERS) {
    if (process.env[provider.envKey]?.trim()) {
      list.push({
        id: ulid(),
        name: provider.id,
        provider: provider.id,
        baseUrl: '',
        apiKeyEnc: '',
        models: [],
        enabled: true,
      })
    }
  }
  return list
}

function migrateLegacy(legacy: LegacySettings): StoredConnection[] {
  const connections: StoredConnection[] = []
  const keys = legacy.keys ?? {}
  const baseUrls = legacy.baseUrls ?? {}
  const seen = new Set<string>()
  const signatures = new Set<string>()

  for (const [provider, encoded] of Object.entries(keys)) {
    if (!encoded) continue
    let resolvedProvider = provider
    let baseUrl = normalizeBaseUrl(baseUrls[provider])
    let name = provider

    // v1 里用自定义 provider 接 OpenCode Go 的，自动升级成内置协议
    if (provider === 'openai-compatible' && baseUrl.includes('opencode.ai/inference')) {
      resolvedProvider = 'opencode-go'
      baseUrl = 'https://opencode.ai/inference/go/openai/v1'
      name = 'opencode-go'
    }

    // 同一个端点 + 同一个 Key 的重复连接直接跳过
    const signature = `${resolvedProvider}|${baseUrl}|${encoded}`
    if (signatures.has(signature)) continue
    signatures.add(signature)

    if (seen.has(name)) name = `${name}-2`
    seen.add(name)

    connections.push({
      id: ulid(),
      name,
      provider: resolvedProvider,
      baseUrl,
      apiKeyEnc: encoded,
      models: [],
      enabled: true,
    })
  }

  // 补上只存在于环境变量里的 provider
  for (const item of envConnections()) {
    if (seen.has(item.name)) continue
    seen.add(item.name)
    connections.push(item)
  }

  return connections
}

/** 纠正明显不匹配的端点（例如给百炼连接填了 OpenCode Go 的地址）。 */
function healConnectionBases(stored: StoredSettings): boolean {
  let changed = false
  for (const connection of stored.connections) {
    if (
      connection.provider !== 'opencode-go' &&
      connection.baseUrl.includes('opencode.ai/inference')
    ) {
      connection.baseUrl = PROVIDER_DEFAULT_BASE[connection.provider] ?? ''
      changed = true
    }
  }
  return changed
}

/** 去掉完全重复的连接（同协议 + 同端点 + 同 Key），并修正模型 ref。 */
function dedupeConnections(stored: StoredSettings): boolean {
  const kept: StoredConnection[] = []
  const signatures = new Map<string, string>()
  const rename = new Map<string, string>()

  for (const connection of stored.connections) {
    const signature = `${connection.provider}|${connection.baseUrl}|${connection.apiKeyEnc}`
    const existing = signatures.get(signature)
    if (existing) {
      rename.set(connection.name, existing)
      continue
    }
    signatures.set(signature, connection.name)
    kept.push(connection)
  }

  if (rename.size === 0) return false
  stored.connections = kept

  const rewrite = (ref: string) => {
    const index = ref.indexOf(':')
    if (index < 0) return ref
    const name = ref.slice(0, index)
    const replacement = rename.get(name)
    return replacement ? `${replacement}${ref.slice(index)}` : ref
  }
  stored.fastModel = rewrite(stored.fastModel)
  stored.strongModel = rewrite(stored.strongModel)
  return true
}

function isUsableConnection(connection: StoredConnection): boolean {
  return (
    connection.enabled &&
    Boolean(decryptKey(connection.apiKeyEnc) || resolveApiKey(connection.provider))
  )
}

function defaultModelRef(stored: StoredSettings): string | undefined {
  for (const connection of stored.connections) {
    if (!isUsableConnection(connection)) continue
    const model = connection.models[0] ?? providerInfo(connection.provider)?.models[0]
    if (model) return `${connection.name}:${model}`
  }
  return undefined
}

function refUsable(stored: StoredSettings, ref: string): boolean {
  const index = ref.indexOf(':')
  if (index < 0) return false
  const name = ref.slice(0, index)
  const connection = stored.connections.find((item) => item.name === name)
  return Boolean(connection && isUsableConnection(connection))
}

function repairModelRefs(stored: StoredSettings): boolean {
  const fallback = defaultModelRef(stored)
  if (!fallback) return false
  let repaired = false
  if (!refUsable(stored, stored.fastModel)) {
    stored.fastModel = fallback
    repaired = true
  }
  if (!refUsable(stored, stored.strongModel)) {
    stored.strongModel = fallback
    repaired = true
  }
  return repaired
}

export function readSettings(): StoredSettings {
  if (cache) return cache

  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) as
      | Partial<StoredSettings>
      | LegacySettings

    if (raw && (raw as StoredSettings).version === 2 && Array.isArray((raw as StoredSettings).connections)) {
      const stored = raw as StoredSettings
      cache = {
        ...DEFAULTS,
        ...stored,
        discoveryCategories: normalizeCategories(stored.discoveryCategories),
        discoveryTags: normalizeTags(stored.discoveryTags),
        connections: stored.connections.map((connection) => ({
          ...connection,
          baseUrl: normalizeBaseUrl(connection.baseUrl),
          models: Array.isArray(connection.models) ? connection.models : [],
        })),
      }
      if (healConnectionBases(cache)) writeSettings(cache)
      if (dedupeConnections(cache)) writeSettings(cache)
      if (migrateLegacyEncryptedKeys(cache)) writeSettings(cache)
    } else {
      const legacy = raw as LegacySettings
      cache = {
        ...DEFAULTS,
        fastModel: legacy.fastModel?.trim() || DEFAULTS.fastModel,
        strongModel: legacy.strongModel?.trim() || DEFAULTS.strongModel,
        demoMode: typeof legacy.demoMode === 'boolean' ? legacy.demoMode : DEFAULTS.demoMode,
        asrWorkspace: legacy.asrWorkspace?.trim() || DEFAULTS.asrWorkspace,
        connections: migrateLegacy(legacy),
      }
      writeSettings(cache)
    }
  } catch {
    cache = loadBackupSettings() ?? { ...DEFAULTS, connections: envConnections() }
    writeSettings(cache)
  }

  if (cache.connections.length === 0) {
    const fromEnv = envConnections()
    if (fromEnv.length > 0) {
      cache.connections = fromEnv
      writeSettings(cache)
    }
  }

  // 修复指向不存在 / 不可用连接的模型 ref
  if (repairModelRefs(cache)) writeSettings(cache)

  return cache
}

/** 主文件损坏时从 .bak 恢复上一版设置（含 API Key），避免整体回退 DEFAULTS。 */
function loadBackupSettings(): StoredSettings | null {
  try {
    const raw = JSON.parse(fs.readFileSync(`${settingsPath()}.bak`, 'utf8')) as Partial<StoredSettings>
    if (raw && raw.version === 2 && Array.isArray(raw.connections)) {
      return {
        ...DEFAULTS,
        ...raw,
        discoveryCategories: normalizeCategories(raw.discoveryCategories),
        discoveryTags: normalizeTags(raw.discoveryTags),
        connections: raw.connections.map((connection) => ({
          ...connection,
          baseUrl: normalizeBaseUrl(connection.baseUrl),
          models: Array.isArray(connection.models) ? connection.models : [],
        })),
      }
    }
  } catch {
    /* 没有可用备份 */
  }
  return null
}

/** 先留 .bak，再经临时文件原子替换，避免写一半崩溃丢全部设置。 */
export function writeSettings(next: StoredSettings): void {
  const target = settingsPath()
  if (fs.existsSync(target)) fs.copyFileSync(target, `${target}.bak`)
  const temp = `${target}.tmp`
  try {
    fs.writeFileSync(temp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temp, target)
  } catch (error) {
    try { fs.unlinkSync(temp) } catch { /* 临时文件未创建 */ }
    throw error
  }
  // 确认原子替换成功后再更新运行时，失败不能影响下次保存或已生效的连接。
  cache = next
  settingsRevision += 1
}

export function encryptKey(value: string): string {
  if (!value) return ''
  if (safeStorage.isEncryptionAvailable()) {
    return safeStorage.encryptString(value).toString('base64')
  }
  return Buffer.from(value, 'utf8').toString('base64')
}

// 旧版（Second Brain / "Knowledge Graph"）用 Chromium OSCrypt 加密：
// v10 前缀 + AES-128-CBC，密钥 = PBKDF2(钥匙串里的密码, "saltysalt", 1003, 16)。
// 应用改名为 Loci 后 safeStorage 换了钥匙串名，无法再解开旧密文，这里做一次性回退。
const LEGACY_SAFE_STORAGE_SERVICES = ['Knowledge Graph Safe Storage', 'Second Brain Safe Storage']

function legacyOsCryptKey(): Buffer | null {
  if (process.platform !== 'darwin') return null
  for (const service of LEGACY_SAFE_STORAGE_SERVICES) {
    try {
      const password = execFileSync('security', ['find-generic-password', '-s', service, '-w'], {
        encoding: 'utf8',
        timeout: 4000,
      }).trim()
      if (password) return crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1')
    } catch {
      // 没有这条旧钥匙串，继续找下一条
    }
  }
  return null
}

function decryptLegacyOsCrypt(encoded: string): string {
  const key = legacyOsCryptKey()
  if (!key) return ''
  try {
    const buf = Buffer.from(encoded, 'base64')
    if (buf.subarray(0, 3).toString('latin1') !== 'v10') return ''
    const iv = buf.subarray(3, 19)
    const payload = buf.subarray(19)
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv)
    return Buffer.concat([decipher.update(payload), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

export function decryptKey(encoded: string): string {
  if (!encoded) return ''
  if (safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(encoded, 'base64'))
    } catch {
      // 落到旧钥匙串回退
    }
  }
  const legacy = decryptLegacyOsCrypt(encoded)
  if (legacy) return legacy
  try {
    return Buffer.from(encoded, 'base64').toString('utf8')
  } catch {
    return ''
  }
}

/** 若某条连接的 Key 是靠旧钥匙串才解开的，就地用当前 safeStorage 重新加密，避免每次启动都依赖旧钥匙串。 */
export function reencryptLegacyKey(encoded: string): string | null {
  if (!encoded || !safeStorage.isEncryptionAvailable()) return null
  try {
    safeStorage.decryptString(Buffer.from(encoded, 'base64'))
    return null // 新钥匙串可解，无需迁移
  } catch {
    // 继续尝试旧钥匙串
  }
  const plain = decryptLegacyOsCrypt(encoded)
  if (!plain) return null
  return safeStorage.encryptString(plain).toString('base64')
}

/** 启动时把旧钥匙串加密的 Key 就地迁移到当前 safeStorage；返回是否有改动。 */
function migrateLegacyEncryptedKeys(stored: StoredSettings): boolean {
  let changed = false
  for (const connection of stored.connections) {
    const fresh = reencryptLegacyKey(connection.apiKeyEnc)
    if (fresh && fresh !== connection.apiKeyEnc) {
      connection.apiKeyEnc = fresh
      changed = true
    }
  }
  return changed
}

function normalizeConcurrency(value?: Partial<ConcurrencySettings>): ConcurrencySettings {
  return {
    docs: clampInt(value?.docs, 2, 1, 8),
    extracts: clampInt(value?.extracts, 4, 1, 12),
    backfill: clampInt(value?.backfill, 2, 1, 8),
  }
}

export function getConcurrency(): ConcurrencySettings {
  return normalizeConcurrency(readSettings().concurrency)
}

let runtimeCache: { rev: number; runtime: AiRuntime } | null = null

export function getRuntime(): AiRuntime {
  // Demo mode must also apply to indirect calls (writing, searches and background work).
  // Explicit connection tests use connectionRuntime, without exposing tokens to the rest of the app.
  if (readSettings().demoMode) return { connections: [] }
  if (runtimeCache && runtimeCache.rev === settingsRevision) return runtimeCache.runtime
  const stored = readSettings()
  const connections: ConnectionConfig[] = stored.connections
    .filter((connection) => connection.enabled)
    .map((connection) => ({
      name: connection.name,
      provider: connection.provider,
      baseUrl: connection.baseUrl,
      apiKey: decryptKey(connection.apiKeyEnc),
    }))
  runtimeCache = { rev: settingsRevision, runtime: { connections } }
  return runtimeCache.runtime
}

function toPublic(connection: StoredConnection): ConnectionPublic {
  const plainKey = decryptKey(connection.apiKeyEnc)
  return {
    id: connection.id,
    name: connection.name,
    provider: connection.provider,
    baseUrl: connection.baseUrl,
    models: connection.models,
    enabled: connection.enabled,
    hasKey: Boolean(plainKey),
    usable: Boolean(plainKey || resolveApiKey(connection.provider)),
  }
}

export function webSearchConfig(): {
  provider: Exclude<SearchProvider, 'none'>
  apiKey: string
} | null {
  const stored = readSettings()
  if (stored.demoMode) return null
  if (
    stored.searchProvider !== 'brave' &&
    stored.searchProvider !== 'bing' &&
    stored.searchProvider !== 'serper' &&
    stored.searchProvider !== 'tavily'
  ) {
    return null
  }
  const apiKey = decryptKey(stored.searchApiKeyEnc ?? '')
  if (!apiKey) return null
  return { provider: stored.searchProvider, apiKey }
}

/** 分享用七牛配置（密钥已解密）。 */
export function shareQiniuConfig(): {
  accessKey: string
  secretKey: string
  bucket: string
  domain: string
  prefix: string
} {
  const stored = readSettings()
  return {
    accessKey: decryptKey(stored.shareQiniuAkEnc ?? ''),
    secretKey: decryptKey(stored.shareQiniuSkEnc ?? ''),
    bucket: stored.shareQiniuBucket ?? '',
    domain: stored.shareQiniuDomain ?? '',
    prefix: stored.shareQiniuPrefix ?? 'loci',
  }
}

export function publicSettings(stored = readSettings()): PublicSettings {
  return {
    fastModel: stored.fastModel,
    strongModel: stored.strongModel,
    demoMode: stored.demoMode,
    keyEncryptionAvailable: safeStorage.isEncryptionAvailable(),
    asrWorkspace: stored.asrWorkspace,
    theme: stored.theme ?? 'system',
    ocr: stored.ocr ?? false,
    autoTranslate: stored.autoTranslate ?? true,
    autoLink: stored.autoLink ?? true,
    asrModel: stored.asrModel || 'qwen3-asr-flash',
    lanCapture: stored.lanCapture ?? false,
    captureToken: stored.captureToken ?? '',
    weeklyBriefEnabled: stored.weeklyBriefEnabled ?? false,
    weeklyBriefDay: stored.weeklyBriefDay ?? 1,
    weeklyBriefHour: stored.weeklyBriefHour ?? 9,
    weeklyBriefExport: stored.weeklyBriefExport ?? 'none',
    lastWeeklyBriefAt: stored.lastWeeklyBriefAt ?? null,
    discoveryEnabled: stored.discoveryEnabled ?? false,
    autoResearch: stored.autoResearch ?? false,
    preferChinese: stored.preferChinese ?? true,
    interestTech: stored.interestTech ?? true,
    interestGrowth: stored.interestGrowth ?? true,
    interestHealth: stored.interestHealth ?? true,
    discoveryCategories: normalizeCategories(stored.discoveryCategories),
    discoveryTags: normalizeTags(stored.discoveryTags),
    discoveryHour: stored.discoveryHour ?? 9,
    discoveryLimit: stored.discoveryLimit ?? 2,
    discoveryFeeds: stored.discoveryFeeds ?? [],
    searchProvider:
      stored.searchProvider === 'brave' ||
      stored.searchProvider === 'bing' ||
      stored.searchProvider === 'serper' ||
      stored.searchProvider === 'tavily'
        ? stored.searchProvider
        : 'none',
    searchKeyConfigured: Boolean(decryptKey(stored.searchApiKeyEnc ?? '')),
    lastDiscoveryAt: stored.lastDiscoveryAt ?? null,
    autoBackupEnabled: stored.autoBackupEnabled ?? false,
    autoBackupDir: stored.autoBackupDir ?? '',
    lastAutoBackupAt: stored.lastAutoBackupAt ?? null,
    shareQiniuConfigured: Boolean(decryptKey(stored.shareQiniuAkEnc ?? '') && decryptKey(stored.shareQiniuSkEnc ?? '')),
    shareQiniuBucket: stored.shareQiniuBucket ?? '',
    shareQiniuDomain: stored.shareQiniuDomain ?? '',
    shareQiniuPrefix: stored.shareQiniuPrefix ?? 'loci',
    concurrency: normalizeConcurrency(stored.concurrency),
    connections: stored.connections.map(toPublic),
    legacyUpgradedAt: stored.legacyUpgradedAt ?? null,
    digestRepairedAt: stored.digestRepairedAt ?? null,
  }
}

export function patchSettings(patch: SettingsPatch): PublicSettings {
  const stored = structuredClone(readSettings())
  if (patch.fastModel?.trim()) stored.fastModel = patch.fastModel.trim()
  if (patch.strongModel?.trim()) stored.strongModel = patch.strongModel.trim()
  if (typeof patch.demoMode === 'boolean') stored.demoMode = patch.demoMode
  if (typeof patch.asrWorkspace === 'string') stored.asrWorkspace = patch.asrWorkspace.trim()
  if (patch.theme === 'dark' || patch.theme === 'light' || patch.theme === 'system') {
    stored.theme = patch.theme
  }
  if (typeof patch.ocr === 'boolean') stored.ocr = patch.ocr
  if (typeof patch.autoTranslate === 'boolean') stored.autoTranslate = patch.autoTranslate
  if (typeof patch.autoLink === 'boolean') stored.autoLink = patch.autoLink
  if (typeof patch.asrModel === 'string' && patch.asrModel.trim()) stored.asrModel = patch.asrModel.trim()
  if (typeof patch.lanCapture === 'boolean') stored.lanCapture = patch.lanCapture
  if (typeof patch.captureToken === 'string') stored.captureToken = patch.captureToken
  if (typeof patch.weeklyBriefEnabled === 'boolean') {
    stored.weeklyBriefEnabled = patch.weeklyBriefEnabled
  }
  if (typeof patch.weeklyBriefDay === 'number') {
    stored.weeklyBriefDay = Math.max(1, Math.min(7, Math.round(patch.weeklyBriefDay)))
  }
  if (typeof patch.weeklyBriefHour === 'number') {
    stored.weeklyBriefHour = Math.max(0, Math.min(23, Math.round(patch.weeklyBriefHour)))
  }
  if (
    patch.weeklyBriefExport === 'none' ||
    patch.weeklyBriefExport === 'docx' ||
    patch.weeklyBriefExport === 'pdf' ||
    patch.weeklyBriefExport === 'both'
  ) {
    stored.weeklyBriefExport = patch.weeklyBriefExport
  }
  if (patch.lastWeeklyBriefAt !== undefined) {
    stored.lastWeeklyBriefAt = patch.lastWeeklyBriefAt
  }
  if (typeof patch.discoveryEnabled === 'boolean') {
    stored.discoveryEnabled = patch.discoveryEnabled
  }
  if (typeof patch.autoResearch === 'boolean') {
    stored.autoResearch = patch.autoResearch
  }
  if (typeof patch.preferChinese === 'boolean') {
    stored.preferChinese = patch.preferChinese
  }
  if (typeof patch.interestTech === 'boolean') stored.interestTech = patch.interestTech
  if (typeof patch.interestGrowth === 'boolean') stored.interestGrowth = patch.interestGrowth
  if (typeof patch.interestHealth === 'boolean') stored.interestHealth = patch.interestHealth
  if (Array.isArray(patch.discoveryCategories)) {
    stored.discoveryCategories = normalizeCategories(patch.discoveryCategories)
  }
  if (Array.isArray(patch.discoveryTags)) {
    stored.discoveryTags = normalizeTags(patch.discoveryTags)
  }
  if (typeof patch.discoveryHour === 'number') {
    stored.discoveryHour = Math.max(0, Math.min(23, Math.round(patch.discoveryHour)))
  }
  if (typeof patch.discoveryLimit === 'number') {
    stored.discoveryLimit = Math.max(1, Math.min(3, Math.round(patch.discoveryLimit)))
  }
  if (Array.isArray(patch.discoveryFeeds)) {
    stored.discoveryFeeds = normalizeFeedUrls(patch.discoveryFeeds)
  }
  if (
    patch.searchProvider === 'none' ||
    patch.searchProvider === 'brave' ||
    patch.searchProvider === 'bing' ||
    patch.searchProvider === 'serper' ||
    patch.searchProvider === 'tavily'
  ) {
    stored.searchProvider = patch.searchProvider
  }
  if (typeof patch.searchApiKey === 'string') {
    stored.searchApiKeyEnc = patch.searchApiKey.trim()
      ? encryptKey(patch.searchApiKey.trim())
      : ''
  }
  if (patch.lastDiscoveryAt !== undefined) {
    stored.lastDiscoveryAt = patch.lastDiscoveryAt
  }
  if (typeof patch.autoBackupEnabled === 'boolean') {
    stored.autoBackupEnabled = patch.autoBackupEnabled
  }
  if (typeof patch.autoBackupDir === 'string') {
    stored.autoBackupDir = patch.autoBackupDir.trim()
  }
  if (patch.lastAutoBackupAt !== undefined) {
    stored.lastAutoBackupAt = patch.lastAutoBackupAt
  }
  if (typeof patch.shareQiniuAk === 'string') {
    stored.shareQiniuAkEnc = patch.shareQiniuAk.trim() ? encryptKey(patch.shareQiniuAk.trim()) : ''
  }
  if (typeof patch.shareQiniuSk === 'string') {
    stored.shareQiniuSkEnc = patch.shareQiniuSk.trim() ? encryptKey(patch.shareQiniuSk.trim()) : ''
  }
  if (typeof patch.shareQiniuBucket === 'string') {
    stored.shareQiniuBucket = patch.shareQiniuBucket.trim()
  }
  if (typeof patch.shareQiniuDomain === 'string') {
    stored.shareQiniuDomain = patch.shareQiniuDomain.trim().replace(/\/+$/, '')
  }
  if (typeof patch.shareQiniuPrefix === 'string') {
    stored.shareQiniuPrefix =
      patch.shareQiniuPrefix.trim().replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9/_-]/g, '') || 'loci'
  }
  if (patch.concurrency) {
    stored.concurrency = normalizeConcurrency({ ...stored.concurrency, ...patch.concurrency })
  }
  if (patch.legacyUpgradedAt !== undefined) {
    stored.legacyUpgradedAt = patch.legacyUpgradedAt
  }
  if (patch.digestRepairedAt !== undefined) {
    stored.digestRepairedAt = patch.digestRepairedAt
  }
  writeSettings(stored)
  return publicSettings(stored)
}

function validateName(name: string, excludeId?: string): string {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('连接名不能为空')
  if (trimmed.includes(':') || /\s/.test(trimmed)) {
    throw new Error('连接名不能包含冒号或空格（它会被用作模型前缀）')
  }
  if (trimmed.length > 40) throw new Error('连接名太长（最多 40 个字符）')
  const duplicate = readSettings().connections.find(
    (connection) =>
      connection.id !== excludeId && connection.name.toLowerCase() === trimmed.toLowerCase(),
  )
  if (duplicate) throw new Error(`连接名「${trimmed}」已存在`)
  return trimmed
}

export function saveConnection(input: ConnectionInput): PublicSettings {
  const stored = structuredClone(readSettings())
  const name = validateName(input.name, input.id)
  const provider = input.provider.trim()
  if (!providerInfo(provider) && provider !== 'openai-compatible') {
    throw new Error(`未知协议：${provider}`)
  }

  const existing = input.id
    ? stored.connections.find((connection) => connection.id === input.id)
    : undefined

  if (input.id && !existing) throw new Error('连接已被移除，请重新添加')
  let baseUrl = normalizeBaseUrl(input.baseUrl)
  if (provider !== 'opencode-go' && baseUrl.includes('opencode.ai/inference')) {
    baseUrl = PROVIDER_DEFAULT_BASE[provider] ?? ''
  }
  if (provider === 'openai-compatible' && !baseUrl) {
    throw new Error('自定义兼容协议必须填写 Base URL')
  }

  const models = (input.models ?? [])
    .map((model) => model.trim())
    .filter(Boolean)

  if (existing) {
    const previousName = existing.name
    existing.name = name
    existing.provider = provider
    existing.baseUrl = baseUrl
    existing.models = models
    existing.enabled = input.enabled ?? existing.enabled
    if (typeof input.apiKey === 'string' && input.apiKey.length > 0) {
      existing.apiKeyEnc = encryptKey(input.apiKey)
    }
    // 改名后同步更新已经选好的模型 ref
    if (previousName !== name) {
      const rewrite = (ref: string) => {
        const index = ref.indexOf(':')
        if (index < 0) return ref
        return ref.slice(0, index) === previousName ? `${name}${ref.slice(index)}` : ref
      }
      stored.fastModel = rewrite(stored.fastModel)
      stored.strongModel = rewrite(stored.strongModel)
    }
  } else {
    stored.connections.push({
      id: ulid(),
      name,
      provider,
      baseUrl,
      apiKeyEnc: typeof input.apiKey === 'string' ? encryptKey(input.apiKey) : '',
      models,
      enabled: input.enabled ?? true,
    })
  }

  repairModelRefs(stored)
  writeSettings(stored)
  return publicSettings(stored)
}

export function deleteConnection(id: string): PublicSettings {
  const stored = structuredClone(readSettings())
  if (!stored.connections.some(connection => connection.id === id)) throw new Error('连接不存在或已被删除')
  stored.connections = stored.connections.filter((connection) => connection.id !== id)
  repairModelRefs(stored)
  writeSettings(stored)
  return publicSettings(stored)
}

export function providerStatuses() {
  const stored = readSettings()
  return PROVIDERS.map((provider) => ({
    id: provider.id,
    label: provider.label,
    envKey: provider.envKey,
    configured: stored.connections.some(
      (connection) =>
        connection.provider === provider.id &&
        Boolean(decryptKey(connection.apiKeyEnc) || resolveApiKey(provider.id)),
    ),
    models: provider.models,
  }))
}

/** 用连接 id 找到运行时配置（测试连接 / 拉模型列表时用）。 */
export function connectionRuntime(id: string): {
  name: string
  provider: string
  baseUrl: string
  apiKey: string
  models: string[]
} | null {
  const connection = readSettings().connections.find((item) => item.id === id)
  if (!connection) return null
  return {
    name: connection.name,
    provider: connection.provider,
    baseUrl: connection.baseUrl,
    apiKey: decryptKey(connection.apiKeyEnc),
    models: connection.models,
  }
}
