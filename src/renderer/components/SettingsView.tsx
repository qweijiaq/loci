import { RestoreDialog } from './RestoreDialog.js'
import { pendingLibraryEdits } from './useSourceEdits.js'
import { useHistory } from '../activity.js'
import { Meter, LibraryCheck } from './DeskView.js'
import { useEffect, useMemo, useRef, useState } from 'react'

import type {
  CollectionImportPreview,
  FeedSuggestion,
  ProviderStatus,
  SearchProvider,
  SimilarSourcePair,
} from '../../shared/models.js'
import { ChipInput, NumberField, Select, TextField } from './controls.js'
import {
  DEFAULT_BASE,
  modelWarning,
  ConnectionCard,
  ModelPicker,
  providerLabel,
  type Draft,
  type TestState,
} from './ConnectionCard.js'
import { fullDateTime, groupToken, middleEllipsis, readError, relativeTime } from '../lib.js'
import type {
  ConcurrencySettings,
  ConnectionPublic,
  ModelList,
  PublicSettings,
  TestResult,
  TranslationStatus,
} from '../../shared/protocol.js'

export function SettingsView({
  initialSection, onSaved, onRestoreLock,
  demoMode,
}: {
  initialSection?: string
  onSaved: () => void
  onRestoreLock: (locked: boolean) => void
  demoMode: boolean
}) {
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [models, setModels] = useState<Record<string, ModelList>>({})
  const [fastModel, setFastModel] = useState('')
  const [strongModel, setStrongModel] = useState('')
  const demo = settings?.demoMode ?? demoMode
  const ocr = settings?.ocr ?? false
  const autoTranslate = settings?.autoTranslate ?? true
  const autoLink = settings?.autoLink ?? true
  const [reportStats, setReportStats] = useState<{ ready: number; withReport: number }>({ ready: 0, withReport: 0 })
  const [submittingBatch, setSubmittingBatch] = useState(false)
  const batch = useHistory().find(event => event.operation === 'backfillReports' && event.phase === 'running')
  const backfillBusy = submittingBatch || !!batch
  const [backfillNote, setBackfillNote] = useState('')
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
  const [captureReady, setCaptureReady] = useState(false)
  const [pairCopied, setPairCopied] = useState(false)
  const [captureUrl, setCaptureUrl] = useState('')
  const lanCapture = settings?.lanCapture ?? false
  const weeklyEnabled = settings?.weeklyBriefEnabled ?? false
  const weeklyDay = settings?.weeklyBriefDay ?? 1
  const weeklyHour = settings?.weeklyBriefHour ?? 9
  const weeklyExport = settings?.weeklyBriefExport ?? 'none'
  const [lastWeeklyBriefAt, setLastWeeklyBriefAt] = useState<number | null>(null)
  const autoResearch = settings?.autoResearch ?? false
  const preferChinese = settings?.preferChinese ?? true
  const discoveryFeeds = settings?.discoveryFeeds ?? []
  const [feedInput, setFeedInput] = useState('')
  const [feedError, setFeedError] = useState('')
  const [feedSuggestions, setFeedSuggestions] = useState<FeedSuggestion[]>([])
  const [feedDiscovering, setFeedDiscovering] = useState(false)
  const [feedDiscoverError, setFeedDiscoverError] = useState('')
  const searchProvider = settings?.searchProvider ?? 'none'
  const [searchKey, setSearchKey] = useState('')
  const searchKeyConfigured = settings?.searchKeyConfigured ?? false
  const [backupBusy, setBackupBusy] = useState(false)
  const restoreTrigger = useRef<HTMLButtonElement>(null)
  const [restoreBusy, setRestoreBusy] = useState(false)
  const [preview, setPreview] = useState<{
    info: NonNullable<import('../../shared/desk.js').Work['previewBackup'][1]>
    edits: Record<string, string>
  } | null>(null)
  async function previewRestore() {
    setRestoreBusy(true)
    setBackupNote('')
    setBackupError('')
    try {
      const info = await window.kg.work('previewBackup', null)
      if (info) setPreview({ info, edits: pendingLibraryEdits() })
    } catch (error) {
      setBackupError(readError(error))
    } finally {
      setRestoreBusy(false)
    }
  }
  const [backupNote, setBackupNote] = useState('')
  const [backupError, setBackupError] = useState('')
  const autoBackupEnabled = settings?.autoBackupEnabled ?? false
  const autoBackupDir = settings?.autoBackupDir ?? ''
  const [lastAutoBackupAt, setLastAutoBackupAt] = useState<number | null>(null)
  const [embeddingModel, setEmbeddingModel] = useState<string | null>(null)
  const [shareAk, setShareAk] = useState('')
  const [shareSk, setShareSk] = useState('')
  const shareConfigured = settings?.shareQiniuConfigured ?? false
  const [shareBucket, setShareBucket] = useState('')
  const [shareDomain, setShareDomain] = useState('')
  const [sharePrefix, setSharePrefix] = useState('loci')
  const [shareTestBusy, setShareTestBusy] = useState(false)
  const [shareMessage, setShareMessage] = useState('')
  const [shareOpen, setShareOpen] = useState(false)
  const [tests, setTests] = useState<Record<string, TestState>>({})
  const [draftNew, setDraftNew] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [connBusy, setConnBusy] = useState(false)
  const [connTestBanner, setConnTestBanner] = useState<
    { state: 'testing' | 'ok' | 'fail' | 'saved'; message: string } | null
  >(null)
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
  const [section, setSection] = useState(initialSection || '阅读与外观')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [tokenCopied, setTokenCopied] = useState(false)

  const loadSeq = useRef(0)
  const modelsSeq = useRef(0)
  const committed = useRef<PublicSettings | null>(null)
  const savedTimer = useRef<number | undefined>(undefined)

  async function load() {
    const seq = ++loadSeq.current
    try {
      const health = await window.kg.health()
      if (seq !== loadSeq.current) return
      const previous = committed.current
      const next = health.settings
      committed.current = next
      setSettings(next)
      setProviders(health.providers)
      setFastModel(current => !previous || current === previous.fastModel ? next.fastModel : current)
      setStrongModel(current => !previous || current === previous.strongModel ? next.strongModel : current)
      setCaptureReady(health.captureReady)
      setCapturePort(health.capturePort)
      setCaptureUrl(health.captureUrl)
      setLastWeeklyBriefAt(next.lastWeeklyBriefAt)
      setLastAutoBackupAt(next.lastAutoBackupAt)
      setEmbeddingModel(health.embeddingModel)
      if (!previous) {
        setShareBucket(next.shareQiniuBucket)
        setShareDomain(next.shareQiniuDomain)
        setSharePrefix(next.shareQiniuPrefix)
        setConcurrency(next.concurrency)
      }
      setDbPath(health.dbPath)
      setFts(health.fts)
      setBuildTime(health.buildTime ?? '')
      if (!next.demoMode) void refreshModels(next.connections)
      void window.kg.translationStatus().then(status => {
        if (seq === loadSeq.current) setTranslation(status)
      }).catch(err => setTranslationNote(readError(err)))
      void window.kg.reportStats().then(stats => {
        if (seq === loadSeq.current) setReportStats(stats)
      }).catch(err => setBackfillNote(readError(err)))
    } catch (err) {
      if (seq === loadSeq.current) setSaveError(readError(err))
    }
  }

  async function refreshModels(connections: ConnectionPublic[]) {
    const seq = ++modelsSeq.current
    const usable = connections.filter(connection => connection.enabled && connection.usable)
    setLoadingModels(usable.length > 0)
    const entries = await Promise.allSettled(usable.map(async connection =>
      [connection.id, await window.kg.listConnectionModels(connection.id)] as const,
    ))
    if (seq !== modelsSeq.current) return
    setModels(Object.fromEntries(entries.flatMap(entry => entry.status === 'fulfilled' ? [entry.value] : [])))
    const failed = entries.filter(entry => entry.status === 'rejected')
    if (failed.length) setSaveError(`${failed.length} 个连接的模型列表未能刷新，请检查连接后重试`)
    setLoadingModels(false)
  }

  useEffect(() => {
    void load()
    return () => {
      ++loadSeq.current
      ++modelsSeq.current
      window.clearTimeout(savedTimer.current)
    }
  }, [])

  async function backfill() {
    if (backfillBusy) return
    setSubmittingBatch(true)
    setBackfillNote('')
    try {
      const result = await window.kg.backfillReports(5)
      setBackfillNote(result.started
        ? `已生成 ${result.completed} / ${result.total} 篇精读` + (result.failed ? `，${result.failed} 篇未完成，可重试` : '')
        : result.message || '暂无待补齐的精读')
    } catch (err) {
      setBackfillNote(readError(err))
    } finally {
      setSubmittingBatch(false)
    }
  }

  useEffect(() => {
    if (!batch && !submittingBatch && section === '研究与订阅') {
      let valid = true
      void window.kg.reportStats().then(stats => { if (valid) setReportStats(stats) })
        .catch(err => { if (valid) setBackfillNote(readError(err)) })
      return () => { valid = false }
    }
  }, [batch, submittingBatch, section])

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
    if (!await saveSettings({ discoveryFeeds: next })) return false
    setFeedError('')
    setFeedSuggestions((current) => current.filter((item) => item.url !== normalized))
    return true
  }

  async function translateNow() {
    setTranslationBusy(true)
    setTranslationNote('')
    try {
      const status = await window.kg.translateNow()
      setTranslation(status)
      setTranslationNote(
        status.attempted === 0 ? '暂无待翻译的资料'
          : status.processed < status.attempted
            ? `已翻译 ${status.processed} 篇，${status.attempted - status.processed} 篇未更新，可重试`
            : `已翻译 ${status.processed} 篇`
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

  const importItems = importPreview?.items.filter(item => !importOnlyUnread || item.status === 'unread') ?? []

  async function runImport() {
    if (!importPreview) return
    setImportBusy(true)
    setImportNote('')
    try {
      const result = await window.kg.runCollectionImport(
        importPreview.items,
        importOnlyUnread,
      )
      setImportNote(`已排队 ${result.queued} 条` +
        (result.duplicates ? `，跳过已有或排队中的 ${result.duplicates} 条` : '') +
        (result.invalid ? `，无效链接 ${result.invalid} 条` : ''))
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
    if (await addFeedValue(feedInput)) setFeedInput(current => current === feedInput ? '' : current)
  }

  async function removeFeed(feed: string) {
    const next = discoveryFeeds.filter((item) => item !== feed)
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
    if (urls.length === discoveryFeeds.length) {
      setFeedError(urls.length >= 20 ? '最多添加 20 个订阅' : '没有可添加的新订阅')
      return
    }
    if (await saveSettings({ discoveryFeeds: urls })) {
      setFeedSuggestions(current => current.filter(item => !urls.includes(item.url)))
      setFeedError('')
    }
  }

  async function saveSearchKey() {
    if (!searchKey.trim()) return
    if (!await saveSettings({ searchApiKey: searchKey.trim() })) return
    setSearchKey(current => current === searchKey ? '' : current)
  }

  async function clearSearchKey() {
    if (!await saveSettings({ searchApiKey: '' })) return
    setSearchKey(current => current === searchKey ? '' : current)
  }

  async function saveShare() {
    const patch: Parameters<typeof window.kg.saveSettings>[0] = {
      shareQiniuBucket: shareBucket,
      shareQiniuDomain: shareDomain,
      shareQiniuPrefix: sharePrefix,
    }
    if (shareAk.trim()) patch.shareQiniuAk = shareAk.trim()
    if (shareSk.trim()) patch.shareQiniuSk = shareSk.trim()
    setShareMessage('')
    if (!await saveSettings(patch, 'share')) return
    setShareAk(current => current === shareAk ? '' : current)
    setShareSk(current => current === shareSk ? '' : current)
    setShareMessage('七牛配置已保存')
  }

  async function testShare() {
    setShareTestBusy(true)
    setShareMessage('')
    try {
      const result = await window.kg.testShare()
      setShareMessage(result.message)
    } catch (err) {
      setShareMessage(readError(err))
    } finally {
      setShareTestBusy(false)
    }
  }

  async function clearShare() {
    setShareMessage('')
    if (!await saveSettings({ shareQiniuAk: '', shareQiniuSk: '' }, 'share')) return
    setShareAk(current => current === shareAk ? '' : current)
    setShareSk(current => current === shareSk ? '' : current)
    setShareMessage('已清除七牛 AK / SK')
  }

  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve())
  const pendingSaves = useRef(0)

  // 开关和已配置标记只读取后端确认的快照。无关的保存不应重置尚未提交的表单。
  function saveSettings(patch: Parameters<typeof window.kg.saveSettings>[0], key = 'general') {
    ++pendingSaves.current
    setSaving(true)
    setSaveError('')
    setSavedKey(null)
    window.clearTimeout(savedTimer.current)
    const run = async () => {
      try {
        const next = await window.kg.saveSettings(patch)
        committed.current = next
        setSettings(next)
        if (next.captureWarning) setSaveError(next.captureWarning)
        setSavedKey(next.captureWarning ? null : key)
        window.clearTimeout(savedTimer.current)
        savedTimer.current = window.setTimeout(() => setSavedKey(null), 1800)
        onSaved()
        if ('lanCapture' in patch) {
          await window.kg.health().then(health => {
            setCaptureReady(health.captureReady)
            setCapturePort(health.capturePort)
            setCaptureUrl(health.captureUrl)
          }).catch(err => setSaveError(readError(err)))
        }
        return true
      } catch (err) {
        setSavedKey(null)
        setSaveError('未能保存设置。' + readError(err))
        return false
      } finally {
        if (!--pendingSaves.current) setSaving(false)
      }
    }
    const result = saveChainRef.current.then(run, run)
    saveChainRef.current = result
    return result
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

  async function autoTestNewConnection(id: string, name: string) {
    if (demo) {
      setConnTestBanner({ state: 'saved', message: `已保存「${name}」。演示模式下不会自动测试连接。` })
      return
    }
    setConnTestBanner({ state: 'testing', message: `正在测试「${name}」的连通性…` })
    try {
      const result = await window.kg.testConnection(id)
      setConnTestBanner(
        result.ok
          ? { state: 'ok', message: `「${name}」连接成功 · ${result.latencyMs}ms` }
          : { state: 'fail', message: `「${name}」连接失败：${result.message}` },
      )
    } catch (err) {
      setConnTestBanner({ state: 'fail', message: `「${name}」连接失败：${readError(err)}` })
    }
  }

  function startNewConnection(provider: string, name: string) {
    setConnTestBanner(null)
    const existing = settings?.connections ?? []
    let candidate = name
    let suffix = 2
    while (existing.some((c) => c.name === candidate)) {
      candidate = `${name}-${suffix}`
      suffix += 1
    }
    setDraftNew({
      name: candidate,
      provider,
      baseUrl: DEFAULT_BASE[provider] ?? '',
      apiKey: '',
      models: [],
      enabled: true,
    })
  }

  const connections = settings?.connections ?? []

  const options = useMemo(() => {
    const list: Array<{ value: string; label: string; group: string; provider: string }> = []
    const counts = new Map<string, number>()
    // 用户在该连接里勾选的模型是白名单；一个都没勾就退回端点/内置全量目录
    const modelsFor = (connection: ConnectionPublic) =>
      connection.models.length > 0
        ? connection.models
        : models[connection.id]?.models ?? connection.models
    for (const connection of connections) {
      if (!connection.enabled || !connection.usable) continue
      for (const model of modelsFor(connection)) {
        counts.set(model, (counts.get(model) ?? 0) + 1)
      }
    }
    for (const connection of connections) {
      if (!connection.enabled || !connection.usable) continue
      for (const model of modelsFor(connection)) {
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

  const modelsChanged = settings && (fastModel.trim() !== settings.fastModel || strongModel.trim() !== settings.strongModel)
  const concurrencyChanged = settings && (concurrency.docs !== settings.concurrency.docs ||
    concurrency.extracts !== settings.concurrency.extracts || concurrency.backfill !== settings.concurrency.backfill)
  const shareChanged = settings && Boolean(shareAk.trim() || shareSk.trim() ||
    shareBucket.trim() !== settings.shareQiniuBucket || shareDomain.trim().replace(/\/+$/, '') !== settings.shareQiniuDomain ||
    (sharePrefix.trim().replace(/^\/+|\/+$/g, '') || 'loci') !== settings.shareQiniuPrefix)

  async function testModel(ref: string) {
    // A delayed test response describes only the exact model that was tested.
    const key = ref
    const name = ref.slice(0, ref.indexOf(':'))
    const connection = connections.find((item) => item.name === name)
    if (!connection) {
      setSaveError('请先选择可用的模型连接')
      return
    }
    setTests((current) => ({ ...current, [key]: 'testing' }))
    try {
      const result = await window.kg.testConnection(connection.id, undefined, ref)
      setTests((current) => ({ ...current, [key]: result }))
    } catch (err) {
      setTests((current) => ({
        ...current,
        [key]: { ok: false, provider: connection.provider, model: ref, latencyMs: 0, message: readError(err) },
      }))
    }
  }

  return (
    <div className="main-inner preferences">
      {preview && <RestoreDialog {...preview} lock={onRestoreLock} close={() => {
        setPreview(null)
        // The trigger was disabled while opening the archive, so the OS may have blurred it.
        requestAnimationFrame(() => restoreTrigger.current?.focus({ preventScroll: true }))
      }} />}
      <div className="page-head">
        <div>
          <h1 className="page-title">设置</h1>
          <div className="page-sub">管理阅读偏好、智能服务和本地资料。</div>
        </div>
        <button className="btn btn-small btn-ghost" aria-expanded={advancedOpen} onClick={() => {
          if (advancedOpen) setSection('阅读与外观')
          setAdvancedOpen(v => !v)
        }}>
          {advancedOpen ? '收起高级设置' : '高级设置'}
        </button>
      </div>

      <div className="settings-layout">
        <nav aria-label="设置分类" className="settings-index">
          {['阅读与外观','模型与服务','研究与订阅','导入与导出','资料与存储','隐私与数据','快捷键',
            '备份与恢复','用量与预算','自动周报', ...(advancedOpen ? ['并发','分享与长图'] : []), '关于忆所'].map(label =>
            <button key={label} aria-current={section === label ? 'page' : undefined}
              onClick={() => { setSection(label); document.querySelector('.main')?.scrollTo(0, 0) }}>{label}</button>)}
        </nav>
        <div className="settings-pages">
      {saveError && <div role="alert" className="error settings-save-error">{saveError}</div>}

      <div className="panel settings-block" hidden={section !== '阅读与外观'}>
        <h3>阅读与外观</h3>
        <p>日常只改这几项就够了。</p>
        {advancedOpen && (
          <>
            <div className="toggle">
              <div>
                <div className="setting-label">演示模式</div>
                <div className="hint">用本地规则提取要点，暂停模型生成、语音转写和付费搜索。</div>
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
                <div className="setting-label">图片 OCR</div>
                <div className="hint">没有视觉模型时，用本地 OCR 读截图；首次使用需下载模型</div>
              </div>
              <button
                className={ocr ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={ocr}
                disabled={saving}
                onClick={() => void saveSettings({ ocr: !ocr })}
                aria-label="toggle OCR"
              />
            </div>
          </>
        )}

        <div className="toggle">
          <div>
            <div className="setting-label">外文自动翻译</div>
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
            onClick={() => void saveSettings({ autoTranslate: !autoTranslate })}
            aria-label="toggle auto translate"
          />
        </div>
        <div className="discovery-search-actions" style={{ marginTop: 'var(--space-2)' }}>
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
            <div className="setting-label">找相反说法</div>
            <div className="hint">
              存入新资料后，安静地和旧资料比对矛盾观点；只在库里有几篇之后才启用，随时可关。
            </div>
          </div>
          <button
            className={autoLink ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={autoLink}
                disabled={saving}
            onClick={() => void saveSettings({ autoLink: !autoLink })}
            aria-label="toggle auto link"
          />
        </div>

        <div className="toggle">
          <div>
            <div className="setting-label">外观</div>
            <div className="hint">跟随系统会随 macOS 自动切换</div>
          </div>
          <div className="segmented">
            {(['system', 'light', 'dark'] as const).map((mode) => (
              <button
                key={mode} aria-pressed={(settings?.theme ?? 'system') === mode}
                className={(settings?.theme ?? 'system') === mode ? 'active' : ''}
                disabled={saving} onClick={() => void saveSettings({ theme: mode })}
              >
                {mode === 'system' ? '跟随系统' : mode === 'light' ? '浅色' : '深色'}
              </button>
            ))}
          </div>
        </div>

        <div className="toggle">
          <div>
            <div className="setting-label">快速存入</div>
            <div className="hint">复制网页链接后按快捷键，直接存进资料库</div>
          </div>
          <span className="hint mono">⌘⇧K</span>
        </div>

        {advancedOpen && (
          <>
            <div className="toggle">
              <div>
                <div className="setting-label">语义索引</div>
                <div className="hint">
                  {embeddingModel
                    ? `问答和全局搜索会自动使用 ${embeddingModel}；失败时退回关键词`
                    : '没有可用的语义检索模型，问答和搜索会退回按关键词匹配'}
                </div>
              </div>
              <span className="hint mono">{embeddingModel ? '已启用' : '未启用'}</span>
            </div>

            <div className="toggle">
              <div>
                <div className="setting-label">浏览器扩展</div>
                <div className="hint">
                  Chrome 里加载项目下的 <span className="mono">extension/</span> 目录；保持应用运行，
                  首次使用在扩展里粘贴下面的访问口令
                </div>
              </div>
              <div className="token-box">
                {captureReady ? <span className="hint mono">127.0.0.1:{capturePort}</span> : (
                  <button className="btn btn-small btn-ghost" disabled={saving} onClick={() => void saveSettings({ lanCapture })}>
                    采集服务未启动，重试
                  </button>
                )}
                <div className="token-row">
                  <span
                    className="hint mono token-value"
                    data-tip="复制后可在浏览器扩展中使用"
                  >
                    {settings?.captureToken ? groupToken(settings.captureToken) : '—'}
                  </span>
                  {settings?.captureToken && (
                    <button
                      type="button"
                      className="btn btn-small btn-ghost"
                      onClick={() => {
                        void navigator.clipboard
                          .writeText(settings.captureToken!)
                          .then(() => {
                            setTokenCopied(true)
                            setTimeout(() => setTokenCopied(false), 1600)
                          })
                          .catch(() => setSaveError('无法写入剪贴板，请手动复制口令'))
                      }}
                    >
                      {tokenCopied ? '已复制' : '复制'}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="toggle">
              <div>
                <div className="setting-label">允许手机访问</div>
                <div className="hint">
                  {!lanCapture ? '开启后，同一 Wi-Fi 下的手机可凭访问口令提交内容。仅在可信网络使用。'
                    : captureUrl ? <>在手机上打开 <span className="mono">{captureUrl}</span>，输入上方口令。也可以直接发送含口令的链接给自己的手机。</>
                      : '手机入口未启动。请检查 Wi-Fi 连接和端口后重试。'}
                </div>
              </div>
              {lanCapture && (captureUrl && settings?.captureToken ? (
                <button className="btn btn-ghost btn-small" disabled={saving} onClick={() => {
                  void navigator.clipboard.writeText(`${captureUrl}/#pair=${encodeURIComponent(settings.captureToken)}`).then(() => {
                    setPairCopied(true)
                    setTimeout(() => setPairCopied(false), 1800)
                  }).catch(() => setSaveError('无法复制链接，请在手机上手动输入地址和口令'))
                }}>{pairCopied ? '已复制' : '复制配对链接'}</button>
              ) : (
                <button className="btn btn-small btn-ghost" disabled={saving} onClick={() => void saveSettings({ lanCapture: true })}>重试</button>
              ))}
              <button
                className={lanCapture ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={lanCapture}
                disabled={saving}
                onClick={() => void saveSettings({ lanCapture: !lanCapture })}
                aria-label="toggle LAN capture"
              />
            </div>
          </>
        )}
      </div>

      <div className="panel settings-block" hidden={section !== '模型与服务'}>
        <div className="block-head">
          <div>
            <h3>API 连接</h3>
            <p>
              一个连接 = 一个 Key + 一个接口地址。可以加多个，模型会合并展示；名字会作为模型名称前缀，
              必须唯一。
            </p>
            {settings && settings.keyEncryptionAvailable === false && (
              <p className="hint hint-warn">
                系统钥匙串当前不可用，API Key 只能以 Base64 形式存储（等同明文），请知悉风险。
              </p>
            )}
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <button
              className="btn btn-small"
              onClick={() => void refreshModels(connections)}
              disabled={loadingModels}
            >
              {loadingModels ? '刷新中…' : '刷新模型'}
            </button>
            <button
              className="btn btn-primary btn-small"
              onClick={() => startNewConnection('deepseek', 'deepseek')}
            >
              添加连接
            </button>
          </div>
        </div>

        <div className="conn-presets">
          <span className="hint">快速选择服务商：</span>
          {[
            { provider: 'deepseek', label: 'DeepSeek', name: 'deepseek' },
            { provider: 'alibaba', label: '阿里云百炼（Qwen）', name: 'qwen' },
            { provider: 'openai', label: 'OpenAI', name: 'openai' },
            { provider: 'anthropic', label: 'Anthropic（Claude）', name: 'claude' },
            { provider: 'google', label: 'Google Gemini', name: 'gemini' },
            { provider: 'moonshotai', label: 'Moonshot（Kimi）', name: 'kimi' },
            { provider: 'openai-compatible', label: '自定义 OpenAI 兼容', name: 'custom' },
          ].map((preset) => (
            <button
              key={preset.provider}
              className="btn btn-small btn-ghost"
              onClick={() => startNewConnection(preset.provider, preset.name)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {connTestBanner && (
          <div role="status"
            className={
              connTestBanner.state === 'ok'
                ? 'conn-test-banner ok'
                : connTestBanner.state === 'fail'
                  ? 'conn-test-banner fail'
                  : 'conn-test-banner'
            }
          >
            {connTestBanner.message}
          </div>
        )}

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
            ].join('|')}
            connection={connection}
            catalog={models[connection.id]}
            onCommitted={next => {
              const previous = committed.current
              committed.current = next
              setSettings(next)
              setFastModel(current => current === previous?.fastModel ? next.fastModel : current)
              setStrongModel(current => current === previous?.strongModel ? next.strongModel : current)
              onSaved()
              if (!next.demoMode && next.connections.some(c => c.enabled && c.usable && !models[c.id])) void refreshModels(next.connections)
            }}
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
            key={`new-connection-${draftNew.provider}-${draftNew.name}`}
            draft={draftNew}
            providers={providers}
            onSaved={() => {
              setDraftNew(null)
              onSaved()
              void load()
            }}
            onCreated={(id, name) => void autoTestNewConnection(id, name)}
            onCancel={() => setDraftNew(null)}
          />
        )}
      </div>

      <div className="panel settings-block" hidden={section !== '模型与服务'}>
        <h3>模型选择</h3>
        <p>
          {demo ? '演示模式不自动请求服务。手动刷新列表或测试模型会访问服务商，测试可能产生费用。'
            : '可按模型名、ID 或连接名搜索。同名模型会显示所属连接。'}
        </p>
        {connections.length > 0 && options.length === 0 && (
          <p className="hint" style={{ marginBottom: 'var(--space-2)' }}>
            当前暂无可选模型：点击上方「刷新模型」拉取列表，或展开连接卡片在「手动添加模型 ID」里直接填写（自定义 OpenAI 兼容服务商推荐手动填写）。
          </p>
        )}

        <ModelPicker
          title="便宜快模型 · 抽取 / 规范化"
          value={fastModel}
          options={options}
          onChange={setFastModel}
          onTest={() => void testModel(fastModel)}
          state={tests[fastModel]}
          warning={modelWarning(fastModel, connections)}
        />

        <ModelPicker
          title="强模型 · 问答 / 裁决"
          value={strongModel}
          options={options}
          onChange={setStrongModel}
          onTest={() => void testModel(strongModel)}
          state={tests[strongModel]}
          warning={modelWarning(strongModel, connections)}
        />

        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginTop: 'var(--space-1h)' }}>
          <button
            className={modelsChanged ? 'btn btn-primary' : 'btn'}
            disabled={saving || !modelsChanged || !fastModel.trim() || !strongModel.trim()}
            onClick={() => void saveSettings({ fastModel, strongModel }, 'models')}
          >
            保存模型配置
          </button>
          <span className="hint" role="status">
            {modelsChanged ? saving ? '正在保存设置…' : '当前选择尚未保存' : savedKey === 'models' ? '已保存' : ''}
          </span>
        </div>
      </div>

      {advancedOpen && (
        <>

      <div className="panel settings-block" hidden={section !== '并发'}>
        <h3>并发</h3>
        <p>同时处理多少任务。调高会更快，但可能触发模型限流。</p>
        <div className="conn-grid conn-grid-2">
          <label>
            <span>同时处理资源</span>
            <NumberField
              value={concurrency.docs} disabled={saving} label="文档并发数"
              min={1}
              max={8}
              onChange={(value) => setConcurrency((current) => ({ ...current, docs: value }))}
            />
          </label>
          <label>
            <span>单篇片段并发</span>
            <NumberField
              value={concurrency.extracts} disabled={saving} label="抽取并发数"
              min={1}
              max={12}
              onChange={(value) => setConcurrency((current) => ({ ...current, extracts: value }))}
            />
          </label>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginTop: 'var(--space-3)' }}>
          <button className="btn" disabled={saving || !concurrencyChanged} onClick={() => void saveSettings({ concurrency }, 'concurrency')}>
            保存并发设置
          </button>
          {concurrencyChanged ? <span className="hint" role="status">当前设置尚未保存</span> : savedKey === 'concurrency' ? (
            <span className="hint">并发设置已保存</span>
          ) : (
            <span className="hint">默认同时处理 2 份资料、每份 4 个片段。遇到限流时可调低。</span>
          )}
        </div>
      </div>

        </>
      )}

      <div className="panel settings-block" hidden={section !== '分享与长图'}>
        <div className="discovery-feeds-head">
          <h3>分享与长图</h3>
          <button
            className="btn btn-small btn-ghost"
            onClick={() => setShareOpen((value) => !value)}
          >
            {shareOpen ? '收起' : shareConfigured ? '配置' : '展开配置'}
          </button>
        </div>
        <p>把精读报告发成公开网页，或整篇截成一张长图，链接发给别人、手机也能直接打开。凭据只存在本机。</p>
        <div className="hint" style={{ marginBottom: 'var(--space-3)' }}>
          七牛 {shareConfigured ? '已配置，可直接分享网页与长图' : '未配置：不配也能本地生成长图，配好图床才可生成公网链接'}
        </div>
        {shareOpen && (
        <>
        <div className="conn-grid conn-grid-2">
          <label>
            <span>AccessKey</span>
            <TextField
              type="password"
              value={shareAk}
              onChange={setShareAk}
              placeholder={shareConfigured ? '已配置；输入新的会覆盖' : '七牛 AccessKey'}
            />
          </label>
          <label>
            <span>SecretKey</span>
            <TextField
              type="password"
              value={shareSk}
              onChange={setShareSk}
              placeholder={shareConfigured ? '已配置；输入新的会覆盖' : '七牛 SecretKey'}
            />
          </label>
          <label>
            <span>Bucket</span>
            <TextField value={shareBucket} onChange={setShareBucket} placeholder="my-bucket" />
          </label>
          <label>
            <span>公开域名</span>
            <TextField value={shareDomain} onChange={setShareDomain} placeholder="cdn.example.com" />
          </label>
          <label>
            <span>路径前缀</span>
            <TextField value={sharePrefix} onChange={setSharePrefix} placeholder="loci" />
          </label>
        </div>
        <div className="discovery-search-actions">
          <button
            className="btn btn-small btn-primary"
            disabled={saving || (!shareAk.trim() && !shareSk.trim() && !shareConfigured)}
            onClick={() => void saveShare()}
          >
            保存配置
          </button>
          <button
            className="btn btn-small"
            disabled={shareTestBusy || !shareConfigured || !!shareChanged || saving}
            onClick={() => void testShare()}
          >
            {shareTestBusy ? '测试中…' : '测试连接'}
          </button>
          {shareConfigured && (
            <button className="btn btn-small btn-ghost" onClick={() => void clearShare()}>
              清除凭据
            </button>
          )}
          <span className="hint">Bucket 与公开域名要和控制台一致；路径前缀决定链接长什么样。</span>
        </div>
        {(shareMessage || shareChanged) && (
          <div className="hint" role="status" style={{ marginTop: 'var(--space-2)' }}>
            {shareChanged ? '当前修改尚未保存。保存后可测试连接。' : shareMessage}
          </div>
        )}
        </>
        )}
      </div>

      <div className="panel settings-block" hidden={section !== '备份与恢复'}>
        <h3>备份与恢复</h3>
        <p>备份包含资料库和原文，API Key 与外观偏好保留在本机。</p>
        <div className="conn-actions">
          <button className="btn btn-primary btn-small" disabled={backupBusy || restoreBusy} onClick={() => void backupLibrary()}>
            {backupBusy ? '打包中…' : '备份整个库'}
          </button>
          <button
            ref={restoreTrigger}
            className="btn btn-small"
            disabled={backupBusy || restoreBusy || saving}
            onClick={() => void previewRestore()}
          >
            {restoreBusy ? '正在校验…' : '从备份恢复'}
          </button>
        </div>
        <LibraryCheck disabled={backupBusy || restoreBusy || !!preview} />
        <div className="toggle" style={{ marginTop: 'var(--space-4)' }}>
          <div>
            <div className="setting-label">自动备份</div>
            <div className="hint">
              每周一次，保留最近 4 份
              {lastAutoBackupAt ? (
                <span data-tip={fullDateTime(lastAutoBackupAt)}>
                  {' '}· 上次：{relativeTime(lastAutoBackupAt)}
                </span>
              ) : (
                ''
              )}
            </div>
          </div>
          <button
            className={autoBackupEnabled ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={autoBackupEnabled}
                disabled={saving}
            onClick={() => void saveSettings({ autoBackupEnabled: !autoBackupEnabled })}
            aria-label="toggle auto backup"
          />
        </div>
        <div className="auto-backup-row">
          <span className="auto-backup-dir" data-tip={autoBackupDir || '~/Documents/Loci Backups'}>
            {middleEllipsis(autoBackupDir || '~/Documents/Loci Backups', 48)}
          </span>
          <button className="btn btn-small" onClick={() => void chooseBackupDir()}>
            选择文件夹
          </button>
          <button className="btn btn-small" disabled={backupBusy || restoreBusy} onClick={() => void backupToAutoDir()}>
            立即备份到该目录
          </button>
        </div>
        {backupNote && <div className="hint" role="status" style={{ marginTop: 'var(--space-2)' }}>{backupNote}</div>}
        {backupError && <div className="error" role="alert" style={{ marginTop: 'var(--space-2)' }}>{backupError}</div>}
      </div>

      <div className="panel settings-block" hidden={section !== '自动周报'}>
        <h3>自动周报</h3>
        <p>每周固定时间把最近 7 天的资料写成一份简报，保存到「笔记」。</p>
        <div className="toggle">
          <div>
            <div className="setting-label">开启自动周报</div>
            <div className="hint">
              {lastWeeklyBriefAt ? (
                <span data-tip={fullDateTime(lastWeeklyBriefAt)}>
                  上次生成：{relativeTime(lastWeeklyBriefAt)}
                </span>
              ) : (
                '还没有生成过'
              )}
            </div>
          </div>
          <button
            className={weeklyEnabled ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={weeklyEnabled}
                disabled={saving}
            onClick={() => void saveSettings({ weeklyBriefEnabled: !weeklyEnabled })}
            aria-label="toggle weekly brief"
          />
        </div>
        <div className="conn-grid conn-grid-3">
          <label>
            <span>星期</span>
            <Select
              value={String(weeklyDay)} disabled={saving}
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
                void saveSettings({ weeklyBriefDay: next })
              }}
            />
          </label>
          <label>
            <span>小时（0–23）</span>
            <NumberField
              value={weeklyHour} disabled={saving} label="周报小时"
              min={0}
              max={23}
              onChange={(value) => {
                void saveSettings({ weeklyBriefHour: value })
              }}
            />
          </label>
          <label>
            <span>生成后导出</span>
            <Select
              value={weeklyExport} disabled={saving}
              options={[
                { value: 'none', label: '只存笔记' },
                { value: 'docx', label: '导出 Word' },
                { value: 'pdf', label: '导出 PDF' },
                { value: 'both', label: 'Word + PDF' },
              ]}
              onChange={(value) => {
                const next = value as 'none' | 'docx' | 'pdf' | 'both'
                void saveSettings({ weeklyBriefExport: next })
              }}
            />
          </label>
        </div>
        <div className="hint" style={{ marginTop: 'var(--space-2)' }}>
          导出文件放到「自动备份」的目录；没有设置则用默认目录。
        </div>
      </div>

      <div className="panel settings-block" hidden={section !== '研究与订阅'}>
        <h3>深挖与补料</h3>
        <p>
          应用不再每天自动找文章。需要时，你可以在主题缺口或答案页主动发起一轮深挖；下面是深挖时的偏好。
        </p>
        <div className="toggle">
          <div>
            <div className="setting-label">存量资料的精读报告</div>
            <div className="hint">
              {reportStats.ready > 0
                ? `${reportStats.ready} 篇可读内容中 ${reportStats.withReport} 篇已有报告。每篇约 1–3 分钟与几次模型调用。`
                : '库里还没有可读内容。'}
            </div>
          </div>
          <button
            className="btn btn-small"
            disabled={backfillBusy || reportStats.ready === reportStats.withReport}
            onClick={() => void backfill()}
          >
            {backfillBusy ? '生成中…' : '补 5 篇'}
          </button>
        </div>
        {(batch?.detail || backfillNote) && <div className="hint" role="status"
          style={{ marginTop: 'var(--space-2)' }}>{batch?.detail || backfillNote}</div>}

        <div className="toggle" style={{ marginTop: 'var(--space-4)' }}>
          <div>
            <div className="setting-label">证据不足自动补资料</div>
            <div className="hint">
              答案证据偏少时，自动跑一轮深度研究；每个问题最多自动补一次
            </div>
          </div>
          <button
            className={autoResearch ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={autoResearch}
                disabled={saving}
            onClick={() => void saveSettings({ autoResearch: !autoResearch })}
            aria-label="toggle auto research"
          />
        </div>

        <div className="toggle" style={{ marginTop: 'var(--space-4)' }}>
          <div>
            <div className="setting-label">中文内容优先</div>
            <div className="hint">
              深挖排序时给中文内容更高权重；英文长文仍作为补充，并自动补中文标题和摘要
            </div>
          </div>
          <button
            className={preferChinese ? 'switch on' : 'switch'}
                role="switch"
                aria-checked={preferChinese}
                disabled={saving}
            onClick={() => void saveSettings({ preferChinese: !preferChinese })}
            aria-label="toggle prefer Chinese"
          />
        </div>

        <div className="discovery-feeds">
          <div className="discovery-feeds-head">
            <span>RSS / Atom 订阅</span>
            <span className="hint">{discoveryFeeds.length} / 20</span>
          </div>
          {discoveryFeeds.map((feed) => (
            <div className="discovery-feed-row" key={feed}>
              <span className="discovery-feed-url" data-tip={feed}>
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
              disabled={saving}
              onChange={setFeedInput}
              placeholder="https://example.com/feed.xml"
            />
            <button className="btn btn-small" disabled={saving} onClick={() => void addFeed()}>
              添加订阅
            </button>
          </div>
          {feedError && <div className="hint hint-warn">{feedError}</div>}
          <div className="discovery-feed-discover">
            <button
              className="btn btn-small btn-ghost"
              disabled={feedDiscovering}
              onClick={() => void discoverFeeds()}
            >
              {feedDiscovering ? '正在扫描已存网站…' : '扫描已存网站的订阅'}
            </button>
          </div>
          {feedDiscoverError && (
            <div className="hint hint-warn">{feedDiscoverError}</div>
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
                  <span className="discovery-feed-suggestion" data-tip={suggestion.url}>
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
            <div className="conn-grid conn-grid-2">
              <label>
                <span>搜索服务</span>
                <Select
                  value={searchProvider} disabled={saving}
                  options={[
                    { value: 'none', label: '不使用（只靠长文源）' },
                    { value: 'brave', label: 'Brave Search' },
                    { value: 'serper', label: 'Serper（Google，2500 次免费）' },
                    { value: 'tavily', label: 'Tavily' },
                    { value: 'bing', label: 'Bing Web Search' },
                  ]}
                  onChange={(value) => {
                    const next = value as SearchProvider
                    void saveSettings({ searchProvider: next })
                  }}
                />
              </label>
              <label>
                <span>API Key</span>
                <TextField
                  type="password"
                  value={searchKey}
                  disabled={saving}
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
                <button className="btn btn-small btn-ghost" disabled={saving} onClick={() => void clearSearchKey()}>
                  清除 Key
                </button>
              )}
              <button
                className="btn btn-small btn-ghost"
                onClick={() => void window.kg.openExternal('https://app.tavily.com/home').catch(err => setSaveError(readError(err)))}
              >
                获取 Tavily Key
              </button>
              <button
                className="btn btn-small btn-ghost"
                onClick={() => void window.kg.openExternal('https://serper.dev/').catch(err => setSaveError(readError(err)))}
              >
                获取 Serper Key
              </button>
              <button
                className="btn btn-small btn-ghost"
                onClick={() => void window.kg.openExternal('https://api.search.brave.com/app/keys').catch(err => setSaveError(readError(err)))}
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

      <div className="panel settings-block" hidden={section !== '导入与导出'}>
        <h3>导入与导出</h3>
        <p>导出 Markdown，或从已有的书签和链接开始。</p>
        <div className="discovery-feed-discover" style={{ marginBottom: 'var(--space-3)' }}>
          <button
            className="btn btn-small"
            disabled={libraryBusy}
            onClick={() => void exportLibrary()}
          >
            {libraryBusy ? '导出中…' : '导出全部为 Markdown'}
          </button>
          {libraryNote && <span className="hint">{libraryNote}</span>}
        </div>
        <div className="discovery-feed-discover" style={{ marginBottom: 'var(--space-3)' }}>
          <button
            className="btn btn-small"
            disabled={importBusy}
            onClick={() => void previewImport()}
          >
            {importBusy ? '读取中…' : '导入已有收藏'}
          </button>
          <span className="hint">Chrome 书签 / Pocket CSV / URL 列表</span>
        </div>
        {importNote && <div className="hint" style={{ marginBottom: 'var(--space-3)' }}>{importNote}</div>}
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
              <button className="btn btn-small btn-ghost" disabled={importBusy} onClick={() => setImportPreview(null)}>
                取消
              </button>
            </div>
            <div className="import-preview-list">
              {importPreview.omitted > 0 && <div role="status" className="hint">只预览前一万条。另有 {importPreview.omitted} 条需分批导入。</div>}
              {importOnlyUnread && !importItems.length && <div className="hint">没有可导入的未读收藏</div>}
              {importItems.slice(0, 8).map((item) => (
                <div className="import-preview-row" key={item.url}>
                  <span>{item.title || item.url}</span>
                  <span className="hint">{item.url}</span>
                </div>
              ))}
              {importItems.length > 8 && (
                <div className="hint">还有 {importItems.length - 8} 条…</div>
              )}
            </div>
            <div className="import-preview-actions">
              {importPreview.kind === 'pocket' && (
                <button
                  aria-pressed={importOnlyUnread}
                  disabled={importBusy}
                  className="btn btn-small"
                  onClick={() => setImportOnlyUnread((value) => !value)}
                >
                  {importOnlyUnread ? '只导入未读：开' : '只导入未读：关'}
                </button>
              )}
              <button className="btn btn-small btn-primary" disabled={importBusy || importItems.length === 0}
                onClick={() => void runImport()}>
                {importBusy ? '加入队列中…' : `导入 ${importItems.length} 条`}
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="panel settings-block" hidden={section !== '资料与存储'}>
        <h3>资料与存储</h3>
        <p>检查重复资料，合并前请核对要保留的内容。</p>
        <dl className="kv-grid settings-kv">
          <div className="kv-row">
            <dt>数据库</dt>
            <dd className="mono" data-tip={dbPath}>
              {middleEllipsis(dbPath, 54)}
            </dd>
          </div>
          <div className="kv-row">
            <dt>全文索引</dt>
            <dd className="mono">{fts ? 'FTS5 已启用' : 'FTS5 不可用，使用 LIKE 兜底'}</dd>
          </div>
          <div className="kv-row">
            <dt>构建时间</dt>
            <dd
              className="mono tabular"
              data-tip={buildTime ? fullDateTime(new Date(buildTime).getTime()) : undefined}
            >
              {buildTime ? new Date(buildTime).toLocaleString('zh-CN') : '未知'}
            </dd>
          </div>
        </dl>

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
                    <span className="hint">把下面这篇合并进上面这篇？</span>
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
                    <span className="hint">把上面这篇合并进下面这篇？</span>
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
      {section==='用量与预算' && <Meter/>}
      {section === '快捷键' && <section className="panel settings-block">
        <h3>快捷键</h3>
        {Object.entries({'搜索与命令':'⌘ K','添加资料':'⌘ N','今天 / 资料 / 主题 / 笔记':'⌘ 1 – 4',
          '本周 / 想法 / 研究记录':'⌘ 5 – 7','切换侧栏':'⌘ \\','预览选中资料':'空格',
          '切换沉浸阅读':'⌘ ⇧ F','打开设置':'⌘ ,','关闭弹层':'Esc'}).map(([label,key]) =>
          <div className="toggle" key={key}><span>{label}</span><kbd>{key}</kbd></div>)}
      </section>}
      {section === '隐私与数据' && <section className="panel settings-block">
        <h3>隐私与数据</h3>
        <p>资料库与原文快照保存在本机。使用在线模型、翻译或联网研究时，相关文本或查询会发送到配置的服务。公开分享会上传内容。</p>
        <p>移走的资料可在资料库底部恢复。备份不包含模型密钥。</p>
        <button className="btn btn-small" onClick={() => {setAdvancedOpen(true); setSection('备份与恢复')}}>管理备份</button>
      </section>}
      {section === '关于忆所' && <section className="panel settings-block">
        <h3>Loci · 忆所</h3><p>收藏、细读、联系与写作。</p>
        <button className="btn btn-small" onClick={() => setSection('快捷键')}>查看键盘操作</button>
      </section>}
        </div>
      </div>
    </div>
  )
}
