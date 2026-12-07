export interface ProviderInfo {
  id: string
  label: string
  envKey: string
  /** 原生 provider 用 SDK；compatible 走 OpenAI 兼容端点 */
  flavor: 'native' | 'openai-compatible'
  baseURL?: string
  defaultModel: string
  models: string[]
  /** 去哪拿 Key */
  keyUrl?: string
  /** 一句坑点提示 */
  hint?: string
}

/**
 * 与 x-code 完全一致的 8 家 provider。
 * zhipu 官方没有 @ai-sdk/zhipu，走它的 OpenAI 兼容端点。
 */
export const PROVIDERS: ProviderInfo[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    envKey: 'ANTHROPIC_API_KEY',
    flavor: 'native',
    defaultModel: 'claude-sonnet-5-5',
    models: [
      'claude-sonnet-5-5',
      'claude-opus-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-1',
      'claude-mythos-5-1',
    ],
    keyUrl: 'https://console.anthropic.com/settings/keys',
    hint: '按量付费，新账号需充值后才能调用',
  },
  {
    id: 'openai',
    label: 'OpenAI (GPT)',
    envKey: 'OPENAI_API_KEY',
    flavor: 'native',
    defaultModel: 'gpt-6-astra',
    models: ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-5.4-mini', 'gpt-5.4-nano'],
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    envKey: 'DEEPSEEK_API_KEY',
    flavor: 'native',
    defaultModel: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    keyUrl: 'https://platform.deepseek.com/api_keys',
    hint: '高峰期偶发限流，会自动切备用连接',
  },
  {
    id: 'alibaba',
    label: '阿里云百炼 (Qwen)',
    envKey: 'ALIBABA_API_KEY',
    flavor: 'native',
    defaultModel: 'qwen3.8-flash',
    models: ['qwen3.8-max', 'qwen3.8-flash', 'qwen3.7-flash', 'qwen3-vl-plus', 'qwen3-vl-flash'],
    keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
    hint: 'Key 在百炼控制台创建，有免费额度；音视频转写也走这里',
  },
  {
    id: 'google',
    label: 'Google (Gemini)',
    envKey: 'GOOGLE_GENERATIVE_AI_API_KEY',
    flavor: 'native',
    defaultModel: 'gemini-4-argon',
    models: ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-2.5-pro'],
    keyUrl: 'https://aistudio.google.com/apikey',
    hint: 'AI Studio 可免费领 Key',
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    envKey: 'XAI_API_KEY',
    flavor: 'native',
    defaultModel: 'grok-4.7',
    models: ['grok-4.7', 'grok-4.6', 'grok-4.5'],
    keyUrl: 'https://console.x.ai',
  },
  {
    id: 'zhipu',
    label: '智谱 (GLM)',
    envKey: 'ZHIPU_API_KEY',
    flavor: 'openai-compatible',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-5.3',
    models: ['glm-5.3', 'glm-5.3-flash', 'glm-4.7', 'glm-5v-turbo'],
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  {
    id: 'moonshotai',
    label: 'Moonshot (Kimi)',
    envKey: 'MOONSHOT_API_KEY',
    flavor: 'native',
    defaultModel: 'kimi-k3.1-pro',
    models: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3', 'kimi-k2.6'],
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    hint: '有免费额度',
  },
  {
    id: 'openai-compatible',
    label: '自定义 OpenAI 兼容',
    envKey: 'OPENAI_COMPATIBLE_API_KEY',
    flavor: 'openai-compatible',
    baseURL: typeof process !== 'undefined' ? process.env.OPENAI_COMPATIBLE_BASE_URL : undefined,
    defaultModel:
      (typeof process !== 'undefined' && process.env.OPENAI_COMPATIBLE_MODEL) || 'custom-model',
    models: [],
    hint: '自建网关需填写 Base URL；Key 可留空走环境变量',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    envKey: 'OPENCODE_GO_API_KEY',
    flavor: 'openai-compatible',
    baseURL: 'https://opencode.ai/inference/go/openai/v1',
    defaultModel: 'deepseek-v4.1-flash',
    models: [
      'deepseek-v4.1-flash',
      'deepseek-v4-pro',
      'glm-5.3-flash',
      'glm-5.3',
      'glm-5.2',
      'qwen3.8-flash',
      'qwen3.8-max',
      'qwen3.7-plus',
      'kimi-k3.1-pro',
      'kimi-k3',
      'kimi-k2.7-code',
      'claude-haiku-5-5',
      'gpt-6-luna',
      'gpt-5.6-luna',
      'gemini-4-argon',
      'grok-4.7',
      'minimax-m3',
      'minimax-m3.1-flash',
      'mimo-v2.6-flash',
      'mimo-v2.6-pro',
      'longcat-2.0',
      'step-5-preview',
      'hy3',
      'hy4',
    ],
    keyUrl: 'https://opencode.ai/auth',
    hint: '订阅制：额度按周重置，耗尽会自动切备用连接',
  },
]

/** 官方默认端点，用于纠正明显错误的 Base URL。 */
export const PROVIDER_DEFAULT_BASE: Record<string, string> = {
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

export function providerInfo(id: string): ProviderInfo | undefined {
  return PROVIDERS.find((p) => p.id === id)
}

export function splitModelRef(ref: string): { provider: string; model: string } {
  const index = ref.indexOf(':')
  if (index < 0) return { provider: 'deepseek', model: ref }
  return { provider: ref.slice(0, index), model: ref.slice(index + 1) }
}

/**
 * 把用户粘贴的地址规整成 API base。
 * 常见误粘贴：带 /models、/chat/completions、结尾斜杠。
 * 这些会被拼在 base 后面，导致 404/400，所以统一剥掉。
 */
export function normalizeBaseUrl(input: string | undefined): string {
  if (!input) return ''
  let url = input.trim().replace(/\/+$/, '')
  url = url.replace(/\/(chat\/completions|completions|models|embeddings)$/i, '')
  return url.replace(/\/+$/, '')
}
