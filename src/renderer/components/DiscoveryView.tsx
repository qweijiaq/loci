import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import type {
  DiscoveryCandidateRecord,
  DiscoveryOverview,
} from '../../shared/models.js'
import type { PublicSettings } from '../../shared/protocol.js'
import { readError } from '../lib.js'

export function DiscoveryView({
  refreshKey,
  onOpenItem,
  onOpenSettings,
  modeSwitch,
}: {
  refreshKey: number
  onOpenItem: (id: string, passageId?: string) => void
  onOpenSettings: () => void
  modeSwitch?: ReactNode
}) {
  const [overview, setOverview] = useState<DiscoveryOverview | null>(null)
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [starting, setStarting] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [showIgnored, setShowIgnored] = useState(false)
  const [showAllPool, setShowAllPool] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const startedAt = useRef(0)

  const load = useCallback(async () => {
    try {
      const [nextOverview, health] = await Promise.all([
        window.kg.discoveryOverview(),
        window.kg.health(),
      ])
      setOverview(nextOverview)
      setSettings(health.settings)
      setError('')
      if (!nextOverview.running && Date.now() - startedAt.current > 2500) {
        setStarting(false)
      }
    } catch (err) {
      setError(readError(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  useEffect(() => {
    const off = window.kg.onDiscoveryChanged(() => {
      void load()
    })
    return off
  }, [load])

  useEffect(() => {
    if (!starting && !overview?.running) return
    // discoveryChanged 已覆盖关键节点，这里只是低频兜底刷新进度
    const timer = window.setInterval(() => {
      void load()
    }, 8000)
    return () => window.clearInterval(timer)
  }, [starting, overview?.running, load])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  async function runNow() {
    setError('')
    setNotice('')
    startedAt.current = Date.now()
    setStarting(true)
    try {
      const result = await window.kg.runDiscovery()
      if (!result.started) {
        setStarting(false)
        setNotice(result.message ?? '暂时不能开始')
      }
    } catch (err) {
      setStarting(false)
      setError(readError(err))
    }
  }

  async function ingest(candidate: DiscoveryCandidateRecord) {
    setBusyId(candidate.id)
    setError('')
    try {
      const result = await window.kg.ingestDiscoveryCandidate(candidate.id)
      if (!result.ok) throw new Error(result.message ?? '消化失败')
      setNotice(`已消化：${candidate.title}`)
      await load()
      if (result.sourceId) onOpenItem(result.sourceId)
    } catch (err) {
      setError(readError(err))
    } finally {
      setBusyId(null)
    }
  }

  async function setIgnored(candidate: DiscoveryCandidateRecord, ignored: boolean) {
    setBusyId(candidate.id)
    setError('')
    try {
      const result = await window.kg.ignoreDiscoveryCandidate(candidate.id, ignored)
      if (!result.ok) throw new Error(result.message ?? '操作失败')
      setNotice(ignored ? '已忽略这条候选' : '已恢复到候选池')
      await load()
    } catch (err) {
      setError(readError(err))
    } finally {
      setBusyId(null)
    }
  }

  const running = Boolean(overview?.running || starting)
  const latestRun = overview?.runs[0] ?? null
  const pool = (overview?.candidates ?? []).filter(
    (candidate) => candidate.status === 'candidate' && !candidate.ignored,
  )
  const ignoredPool = (overview?.candidates ?? []).filter(
    (candidate) => candidate.status === 'candidate' && candidate.ignored,
  )
  const visiblePool = showAllPool ? pool : pool.slice(0, 10)
  const visibleIgnored = showAllPool ? ignoredPool : ignoredPool.slice(0, 10)
  const latestCandidates = latestRun
    ? (overview?.candidates ?? []).filter((candidate) => candidate.runId === latestRun.id)
    : []
  const latestIngested = latestCandidates.filter((candidate) => candidate.status === 'ingested')

  return (
    <div className="main-inner discovery-view">
      <div className="page-head">
        <div>
          <h1 className="page-title">发现</h1>
          <div className="page-sub">
            优先中文，只收长文，不收论文。
          </div>
        </div>
        <div className="item-head-actions">
          {modeSwitch}
          <button className="btn btn-small btn-primary" disabled={running} onClick={() => void runNow()}>
            {running ? '正在找…' : '现在找一轮'}
          </button>
        </div>
      </div>

      {notice && <div className="inbox-notice">{notice}</div>}
      {error && <div className="error">{error}</div>}

      <div className="discovery-status">
        <span className={settings?.discoveryEnabled ? 'discovery-dot on' : 'discovery-dot'} />
        <span>
          {settings?.discoveryEnabled
            ? `自动发现已开启 · 每天 ${String(settings.discoveryHour).padStart(2, '0')}:00 · 最多消化 ${settings.discoveryLimit} 篇`
            : '自动发现未开启，仍可以手动运行'}
        </span>
        <span className="discovery-search-status">
          {settings?.searchProvider && settings.searchProvider !== 'none'
            ? `搜索引擎：${
                settings.searchProvider === 'brave'
                  ? 'Brave'
                  : settings.searchProvider === 'serper'
                    ? 'Serper（Google）'
                    : settings.searchProvider === 'tavily'
                      ? 'Tavily'
                      : 'Bing'
              }`
            : '搜索引擎未配置，只靠长文源'}
        </span>
      </div>

      {settings?.searchProvider === 'none' && (
        <div className="discovery-search-cta">
          <div>
            <b>想发现全网长文？</b>
            <span className="hint">
              配置 Tavily / Serper / Brave 搜索 API 后，会按主题搜索长文站点，不再只靠订阅源。
            </span>
          </div>
          <button className="btn btn-small" onClick={onOpenSettings}>
            去配置搜索
          </button>
        </div>
      )}

      {running && (
        <div className="panel discovery-running">
          <span className="discovery-spinner" />
          <div>
            <div>AI 正在找资料…</div>
            <div className="hint">会先生成检索式，再筛选候选，最后消化最相关的几篇。</div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="panel topic-loading">正在读取发现记录…</div>
      ) : !latestRun ? (
        <div className="panel inbox-empty">
          <div className="inbox-empty-title">还没有发现记录。</div>
          <div className="inbox-empty-sub">
            点「现在找一轮」，或在设置里开启自动发现。没有 6000 字以上、至少 5 段正文的长文就空着，不拿短文章凑数。
          </div>
        </div>
      ) : (
        <>
          <section className="panel discovery-run">
            <div className="discovery-run-head">
              <div>
                <div className="section-label">最近一次发现</div>
                <div className="discovery-run-title">
                  {latestRun.seedReason || '自动发现'}
                </div>
                <div className="hint">
                  {formatTime(latestRun.createdAt)} ·{' '}
                  {latestRun.trigger === 'scheduled' ? '定时运行' : '手动运行'} ·{' '}
                  {latestRun.candidateCount} 条候选 · 新增 {latestRun.ingestedCount} 篇
                  {latestRun.failedCount > 0 ? (
                    <span title="文章太短、抽不出正文或网络失败">
                      {` · ${latestRun.failedCount} 篇跳过`}
                    </span>
                  ) : null}
                </div>
              </div>
              <span className="discovery-run-plus">+{latestRun.ingestedCount}</span>
            </div>

            {latestRun.queries.length > 0 && (
              <div className="discovery-queries">
                {latestRun.queries.map((query) => (
                  <span className="discovery-query" key={query}>
                    {query}
                  </span>
                ))}
              </div>
            )}

            {latestIngested.length > 0 ? (
              <div className="discovery-ingested">
                {latestIngested.map((candidate) => (
                  <button
                    className="discovery-ingested-item"
                    key={candidate.id}
                    onClick={() => candidate.sourceId && onOpenItem(candidate.sourceId)}
                  >
                    <span className="discovery-source">{candidate.source}</span>
                    <span>{candidate.titleZh || candidate.title}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="hint" style={{ marginTop: 10 }}>
                这次没有自动消化新资料。
              </div>
            )}
          </section>

          <section className="discovery-pool">
            <div className="discovery-pool-head">
              <div className="section-label">{showIgnored ? '已忽略' : '候选池'}</div>
              <div className="discovery-pool-actions">
                {ignoredPool.length > 0 && (
                  <button
                    className="btn btn-small btn-ghost"
                    onClick={() => setShowIgnored((value) => !value)}
                  >
                    {showIgnored ? '返回候选池' : `已忽略 ${ignoredPool.length}`}
                  </button>
                )}
                <span className="hint">
                  {(showIgnored ? ignoredPool : pool).length} 条
                </span>
                {((showIgnored ? ignoredPool : pool).length > 10) && (
                  <button className="btn btn-small btn-ghost" onClick={() => setShowAllPool((value) => !value)}>
                    {showAllPool ? '收起' : '显示全部'}
                  </button>
                )}
              </div>
            </div>
            {(showIgnored ? visibleIgnored : visiblePool).length === 0 ? (
              <div className="panel topic-loading">
                {showIgnored ? '还没有忽略过候选。' : '没有待消化的候选。'}
              </div>
            ) : (
              <div className="discovery-list">
                {(showIgnored ? visibleIgnored : visiblePool).map((candidate) => (
                  <div className="panel discovery-candidate" key={candidate.id}>
                    <div className="discovery-candidate-main">
                      <div className="discovery-candidate-top">
                        <span className="discovery-source">{candidate.source}</span>
                        <span className="discovery-candidate-title">
                          {candidate.titleZh || candidate.title}
                        </span>
                        <span
                          className="discovery-score"
                          title="综合相关性、来源质量和时效"
                        >
                          {Math.round(candidate.score * 100)}
                        </span>
                      </div>
                      {candidate.titleZh && (
                        <div className="discovery-candidate-original">{candidate.title}</div>
                      )}
                      {candidate.summaryZh && (
                        <div className="discovery-candidate-summary">{candidate.summaryZh}</div>
                      )}
                      {candidate.reason && (
                        <div className="discovery-candidate-reason">{candidate.reason}</div>
                      )}
                    </div>
                    <div className="discovery-candidate-actions">
                      {showIgnored ? (
                        <button
                          className="btn btn-small"
                          disabled={busyId === candidate.id}
                          onClick={() => void setIgnored(candidate, false)}
                        >
                          恢复
                        </button>
                      ) : (
                        <>
                          <button
                            className="btn btn-small btn-ghost"
                            disabled={busyId === candidate.id}
                            onClick={() => void setIgnored(candidate, true)}
                          >
                            不感兴趣
                          </button>
                          <button
                            className="btn btn-small"
                            disabled={busyId === candidate.id}
                            onClick={() => void ingest(candidate)}
                          >
                            {busyId === candidate.id ? '消化中…' : '消化'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {overview && overview.runs.length > 1 && (
            <section className="discovery-history">
              <div className="section-label">之前的发现</div>
              {overview.runs.slice(1, 5).map((run) => (
                <div className="discovery-history-row" key={run.id}>
                  <span>{formatTime(run.createdAt)}</span>
                  <span className="discovery-history-seed">{run.seedReason || '自动发现'}</span>
                  <span>+{run.ingestedCount}</span>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  )
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

