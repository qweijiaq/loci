import { useEffect, useMemo, useRef, useState } from 'react'

import { DISCOVERY_CATEGORIES } from '../../shared/discovery.js'
import type {
  CollectionImportPreview,
  FeedSuggestion,
  ProviderStatus,
  SearchProvider,
  SimilarSourcePair,
} from '../../shared/models.js'
import { ChipInput, NumberField, Select, TextField } from './controls.js'
import { readError } from '../lib.js'
import type {
  ConcurrencySettings,
  ConnectionPublic,
  ModelList,
  PublicSettings,
  TestResult,
  TranslationStatus,
} from '../../shared/protocol.js'

type TestState = TestResult | 'testing' | undefined

interface Draft {
  id?: string
  name: string
  provider: string
  baseUrl: string
  apiKey: string
  models: string[]
  enabled: boolean
}

const DEFAULT_BASE: Record<string, string> = {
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

function providerLabel(providers: ProviderStatus[], id: string): string {
  return providers.find((provider) => provider.id === id)?.label ?? id
}

export function SettingsView({
  onSaved,
  demoMode,
}: {
  onSaved: () => void
  demoMode: boolean
}) {
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [models, setModels] = useState<Record<string, ModelList>>({})
  const [fastModel, setFastModel] = useState('')
  const [strongModel, setStrongModel] = useState('')
  const [demo, setDemo] = useState(demoMode)
  const [ocr, setOcr] = useState(false)
  const [autoTranslate, setAutoTranslate] = useState(true)
  const [autoLink, setAutoLink] = useState(true)
  const [translation, setTranslation] = useState<TranslationStatus>({
    total: 0,
    translated: 0,
    pending: 0,
    failed: 0,
  })
  const [translationBusy, setTranslationBusy] = useState(false)
  const [translationNote, setTranslationNote] = useState('')
  const [similarPairs, setSimilarPairs] = useState<SimilarSourcePair[]>([])
  const [similarBusy, setSimilarBusy] = useState(false)
  const [similarNote, setSimilarNote] = useState('')
  const [similarConfirm, setSimilarConfirm] = useState<string | null>(null)
  const [libraryBusy, setLibraryBusy] = useState(false)
  const [libraryNote, setLibraryNote] = useState('')
  const [importPreview, setImportPreview] = useState<CollectionImportPreview | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [importNote, setImportNote] = useState('')
  const [importOnlyUnread, setImportOnlyUnread] = useState(false)
  const [capturePort, setCapturePort] = useState(47821)
  const [captureUrl, setCaptureUrl] = useState('')
  const [lanCapture, setLanCapture] = useState(false)
  const [weeklyEnabled, setWeeklyEnabled] = useState(false)
  const [weeklyDay, setWeeklyDay] = useState(1)
  const [weeklyHour, setWeeklyHour] = useState(9)
  const [weeklyExport, setWeeklyExport] = useState<'none' | 'docx' | 'pdf' | 'both'>('none')
  const [lastWeeklyBriefAt, setLastWeeklyBriefAt] = useState<number | null>(null)
  const [discoveryEnabled, setDiscoveryEnabled] = useState(false)
  const [autoResearch, setAutoResearch] = useState(false)
  const [preferChinese, setPreferChinese] = useState(true)
  const [discoveryCategories, setDiscoveryCategories] = useState<string[]>([
    'tech',
    'growth',
    'health',
  ])
  const [discoveryTags, setDiscoveryTags] = useState<string[]>([])
  const [tagInput, setTagInput] = useState('')
  const [discoveryHour, setDiscoveryHour] = useState(9)
  const [discoveryLimit, setDiscoveryLimit] = useState(2)
  const [lastDiscoveryAt, setLastDiscoveryAt] = useState<number | null>(null)
  const [discoveryFeeds, setDiscoveryFeeds] = useState<string[]>([])
  const [feedInput, setFeedInput] = useState('')
  const [feedError, setFeedError] = useState('')
  const [feedSuggestions, setFeedSuggestions] = useState<FeedSuggestion[]>([])
  const [feedDiscovering, setFeedDiscovering] = useState(false)
  const [feedDiscoverError, setFeedDiscoverError] = useState('')
  const [searchProvider, setSearchProvider] = useState<SearchProvider>('none')
  const [searchKey, setSearchKey] = useState('')
  const [searchKeyConfigured, setSearchKeyConfigured] = useState(false)
  const [backupBusy, setBackupBusy] = useState(false)
  const [restoreBusy, setRestoreBusy] = useState(false)
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [backupNote, setBackupNote] = useState('')
  const [backupError, setBackupError] = useState('')
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(false)
  const [autoBackupDir, setAutoBackupDir] = useState('')
  const [lastAutoBackupAt, setLastAutoBackupAt] = useState<number | null>(null)
  const [embeddingModel, setEmbeddingModel] = useState<string | null>(null)
  const [tests, setTests] = useState<Record<string, TestState>>({})
  const [draftNew, setDraftNew] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [connBusy, setConnBusy] = useState(false)
  const [savedKey, setSavedKey] = useState<string | null>(null)
  const [dbPath, setDbPath] = useState('')
  const [fts, setFts] = useState(false)
  const [buildTime, setBuildTime] = useState('')
  const [concurrency, setConcurrency] = useState<ConcurrencySettings>({
    docs: 2,
    extracts: 4,
    backfill: 2,
  })
  const [loadingModels, setLoadingModels] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)

  async function load() {
    const [health, translationStatus] = await Promise.all([
      window.kg.health(),
      window.kg.translationStatus().catch(() => ({
        total: 0,
        translated: 0,
        pending: 0,
        failed: 0,
      })),
    ])
    setTranslation(translationStatus)
    setProviders(health.providers)
    setSettings(health.settings)
    setFastModel(health.settings.fastModel)
    setStrongModel(health.settings.strongModel)
    setDemo(health.settings.demoMode)
    setOcr(health.settings.ocr)
    setAutoTranslate(health.settings.autoTranslate)
    setAutoLink(health.settings.autoLink)
    setCapturePort(health.capturePort)
    setCaptureUrl(health.captureUrl)
    setLanCapture(health.lanCapture)
    setWeeklyEnabled(health.settings.weeklyBriefEnabled)
    setWeeklyDay(health.settings.weeklyBriefDay)
    setWeeklyHour(health.settings.weeklyBriefHour)
    setWeeklyExport(health.settings.weeklyBriefExport)
    setLastWeeklyBriefAt(health.settings.lastWeeklyBriefAt)
    setDiscoveryEnabled(health.settings.discoveryEnabled)
    setAutoResearch(health.settings.autoResearch)
    setPreferChinese(health.settings.preferChinese)
    setDiscoveryCategories(health.settings.discoveryCategories)
    setDiscoveryTags(health.settings.discoveryTags)
    setDiscoveryHour(health.settings.discoveryHour)
    setDiscoveryLimit(health.settings.discoveryLimit)
    setLastDiscoveryAt(health.settings.lastDiscoveryAt)
    setDiscoveryFeeds(health.settings.discoveryFeeds)
    setSearchProvider(health.settings.searchProvider)
    setSearchKeyConfigured(health.settings.searchKeyConfigured)
    setAutoBackupEnabled(health.settings.autoBackupEnabled)
    setAutoBackupDir(health.settings.autoBackupDir)
    setLastAutoBackupAt(health.settings.lastAutoBackupAt)
    setEmbeddingModel(health.embeddingModel)
    setDbPath(health.dbPath)
    setFts(health.fts)
    setBuildTime(health.buildTime ?? '')
    setConcurrency(health.settings.concurrency)
    void refreshModels(health.settings.connections)
  }

  async function refreshModels(connections: ConnectionPublic[]) {
    const usable = connections.filter((connection) => connection.enabled && connection.usable)
    if (usable.length === 0) {
      setModels({})
      return
    }
    setLoadingModels(true)
    try {
      const entries = await Promise.all(
        usable.map(async (connection) => {
          const list = await window.kg.listConnectionModels(connection.id)
          return [connection.id, list] as const
        }),
      )
      setModels(Object.fromEntries(entries))
    } finally {
      setLoadingModels(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  async function addFeedValue(raw: string): Promise<boolean> {
    const value = raw.trim()
    if (!value) return false
    let normalized = ''
    try {
      const url = new URL(value)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('bad')
      normalized = url.toString()
    } catch {
      setFeedError('请输入完整的 http(s) 订阅地址')
      return false
    }
    if (discoveryFeeds.includes(normalized)) {
      setFeedError('这个订阅已经添加过了')
      return false
    }
    if (discoveryFeeds.length >= 20) {
      setFeedError('最多添加 20 个订阅')
      return false
    }
    const next = [...discoveryFeeds, normalized]
    setDiscoveryFeeds(next)
    setFeedError('')
    setFeedSuggestions((current) => current.filter((item) => item.url !== normalized))
    await saveSettings({ discoveryFeeds: next })
    return true
  }

  async function translateNow() {
    setTranslationBusy(true)
    setTranslationNote('')
    try {
      const status = await window.kg.translateNow()
      setTranslation(status)
      setTranslationNote(
        status.processed > 0
          ? `已处理 ${status.processed} 条`
          : status.pending > 0
            ? '暂时没有可用的翻译模型，稍后再试'
            : '全部已处理',
      )
    } catch (err) {
      setTranslationNote(readError(err))
    } finally {
      setTranslationBusy(false)
    }
  }

  async function previewImport() {
    setImportBusy(true)
    setImportNote('')
    try {
      const preview = await window.kg.previewCollectionImport()
      if (!preview) return
      setImportPreview(preview)
      setImportOnlyUnread(false)
      if (preview.valid === 0) {
        setImportNote(
          `没有可导入的新链接：重复 ${preview.duplicates}，无效 ${preview.invalid}`,
        )
      }
    } catch (err) {
      setImportNote(readError(err))
    } finally {
      setImportBusy(false)
    }
  }

  async function runImport() {
    if (!importPreview) return
    setImportBusy(true)
    setImportNote('')
    try {
      const result = await window.kg.runCollectionImport(
        importPreview.items,
        importOnlyUnread,
      )
      setImportNote(`已加入后台队列 ${result.queued} 条`)
      setImportPreview(null)
      onSaved()
    } catch (err) {
      setImportNote(readError(err))
    } finally {
      setImportBusy(false)
    }
  }

  async function exportLibrary() {
    setLibraryBusy(true)
    setLibraryNote('')
    try {
      const result = await window.kg.exportLibrary()
      if (!result.ok) {
        setLibraryNote(result.message ?? '导出失败')
        return
      }
      setLibraryNote(
        `已导出 ${result.sources ?? 0} 篇资料、${result.notes ?? 0} 条笔记、${result.topics ?? 0} 个主题到 ${result.path ?? ''}`,
      )
    } catch (err) {
      setLibraryNote(readError(err))
    } finally {
      setLibraryBusy(false)
    }
  }

  async function checkSimilarSources() {
    setSimilarBusy(true)
    setSimilarNote('')
    setSimilarConfirm(null)
    try {
      const pairs = await window.kg.similarSources()
      setSimilarPairs(pairs)
      if (pairs.length === 0) setSimilarNote('没有发现明显相似的来源')
    } catch (err) {
      setSimilarNote(readError(err))
    } finally {
      setSimilarBusy(false)
    }
  }

  async function mergeSourcePair(intoId: string, fromId: string) {
    setSimilarBusy(true)
    setSimilarNote('')
    try {
      const result = await window.kg.mergeSources(intoId, fromId)
      setSimilarNote(`已合并 ${result.moved} 个原文片段`)
      setSimilarConfirm(null)
      const pairs = await window.kg.similarSources()
      setSimilarPairs(pairs)
      onSaved()
    } catch (err) {
      setSimilarNote(readError(err))
    } finally {
      setSimilarBusy(false)
    }
  }

  async function addFeed() {
    if (await addFeedValue(feedInput)) setFeedInput('')
  }

  async function removeFeed(feed: string) {
    const next = discoveryFeeds.filter((item) => item !== feed)
    setDiscoveryFeeds(next)
    await saveSettings({ discoveryFeeds: next })
  }

  async function discoverFeeds() {
    setFeedDiscovering(true)
    setFeedDiscoverError('')
    setFeedError('')
    try {
      const suggestions = await window.kg.discoveryFeedSuggestions()
      setFeedSuggestions(
        suggestions.filter((suggestion) => !discoveryFeeds.includes(suggestion.url)),
      )
      if (suggestions.length === 0) setFeedDiscoverError('没有从已存网站里找到公开订阅')
    } catch (err) {
      setFeedDiscoverError(readError(err))
    } finally {
      setFeedDiscovering(false)
    }
  }

  async function addAllSuggestions() {
    const urls = [...discoveryFeeds]
    for (const suggestion of feedSuggestions) {
      if (urls.length >= 20) break
      try {
        const url = new URL(suggestion.url)
        if (url.protocol === 'http:' || url.protocol === 'https:') {
          if (!urls.includes(url.toString())) urls.push(url.toString())
        }
      } catch {
        /* ignore */
      }
    }
    if (urls.length === discoveryFeeds.length) return
    setDiscoveryFeeds(urls)
    setFeedSuggestions([])
    await saveSettings({ discoveryFeeds: urls })
  }

  async function saveSearchKey() {
    if (!searchKey.trim()) return
    await saveSettings({ searchApiKey: searchKey.trim() })
    setSearchKey('')
    setSearchKeyConfigured(true)
  }

  async function clearSearchKey() {
    await saveSettings({ searchApiKey: '' })
    setSearchKey('')
    setSearchKeyConfigured(false)
  }

  const saveChainRef = useRef<Promise<void>>(Promise.resolve())

  function saveSettings(
    patch: Parameters<typeof window.kg.saveSettings>[0],
    key = 'general',
  ) {
    const run = async () => {
      setSaving(true)
      setSaveError('')
      try {
        const next = await window.kg.saveSettings(patch)
        setSettings(next)
        setSavedKey(key)
        setTimeout(() => setSavedKey((current) => (current === key ? null : current)), 1800)
        onSaved()
        await load()
      } catch (err) {
        setSaveError(readError(err))
      } finally {
        setSaving(false)
      }
    }
    // 串行化保存，连续点开关不会交叉覆盖
    saveChainRef.current = saveChainRef.current.then(run, run)
    return saveChainRef.current
  }

  function addDiscoveryTag() {
    const tag = tagInput.trim().replace(/^#/, '')
    if (
      tag.length < 2 ||
      tag.length > 24 ||
      discoveryTags.includes(tag) ||
      discoveryTags.length >= 12
    ) {
      return
    }
    const next = [...discoveryTags, tag]
    setDiscoveryTags(next)
    setTagInput('')
    void saveSettings({ discoveryTags: next })
  }

  async function backupLibrary() {
    setBackupBusy(true)
    setBackupError('')
    setBackupNote('')
    try {
      const result = await window.kg.backupLibrary()
      if (result.ok && result.manifest) {
        setBackupNote(
          `已备份 ${result.manifest.sources} 篇资料、${result.manifest.rawFiles} 个原文文件到 ${result.path}`,
        )
      }
    } catch (err) {
      setBackupError(readError(err))
    } finally {
      setBackupBusy(false)
    }
  }

  async function chooseBackupDir() {
    try {
      const result = await window.kg.chooseBackupDir()
      if (result.ok && result.path) {
        setAutoBackupDir(result.path)
        await saveSettings({ autoBackupDir: result.path })
      }
    } catch (err) {
      setBackupError(readError(err))
    }
  }

  async function backupToAutoDir() {
    setBackupBusy(true)
    setBackupError('')
    setBackupNote('')
    try {
      const result = await window.kg.backupToAutoDir()
      if (result.ok && result.manifest) {
        setBackupNote(
          `已备份 ${result.manifest.sources} 篇资料到 ${result.path}`,
        )
        setLastAutoBackupAt(Date.now())
      }
    } catch (err) {
      setBackupError(readError(err))
    } finally {
      setBackupBusy(false)
    }
  }

  async function restoreLibrary() {
    setRestoreBusy(true)
    setBackupError('')
    setBackupNote('')
    try {
      const result = await window.kg.restoreLibrary()
      if (result.ok && result.manifest) {
        setBackupNote(`恢复完成：${result.manifest.sources} 篇资料。正在重新加载…`)
      }
      setConfirmRestore(false)
    } catch (err) {
      setBackupError(readError(err))
      setConfirmRestore(false)
    } finally {
      setRestoreBusy(false)
    }
  }

  async function deleteConnection(id: string) {
    if (connBusy) return
    setConnBusy(true)
    try {
      const next = await window.kg.deleteConnection(id)
      setSettings(next)
      onSaved()
      await load()
    } catch (err) {
      setSaveError(readError(err))
    } finally {
      setConnBusy(false)
    }
  }

  const connections = settings?.connections ?? []

  const options = useMemo(() => {
    const list: Array<{ value: string; label: string; group: string; provider: string }> = []
    const counts = new Map<string, number>()
    for (const connection of connections) {
      if (!connection.enabled || !connection.usable) continue
      const modelsForConnection = models[connection.id]?.models ?? connection.models
      for (const model of modelsForConnection) {
        counts.set(model, (counts.get(model) ?? 0) + 1)
      }
    }
    for (const connection of connections) {
      if (!connection.enabled || !connection.usable) continue
      const modelsForConnection = models[connection.id]?.models ?? connection.models
      for (const model of modelsForConnection) {
        list.push({
          value: `${connection.name}:${model}`,
          // 同名模型出现在多个连接里时，带上连接名以便区分
          label: (counts.get(model) ?? 0) > 1 ? `${model} · ${connection.name}` : model,
          group: `${connection.name} · ${providerLabel(providers, connection.provider)}`,
          provider: connection.provider,
        })
      }
    }
    return list
  }, [connections, models, providers])

  async function testModel(key: string, ref: string) {
    const name = ref.slice(0, ref.indexOf(':'))
    const connection = connections.find((item) => item.name === name)
    if (!connection) return
    setTests((current) => ({ ...current, [key]: 'testing' }))
    const result = await window.kg.testConnection(connection.id, undefined, ref)
    setTests((current) => ({ ...current, [key]: result }))
  }

  return (
    <div className="main-inner">
      <div className="page-head">
        <div>
          <h1 className="page-title">设置</h1>
          <div className="page-sub">翻译、外观、快速存入和模型连接。技术选项都在高级设置里。</div>
        </div>
        <button className="btn btn-small btn-ghost" onClick={() => setAdvancedOpen((v) => !v)}>
          {advancedOpen ? '收起高级设置' : '高级设置'}
        </button>
      </div>

      {saveError && <div className="error settings-save-error">{saveError}</div>}

      <div className="panel settings-block">
        <h3>阅读与外观</h3>
        <p>日常只改这几项就够了。</p>
        {advancedOpen && (
          <>
            <div className="toggle">
              <div>
                <div style={{ fontSize: 13 }}>演示模式</div>
                <div className="hint">零成本 · 抽取质量有限 · 只用于看产品形态</div>
              </div>
              <button
                className={demo ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={demo}
                disabled={saving}
                onClick={() => void saveSettings({ demoMode: !demo })}
                aria-label="toggle demo mode"
              />
            </div>

            <div className="toggle">
              <div>
                <div style={{ fontSize: 13 }}>图片 OCR</div>
                <div className="hint">没有视觉模型时，用本地 OCR 读截图；首次使用需下载模型</div>
              </div>
              <button
                className={ocr ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={ocr}
                disabled={saving}
                onClick={() => {
                  setOcr((value) => !value)
                  void saveSettings({ ocr: !ocr })
                }}
                aria-label="toggle OCR"
              />
            </div>
          </>
        )}

        <div className="toggle">
          <div>
            <div style={{ fontSize: 13 }}>外文自动翻译</div>
            <div className="hint">
              给外文资料补中文标题和摘要；失败时保留原文。
              {translation.pending > 0 ? ` 还有 ${translation.pending} 篇待处理。` : ''}
            </div>
          </div>
          <button
            className={autoTranslate ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={autoTranslate}
                disabled={saving}
            onClick={() => {
              setAutoTranslate((value) => !value)
              void saveSettings({ autoTranslate: !autoTranslate })
            }}
            aria-label="toggle auto translate"
          />
        </div>
        <div className="toggle">
          <div>
            <div style={{ fontSize: 13 }}>找相反说法</div>
            <div className="hint">
              存入新资料后，安静地和旧资料比对矛盾观点；只在库里有几篇之后才启用，随时可关。
            </div>
          </div>
          <button
            className={autoLink ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={autoLink}
                disabled={saving}
            onClick={() => {
              setAutoLink((value) => !value)
              void saveSettings({ autoLink: !autoLink })
            }}
            aria-label="toggle auto link"
          />
        </div>
        <div className="discovery-search-actions" style={{ marginTop: 8 }}>
          <button
            className="btn btn-small"
            disabled={translationBusy || translation.pending === 0}
            onClick={() => void translateNow()}
          >
            {translationBusy ? '翻译中…' : '立即补翻译'}
          </button>
          {translationNote && <span className="hint">{translationNote}</span>}
        </div>

        <div className="toggle">
          <div>
            <div style={{ fontSize: 13 }}>外观</div>
            <div className="hint">跟随系统会随 macOS 自动切换</div>
          </div>
          <div className="segmented">
            {(['system', 'light', 'dark'] as const).map((mode) => (
              <button
                key={mode}
                className={(settings?.theme ?? 'system') === mode ? 'active' : ''}
                onClick={() => void saveSettings({ theme: mode })}
              >
                {mode === 'system' ? '跟随系统' : mode === 'light' ? '浅色' : '深色'}
              </button>
            ))}
          </div>
        </div>

        <div className="toggle">
          <div>
            <div style={{ fontSize: 13 }}>快速存入</div>
            <div className="hint">复制网页链接后按快捷键，直接进收件箱</div>
          </div>
          <span className="hint mono">⌘⇧K</span>
        </div>

        {advancedOpen && (
          <>
            <div className="toggle">
              <div>
                <div style={{ fontSize: 13 }}>语义索引</div>
                <div className="hint">
                  {embeddingModel
                    ? `问答和全局搜索会自动使用 ${embeddingModel}；失败时退回关键词`
                    : '没有可用的 embedding 连接，问答和搜索使用关键词'}
                </div>
              </div>
              <span className="hint mono">{embeddingModel ? '已启用' : '未启用'}</span>
            </div>

            <div className="toggle">
              <div>
                <div style={{ fontSize: 13 }}>浏览器扩展</div>
                <div className="hint">
                  Chrome 里加载项目下的 <span className="mono">extension/</span> 目录；保持应用运行，
                  首次使用在扩展里粘贴下面的访问 token
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <span className="hint mono">127.0.0.1:{capturePort}</span>
                <div
                  className="hint mono"
                  style={{ userSelect: 'text', maxWidth: 220, overflowWrap: 'anywhere' }}
                >
                  token: {settings?.captureToken || '—'}
                </div>
              </div>
            </div>

            <div className="toggle">
              <div>
                <div style={{ fontSize: 13 }}>允许手机访问</div>
                <div className="hint">
                  同一 Wi-Fi 下打开 {captureUrl}，页面会自动带上访问 token
                </div>
              </div>
              <button
                className={lanCapture ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={lanCapture}
                disabled={saving}
                onClick={() => {
                  setLanCapture((value) => !value)
                  void saveSettings({ lanCapture: !lanCapture })
                }}
                aria-label="toggle LAN capture"
              />
            </div>
          </>
        )}
      </div>

      <div className="panel settings-block">
        <div className="block-head">
          <div>
            <h3>API 连接</h3>
            <p>
              一个连接 = 一个 Key + 一个端点。可以加多个，模型会合并展示；名字是模型前缀，
              必须唯一。
            </p>
            {settings && settings.keyEncryptionAvailable === false && (
              <p className="hint" style={{ color: 'var(--warn, #d97706)' }}>
                系统钥匙串当前不可用，API Key 只能以 Base64 形式存储（等同明文），请知悉风险。
              </p>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="btn btn-small"
              onClick={() => void refreshModels(connections)}
              disabled={loadingModels}
            >
              {loadingModels ? '刷新中…' : '刷新模型'}
            </button>
            <button
              className="btn btn-primary btn-small"
              onClick={() =>
                setDraftNew({
                  name: 'my-api',
                  provider: 'opencode-go',
                  baseUrl: DEFAULT_BASE['opencode-go'] ?? '',
                  apiKey: '',
                  models: [],
                  enabled: true,
                })
              }
            >
              添加连接
            </button>
          </div>
        </div>

        {connections.length === 0 && !draftNew && (
          <div className="empty">还没有任何 API 连接。点右上角「添加连接」。</div>
        )}

        {connections.map((connection) => (
          <ConnectionCard
            key={[
              connection.id,
              connection.name,
              connection.provider,
              connection.baseUrl,
              connection.models.join(','),
              String(connection.enabled),
            ].join('|')}
            connection={connection}
            providers={providers}
            onSaved={() => {
              onSaved()
              void load()
            }}
            onDeleted={() => void deleteConnection(connection.id)}
          />
        ))}

        {draftNew && (
          <ConnectionCard
            key="new-connection"
            draft={draftNew}
            providers={providers}
            onSaved={() => {
              setDraftNew(null)
              onSaved()
              void load()
            }}
            onCancel={() => setDraftNew(null)}
          />
        )}
      </div>

      {advancedOpen && (
        <>
      <div className="panel settings-block">
        <h3>模型选择</h3>
        <p>
          只显示可用连接里的模型。同一个模型出现在多个连接里时，会带上连接名区分。
        </p>

        <ModelPicker
          title="便宜快模型 · 抽取 / 规范化"
          value={fastModel}
          options={options}
          onChange={setFastModel}
          onTest={() => void testModel('fast', fastModel)}
          state={tests.fast}
          warning={modelWarning(fastModel, connections)}
        />

        <ModelPicker
          title="强模型 · 问答 / 裁决"
          value={strongModel}
          options={options}
          onChange={setStrongModel}
          onTest={() => void testModel('strong', strongModel)}
          state={tests.strong}
          warning={modelWarning(strongModel, connections)}
        />

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 6 }}>
          <button
            className="btn"
            disabled={saving}
            onClick={() => void saveSettings({ fastModel, strongModel }, 'models')}
          >
            保存模型配置
          </button>
          {savedKey === 'models' && <span className="hint">已保存</span>}
        </div>
      </div>

      <div className="panel settings-block">
        <h3>并发</h3>
        <p>同时处理多少任务。调高会更快，但可能触发模型限流。</p>
        <div className="conn-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
          <label>
            <span>同时处理资源</span>
            <NumberField
              value={concurrency.docs}
              min={1}
              max={8}
              onChange={(value) => setConcurrency((current) => ({ ...current, docs: value }))}
            />
          </label>
          <label>
            <span>单篇片段并发</span>
            <NumberField
              value={concurrency.extracts}
              min={1}
              max={12}
              onChange={(value) => setConcurrency((current) => ({ ...current, extracts: value }))}
            />
          </label>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
          <button className="btn" onClick={() => void saveSettings({ concurrency }, 'concurrency')}>
            保存并发设置
          </button>
          {savedKey === 'concurrency' ? (
            <span className="hint">并发设置已保存</span>
          ) : (
            <span className="hint">默认 2 / 4；遇到限流就调低</span>
          )}
        </div>
      </div>

        </>
      )}

      <div className="panel settings-block">
        <h3>备份与恢复</h3>
        <p>备份包含数据库和 raw 原文目录；不包含 API Key、主题等本机设置。</p>
        <div className="conn-actions">
          <button className="btn btn-primary btn-small" disabled={backupBusy} onClick={() => void backupLibrary()}>
            {backupBusy ? '打包中…' : '备份整个库'}
          </button>
          {confirmRestore ? (
            <span className="inline-confirm">
              <span>恢复会替换当前资料库，确定继续？</span>
              <button
                className="btn btn-small btn-danger"
                disabled={restoreBusy}
                onClick={() => void restoreLibrary()}
              >
                {restoreBusy ? '恢复中…' : '确认恢复'}
              </button>
              <button className="btn btn-small" onClick={() => setConfirmRestore(false)}>
                取消
              </button>
            </span>
          ) : (
            <button
              className="btn btn-small btn-danger"
              disabled={restoreBusy}
              onClick={() => setConfirmRestore(true)}
            >
              从备份恢复
            </button>
          )}
        </div>
        <div className="toggle" style={{ marginTop: 14 }}>
          <div>
            <div style={{ fontSize: 13 }}>自动备份</div>
            <div className="hint">
              每周一次，保留最近 4 份
              {lastAutoBackupAt
                ? ` · 上次：${new Date(lastAutoBackupAt).toLocaleString()}`
                : ''}
            </div>
          </div>
          <button
            className={autoBackupEnabled ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={autoBackupEnabled}
                disabled={saving}
            onClick={() => {
              setAutoBackupEnabled((value) => !value)
              void saveSettings({ autoBackupEnabled: !autoBackupEnabled })
            }}
            aria-label="toggle auto backup"
          />
        </div>
        <div className="auto-backup-row">
          <span className="auto-backup-dir" title={autoBackupDir || '~/Documents/Second Brain Backups'}>
            {autoBackupDir || '~/Documents/Second Brain Backups'}
          </span>
          <button className="btn btn-small" onClick={() => void chooseBackupDir()}>
            选择文件夹
          </button>
          <button className="btn btn-small" disabled={backupBusy} onClick={() => void backupToAutoDir()}>
            立即备份到该目录
          </button>
        </div>
        {backupNote && <div className="hint" style={{ marginTop: 10 }}>{backupNote}</div>}
        {backupError && <div className="error" style={{ marginTop: 10 }}>{backupError}</div>}
      </div>

      <div className="panel settings-block">
        <h3>自动周报</h3>
        <p>每周固定时间把最近 7 天的资料写成一份简报，保存到「笔记」。</p>
        <div className="toggle">
          <div>
            <div style={{ fontSize: 13 }}>开启自动周报</div>
            <div className="hint">
              {lastWeeklyBriefAt
                ? `上次生成：${new Date(lastWeeklyBriefAt).toLocaleString()}`
                : '还没有生成过'}
            </div>
          </div>
          <button
            className={weeklyEnabled ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={weeklyEnabled}
                disabled={saving}
            onClick={() => {
              setWeeklyEnabled((value) => !value)
              void saveSettings({ weeklyBriefEnabled: !weeklyEnabled })
            }}
            aria-label="toggle weekly brief"
          />
        </div>
        <div className="conn-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
          <label>
            <span>星期</span>
            <Select
              value={String(weeklyDay)}
              options={[
                { value: '1', label: '周一' },
                { value: '2', label: '周二' },
                { value: '3', label: '周三' },
                { value: '4', label: '周四' },
                { value: '5', label: '周五' },
                { value: '6', label: '周六' },
                { value: '7', label: '周日' },
              ]}
              onChange={(value) => {
                const next = Number(value)
                setWeeklyDay(next)
                void saveSettings({ weeklyBriefDay: next })
              }}
            />
          </label>
          <label>
            <span>小时（0–23）</span>
            <NumberField
              value={weeklyHour}
              min={0}
              max={23}
              onChange={(value) => {
                setWeeklyHour(value)
                void saveSettings({ weeklyBriefHour: value })
              }}
            />
          </label>
          <label>
            <span>生成后导出</span>
            <Select
              value={weeklyExport}
              options={[
                { value: 'none', label: '只存笔记' },
                { value: 'docx', label: '导出 Word' },
                { value: 'pdf', label: '导出 PDF' },
                { value: 'both', label: 'Word + PDF' },
              ]}
              onChange={(value) => {
                const next = value as 'none' | 'docx' | 'pdf' | 'both'
                setWeeklyExport(next)
                void saveSettings({ weeklyBriefExport: next })
              }}
            />
          </label>
        </div>
        <div className="hint" style={{ marginTop: 8 }}>
          导出文件放到「自动备份」的目录；没有设置则用默认目录。
        </div>
      </div>

      <div className="panel settings-block">
        <h3>自动发现</h3>
        <p>
          AI 会按主题缺口、最近笔记和问题自己找长文，每天自动消化少量内容。
          优先中文；只收中文 6000 字或英文 1500 词以上、至少 5 段正文的长文，不收论文，找不到就空着。
        </p>
        <div className="toggle">
          <div>
            <div style={{ fontSize: 13 }}>开启自动发现</div>
            <div className="hint">
              {lastDiscoveryAt
                ? `上次运行：${new Date(lastDiscoveryAt).toLocaleString()}`
                : '还没有运行过'}
            </div>
          </div>
          <button
            className={discoveryEnabled ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={discoveryEnabled}
                disabled={saving}
            onClick={() => {
              setDiscoveryEnabled((value) => !value)
              void saveSettings({ discoveryEnabled: !discoveryEnabled })
            }}
            aria-label="toggle discovery"
          />
        </div>
        <div className="conn-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
          <label>
            <span>每天几点找</span>
            <NumberField
              value={discoveryHour}
              min={0}
              max={23}
              onChange={(value) => {
                setDiscoveryHour(value)
                void saveSettings({ discoveryHour: value })
              }}
            />
          </label>
          <label>
            <span>每天自动消化</span>
            <Select
              value={String(discoveryLimit)}
              options={[
                { value: '1', label: '1 篇' },
                { value: '2', label: '2 篇' },
                { value: '3', label: '3 篇' },
              ]}
              onChange={(value) => {
                const next = Number(value)
                setDiscoveryLimit(next)
                void saveSettings({ discoveryLimit: next })
              }}
            />
          </label>
        </div>
        <div className="hint" style={{ marginTop: 8 }}>
          找不到合适内容时会跳过；其余候选会留在「发现」页，可手动消化。
        </div>

        <div className="toggle" style={{ marginTop: 14 }}>
          <div>
            <div style={{ fontSize: 13 }}>证据不足自动补资料</div>
            <div className="hint">
              答案证据偏少时，自动跑一轮深度研究；每个问题最多自动补一次
            </div>
          </div>
          <button
            className={autoResearch ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={autoResearch}
                disabled={saving}
            onClick={() => {
              setAutoResearch((value) => !value)
              void saveSettings({ autoResearch: !autoResearch })
            }}
            aria-label="toggle auto research"
          />
        </div>

        <div className="toggle" style={{ marginTop: 14 }}>
          <div>
            <div style={{ fontSize: 13 }}>中文内容优先</div>
            <div className="hint">
              排序和发现时给中文内容更高权重；英文长文仍作为补充，并自动补中文标题和摘要
            </div>
          </div>
          <button
            className={preferChinese ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={preferChinese}
                disabled={saving}
            onClick={() => {
              setPreferChinese((value) => !value)
              void saveSettings({ preferChinese: !preferChinese })
            }}
            aria-label="toggle prefer Chinese"
          />
        </div>

        <div className="discovery-interest">
          <div className="discovery-feeds-head">
            <span>想找什么</span>
            <span className="hint">可多选；每天从选中的方向里轮换</span>
          </div>
          <div className="topic-filters">
            {DISCOVERY_CATEGORIES.map((category) => {
              const active = discoveryCategories.includes(category.id)
              return (
                <button
                  key={category.id}
                  className={active ? 'topic-filter active' : 'topic-filter'}
                  onClick={() => {
                    const next = active
                      ? discoveryCategories.filter((item) => item !== category.id)
                      : [...discoveryCategories, category.id]
                    if (next.length === 0 && discoveryTags.length === 0) return
                    setDiscoveryCategories(next)
                    void saveSettings({
                      discoveryCategories: next,
                      interestTech: next.includes('tech'),
                      interestGrowth: next.includes('growth'),
                      interestHealth: next.includes('health'),
                    })
                  }}
                >
                  {category.label}
                </button>
              )
            })}
          </div>

          <div className="discovery-tags-head">
            <span>自定义标签</span>
            <span className="hint">比如 Rust、心理学、组织管理；最多 12 个</span>
          </div>
          <div className="discovery-tags">
            {discoveryTags.map((tag) => (
              <button
                key={tag}
                className="discovery-tag"
                title="点击移除"
                onClick={() => {
                  const next = discoveryTags.filter((item) => item !== tag)
                  setDiscoveryTags(next)
                  void saveSettings({ discoveryTags: next })
                }}
              >
                {tag} ×
              </button>
            ))}
            <TextField
              value={tagInput}
              onChange={setTagInput}
              placeholder="补充一个标签"
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  addDiscoveryTag()
                }
              }}
            />
            <button
              className="btn btn-small"
              disabled={!tagInput.trim() || discoveryTags.length >= 12}
              onClick={addDiscoveryTag}
            >
              添加
            </button>
          </div>
        </div>

        <div className="discovery-feeds">
          <div className="discovery-feeds-head">
            <span>RSS / Atom 订阅</span>
            <span className="hint">{discoveryFeeds.length} / 20</span>
          </div>
          {discoveryFeeds.map((feed) => (
            <div className="discovery-feed-row" key={feed}>
              <span className="discovery-feed-url" title={feed}>
                {feed}
              </span>
              <button
                className="btn btn-small btn-ghost"
                onClick={() => void removeFeed(feed)}
              >
                移除
              </button>
            </div>
          ))}
          <div className="discovery-feed-add">
            <TextField
              value={feedInput}
              onChange={setFeedInput}
              placeholder="https://example.com/feed.xml"
            />
            <button className="btn btn-small" disabled={saving} onClick={() => void addFeed()}>
              添加订阅
            </button>
          </div>
          {feedError && <div className="hint" style={{ color: 'var(--warn)' }}>{feedError}</div>}
          <div className="discovery-feed-discover">
            <button
              className="btn btn-small btn-ghost"
              disabled={feedDiscovering}
              onClick={() => void discoverFeeds()}
            >
              {feedDiscovering ? '正在扫描已存网站…' : '从已存网站自动发现'}
            </button>
          </div>
          {feedDiscoverError && (
            <div className="hint" style={{ color: 'var(--warn)' }}>{feedDiscoverError}</div>
          )}
          {feedSuggestions.length > 0 && (
            <div className="discovery-feed-suggestions">
              <div className="discovery-feeds-head">
                <span>发现 {feedSuggestions.length} 个订阅</span>
                {feedSuggestions.length > 1 && (
                  <button className="btn btn-small btn-ghost" onClick={() => void addAllSuggestions()}>
                    全部添加
                  </button>
                )}
              </div>
              {feedSuggestions.map((suggestion) => (
                <div className="discovery-feed-row" key={suggestion.url}>
                  <span className="discovery-feed-suggestion" title={suggestion.url}>
                    <span>{suggestion.title}</span>
                    <span className="hint">{suggestion.url}</span>
                  </span>
                  <button
                    className="btn btn-small"
                    onClick={() => void addFeedValue(suggestion.url)}
                  >
                    添加
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="hint">
            订阅里的新文章会和主题缺口一起参与排序；只读取公开 RSS / Atom。
          </div>

          <div className="discovery-search">
            <div className="discovery-feeds-head">
              <span>通用搜索</span>
              <span className="hint">
                {searchKeyConfigured ? 'Key 已配置' : '未配置时只用长文源和 HN / Lobsters'}
              </span>
            </div>
            <div className="conn-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
              <label>
                <span>搜索服务</span>
                <Select
                  value={searchProvider}
                  options={[
                    { value: 'none', label: '不使用（只靠长文源）' },
                    { value: 'brave', label: 'Brave Search' },
                    { value: 'serper', label: 'Serper（Google，2500 次免费）' },
                    { value: 'tavily', label: 'Tavily' },
                    { value: 'bing', label: 'Bing Web Search' },
                  ]}
                  onChange={(value) => {
                    const next = value as SearchProvider
                    setSearchProvider(next)
                    void saveSettings({ searchProvider: next })
                  }}
                />
              </label>
              <label>
                <span>API Key</span>
                <TextField
                  type="password"
                  value={searchKey}
                  onChange={setSearchKey}
                  placeholder={
                    searchKeyConfigured ? '已配置；输入新 Key 会覆盖' : '粘贴 API Key'
                  }
                />
              </label>
            </div>
            <div className="discovery-search-actions">
              <button
                className="btn btn-small"
                disabled={!searchKey.trim() || saving}
                onClick={() => void saveSearchKey()}
              >
                保存 Key
              </button>
              {searchKeyConfigured && (
                <button className="btn btn-small btn-ghost" onClick={() => void clearSearchKey()}>
                  清除 Key
                </button>
              )}
              <button
                className="btn btn-small btn-ghost"
                onClick={() => void window.kg.openExternal('https://app.tavily.com/home')}
              >
                获取 Tavily Key
              </button>
              <button
                className="btn btn-small btn-ghost"
                onClick={() => void window.kg.openExternal('https://serper.dev/')}
              >
                获取 Serper Key
              </button>
              <button
                className="btn btn-small btn-ghost"
                onClick={() => void window.kg.openExternal('https://api.search.brave.com/app/keys')}
              >
                获取 Brave Key
              </button>
              <span className="hint">
                Tavily / Serper 有免费额度；Brave 每月 $5 额度，需要绑卡。Tavily Key 以 tvly- 开头。
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="panel settings-block">
        <h3>存储</h3>
        <p>所有数据都在本机。原文快照永久保留，方便随时回溯。</p>
        <div className="discovery-feed-discover" style={{ marginBottom: 12 }}>
          <button
            className="btn btn-small"
            disabled={libraryBusy}
            onClick={() => void exportLibrary()}
          >
            {libraryBusy ? '导出中…' : '导出全部为 Markdown'}
          </button>
          {libraryNote && <span className="hint">{libraryNote}</span>}
        </div>
        <div className="discovery-feed-discover" style={{ marginBottom: 12 }}>
          <button
            className="btn btn-small"
            disabled={importBusy}
            onClick={() => void previewImport()}
          >
            {importBusy ? '读取中…' : '导入已有收藏'}
          </button>
          <span className="hint">Chrome 书签 / Pocket CSV / URL 列表</span>
        </div>
        {importNote && <div className="hint" style={{ marginBottom: 12 }}>{importNote}</div>}
        {importPreview && (
          <div className="import-preview">
            <div className="import-preview-head">
              <div>
                <div className="import-preview-title">
                  识别到 {importPreview.kind === 'bookmarks'
                    ? '浏览器书签'
                    : importPreview.kind === 'pocket'
                      ? 'Pocket CSV'
                      : 'URL 列表'}
                </div>
                <div className="hint">
                  共 {importPreview.total} 条 · 可导入 {importPreview.valid} · 重复{' '}
                  {importPreview.duplicates} · 无效 {importPreview.invalid}
                  {importPreview.unread > 0 ? ` · 未读 ${importPreview.unread}` : ''}
                </div>
              </div>
              <button className="btn btn-small btn-ghost" onClick={() => setImportPreview(null)}>
                取消
              </button>
            </div>
            <div className="import-preview-list">
              {importPreview.items.slice(0, 8).map((item) => (
                <div className="import-preview-row" key={item.url}>
                  <span>{item.title || item.url}</span>
                  <span className="hint">{item.url}</span>
                </div>
              ))}
              {importPreview.items.length > 8 && (
                <div className="hint">还有 {importPreview.items.length - 8} 条…</div>
              )}
            </div>
            <div className="import-preview-actions">
              {importPreview.kind === 'pocket' && (
                <button
                  className={importOnlyUnread ? 'btn btn-small btn-primary' : 'btn btn-small'}
                  onClick={() => setImportOnlyUnread((value) => !value)}
                >
                  {importOnlyUnread ? '只导入未读：开' : '只导入未读：关'}
                </button>
              )}
              <button
                className="btn btn-small btn-primary"
                disabled={importBusy || importPreview.valid === 0}
                onClick={() => void runImport()}
              >
                {importBusy ? '加入队列中…' : `导入 ${importPreview.valid} 条`}
              </button>
            </div>
          </div>
        )}
        <div className="stat-line" style={{ marginBottom: 6 }}>
          <span>数据库</span>
          <span className="mono">{dbPath}</span>
        </div>
        <div className="stat-line">
          <span>全文索引</span>
          <span className="mono">{fts ? 'FTS5 已启用' : 'FTS5 不可用，使用 LIKE 兜底'}</span>
        </div>
        <div className="stat-line">
          <span>构建时间</span>
          <span className="mono">
            {buildTime ? new Date(buildTime).toLocaleString() : '未知'}
          </span>
        </div>

        <div className="similar-sources">
          <div className="discovery-feeds-head">
            <span>来源查重</span>
            <button
              className="btn btn-small btn-ghost"
              disabled={similarBusy}
              onClick={() => void checkSimilarSources()}
            >
              {similarBusy ? '检查中…' : '检查相似来源'}
            </button>
          </div>
          {similarNote && <div className="hint">{similarNote}</div>}
          {similarPairs.map((pair) => {
            const key = `${pair.left.id}:${pair.right.id}`
            return (
              <div className="similar-pair" key={key}>
                <div className="similar-pair-row">
                  <span>{pair.left.titleZh || pair.left.title || pair.left.uri}</span>
                  <span className="similar-score">{Math.round(pair.similarity * 100)}%</span>
                </div>
                <div className="similar-pair-row">
                  <span>{pair.right.titleZh || pair.right.title || pair.right.uri}</span>
                </div>
                {similarConfirm === `${key}:left` ? (
                  <div className="similar-pair-actions">
                    <span className="hint">把右边合并进左边？</span>
                    <button
                      className="btn btn-small btn-danger"
                      onClick={() => void mergeSourcePair(pair.left.id, pair.right.id)}
                    >
                      确认合并
                    </button>
                    <button className="btn btn-small" onClick={() => setSimilarConfirm(null)}>
                      取消
                    </button>
                  </div>
                ) : similarConfirm === `${key}:right` ? (
                  <div className="similar-pair-actions">
                    <span className="hint">把左边合并进右边？</span>
                    <button
                      className="btn btn-small btn-danger"
                      onClick={() => void mergeSourcePair(pair.right.id, pair.left.id)}
                    >
                      确认合并
                    </button>
                    <button className="btn btn-small" onClick={() => setSimilarConfirm(null)}>
                      取消
                    </button>
                  </div>
                ) : (
                  <div className="similar-pair-actions">
                    <button
                      className="btn btn-small"
                      onClick={() => setSimilarConfirm(`${key}:left`)}
                    >
                      保留上面这篇
                    </button>
                    <button
                      className="btn btn-small"
                      onClick={() => setSimilarConfirm(`${key}:right`)}
                    >
                      保留下面这篇
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function modelWarning(ref: string, connections: ConnectionPublic[]): string | undefined {
  if (!ref) return undefined
  const name = ref.slice(0, ref.indexOf(':'))
  const connection = connections.find((item) => item.name === name)
  if (!connection) return `模型前缀「${name}」没有对应的连接`
  if (!connection.enabled) return `连接「${name}」已停用`
  if (!connection.usable) return `连接「${name}」还没有配置 Key`
  return undefined
}

function ConnectionCard({
  connection,
  draft,
  providers,
  onSaved,
  onDeleted,
  onCancel,
}: {
  connection?: ConnectionPublic
  draft?: Draft
  providers: ProviderStatus[]
  onSaved: () => void
  onDeleted?: () => void
  onCancel?: () => void
}) {
  const [name, setName] = useState(draft?.name ?? connection?.name ?? '')
  const [provider, setProvider] = useState(draft?.provider ?? connection?.provider ?? 'opencode-go')
  const [baseUrl, setBaseUrl] = useState(draft?.baseUrl ?? connection?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState(draft?.apiKey ?? '')
  const [models, setModels] = useState<string[]>(draft?.models ?? connection?.models ?? [])
  const [showModels, setShowModels] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [enabled, setEnabled] = useState(draft?.enabled ?? connection?.enabled ?? true)
  const [state, setState] = useState<TestState>(undefined)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const isNew = !connection

  function changeProvider(next: string) {
    const currentDefault = DEFAULT_BASE[provider] ?? ''
    const nextDefault = DEFAULT_BASE[next] ?? ''
    setProvider(next)
    // 用户没手动改过端点时，跟着协议一起换成新协议的默认地址
    if (!baseUrl.trim() || baseUrl.trim() === currentDefault) {
      setBaseUrl(nextDefault)
    }
  }

  async function save() {
    setBusy(true)
    setError('')
    try {
      await window.kg.saveConnection({
        id: connection?.id,
        name,
        provider,
        baseUrl,
        apiKey: apiKey.trim() || undefined,
        models,
        enabled,
      })
      onSaved()
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err).slice(0, 200))
    } finally {
      setBusy(false)
    }
  }

  async function test() {
    if (!connection) {
      setError('先保存连接再测试')
      return
    }
    setState('testing')
    setError('')
    const firstModel = models[0]
    try {
      const result = await window.kg.testConnection(
        connection.id,
        apiKey.trim() || undefined,
        firstModel ? `${connection.name}:${firstModel}` : undefined,
      )
      setState(result)
    } catch (err) {
      setState(undefined)
      setError(String(err instanceof Error ? err.message : err).slice(0, 200))
    }
  }

  return (
    <div className="connection-card">
      <div className="connection-head">
        <TextField
          className="conn-name"
          value={name}
          onChange={setName}
          placeholder="连接名（模型前缀）"
        />
        <span className={connection?.hasKey ? 'key-dot on' : 'key-dot'} />
        <button
          className={enabled ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={enabled}
          onClick={() => setEnabled((value) => !value)}
          aria-label="enable connection"
        />
      </div>

      <div className="conn-grid">
        <label>
          <span>协议</span>
          <Select
            value={provider}
            options={providers.map((item) => ({ value: item.id, label: item.label }))}
            onChange={changeProvider}
          />
        </label>

        <label>
          <span>Base URL</span>
          <TextField
            value={baseUrl}
            onChange={setBaseUrl}
            placeholder={DEFAULT_BASE[provider] ?? 'https://…/v1'}
          />
        </label>

        <label>
          <span>API Key</span>
          <TextField
            type="password"
            value={apiKey}
            onChange={setApiKey}
            placeholder={connection?.hasKey ? '已保存（留空不修改）' : '粘贴 Key'}
          />
        </label>
      </div>

      <div className="conn-models-head">
        <button
          type="button"
          className="btn btn-small"
          onClick={() => setShowModels((value) => !value)}
        >
          {showModels ? '收起补充模型' : `补充模型${models.length > 0 ? `（${models.length}）` : ''}`}
        </button>
        <span className="hint">可选；不填就只用内置目录</span>
      </div>
      {showModels && (
        <div style={{ marginTop: 8 }}>
          <ChipInput
            value={models}
            onChange={setModels}
            placeholder="输入模型名，回车添加"
          />
        </div>
      )}

      <div className="conn-actions">
        <button className="btn btn-primary btn-small" onClick={() => void save()} disabled={busy}>
          {isNew ? '创建' : '保存'}
        </button>
        {!isNew && (
          <button className="btn btn-small" onClick={() => void test()} disabled={state === 'testing'}>
            {state === 'testing' ? '测试中…' : '测试连接'}
          </button>
        )}
        {onCancel && (
          <button className="btn btn-small" onClick={onCancel}>
            取消
          </button>
        )}
        {onDeleted && !confirmDelete && (
          <button className="btn btn-small btn-danger" onClick={() => setConfirmDelete(true)}>
            删除
          </button>
        )}
        {onDeleted && confirmDelete && (
          <span className="inline-confirm">
            <span>删除连接「{connection?.name}」？</span>
            <button
              className="btn btn-small btn-danger"
              onClick={() => {
                setConfirmDelete(false)
                onDeleted()
              }}
            >
              确认删除
            </button>
            <button className="btn btn-small" onClick={() => setConfirmDelete(false)}>
              取消
            </button>
          </span>
        )}
        <TestChip state={state} />
      </div>

      {error && <div className="error">{error}</div>}
    </div>
  )
}

function TestChip({ state }: { state: TestState }) {
  if (!state) return null
  if (state === 'testing') return <span className="test-chip testing">测试中…</span>
  return (
    <span className={state.ok ? 'test-chip ok' : 'test-chip fail'} title={state.message}>
      {state.ok ? `✓ ${state.latencyMs}ms` : state.message}
    </span>
  )
}

function ModelPicker({
  title,
  value,
  options,
  onChange,
  onTest,
  state,
  warning,
}: {
  title: string
  value: string
  options: Array<{ value: string; label: string; group: string }>
  onChange: (value: string) => void
  onTest: () => void
  state: TestState
  warning?: string
}) {
  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ value: string; label: string }>>()
    for (const option of options) {
      const list = map.get(option.group) ?? []
      list.push({ value: option.value, label: option.label })
      map.set(option.group, list)
    }
    return [...map.entries()]
  }, [options])

  const isCustom = value.length > 0 && !options.some((option) => option.value === value)
  const selectOptions = [
    ...grouped.flatMap(([group, items]) =>
      items.map((item) => ({ value: item.value, label: item.label, group })),
    ),
    { value: '__custom__', label: isCustom ? `自定义（${value || '未填写'}）` : '自定义 id…' },
  ]

  return (
    <div className="model-row">
      <div className="model-label">{title}</div>
      <div className="model-controls">
        <Select
          value={isCustom ? '__custom__' : value}
          options={selectOptions}
          placeholder="选择一个模型…"
          onChange={(next) => {
            if (next === '__custom__') {
              if (!isCustom) onChange('')
            } else {
              onChange(next)
            }
          }}
        />

        {isCustom && (
          <TextField
            value={value}
            onChange={onChange}
            placeholder="连接名:模型"
          />
        )}

        <button className="btn btn-small" onClick={onTest} disabled={!value || state === 'testing'}>
          {state === 'testing' ? '测试中…' : '测试'}
        </button>
        <TestChip state={state} />
      </div>
      {warning && (
        <div className="hint" style={{ color: 'var(--warn)', marginTop: 6 }}>
          {warning}
        </div>
      )}
    </div>
  )
}

