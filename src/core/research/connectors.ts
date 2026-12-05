import type { ResearchCandidate } from '../../shared/models.js'
import { cosine } from '../ai/embeddings.js'
import { tokenize } from '../util/tokenize.js'
import { contentPreferenceScore } from './quality.js'

export type FetchLike = typeof fetch

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function decodeXml(value: string): string {
  return normalizeText(
    value
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
        String.fromCodePoint(Number.parseInt(hex, 16)),
      )
      .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code))),
  )
}

function pick(entry: string, tag: string): string {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(entry)
  return decodeXml(match?.[1] ?? '')
}

export function canonicalizeUrl(raw: string): string {
  const trimmed = raw.trim()
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return trimmed
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|yclid$|ref$|source$|spm$)/i.test(key)) {
        url.searchParams.delete(key)
      }
    }
    url.hostname = url.hostname.replace(/^www\./i, '')
    url.pathname = url.pathname.replace(/\/+$/, '') || '/'
    return url.toString()
  } catch {
    return trimmed
  }
}

function timeoutSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(ms)
}

export async function searchHackerNews(
  query: string,
  limit = 5,
  fetchImpl: FetchLike = fetch,
): Promise<ResearchCandidate[]> {
  try {
    const url =
      'https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=' +
      encodeURIComponent(String(limit)) +
      '&query=' +
      encodeURIComponent(query)
    const response = await fetchImpl(url, { signal: timeoutSignal(15_000) })
    if (!response.ok) return []
    const json = (await response.json()) as {
      hits?: Array<{
        objectID?: string
        title?: string | null
        url?: string | null
        story_text?: string | null
        created_at_i?: number
        points?: number | null
        num_comments?: number | null
      }>
    }
    return (json.hits ?? []).flatMap((hit) => {
      const title = normalizeText(hit.title)
      if (!title) return []
      const objectId = hit.objectID ?? title
      const storyText = normalizeText(hit.story_text)
      // 只收 HN 的外链文章。Ask HN / 讨论串本身不是可读的长文来源。
      if (!hit.url?.trim()) return []
      const url = canonicalizeUrl(hit.url)
      const points = hit.points ?? 0
      const comments = hit.num_comments ?? 0
      return [
        {
          id: `hn:${objectId}`,
          title,
          url,
          summary: storyText || `${points} points · ${comments} comments`,
          source: 'Hacker News',
          publishedAt: hit.created_at_i ? hit.created_at_i * 1000 : undefined,
          quality: Math.max(0.35, Math.min(1, (points + comments * 2) / 200)),
        } satisfies ResearchCandidate,
      ]
    })
  } catch {
    return []
  }
}

export function parseArxivAtom(xml: string): ResearchCandidate[] {
  const entries = /<entry>([\s\S]*?)<\/entry>/gi
  const candidates: ResearchCandidate[] = []
  let match: RegExpExecArray | null
  while ((match = entries.exec(xml)) !== null) {
    const entry = match[1] ?? ''
    const title = pick(entry, 'title')
    if (!title) continue
    const id = pick(entry, 'id')
    const absUrl = id.replace(/^http:\/\//i, 'https://').replace(/v\d+$/i, '')
    if (!absUrl) continue
    const summary = pick(entry, 'summary')
    const published = pick(entry, 'published')
    const publishedAt = published ? Date.parse(published) : undefined
    candidates.push({
      id: `arxiv:${absUrl}`,
      title,
      url: canonicalizeUrl(absUrl),
      summary,
      source: 'arXiv',
      publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
      quality: 0.78,
    })
  }
  return candidates
}

export async function searchArxiv(
  query: string,
  limit = 5,
  fetchImpl: FetchLike = fetch,
): Promise<ResearchCandidate[]> {
  try {
    const search = `all:${query.replace(/["'()]/g, ' ').replace(/\s+/g, ' ').trim()}`
    const url =
      'https://export.arxiv.org/api/query?search_query=' +
      encodeURIComponent(search) +
      '&start=0&max_results=' +
      encodeURIComponent(String(limit)) +
      '&sortBy=relevance'
    const response = await fetchImpl(url, { signal: timeoutSignal(20_000) })
    if (!response.ok) return []
    return parseArxivAtom(await response.text()).slice(0, limit)
  } catch {
    return []
  }
}

export interface MergeCandidateOptions {
  knownUrls?: Set<string>
  limit?: number
}

/** 按规范 URL 去重，并过滤掉库里已经有的地址。 */
export function mergeCandidates(
  groups: ResearchCandidate[][],
  options: MergeCandidateOptions = {},
): ResearchCandidate[] {
  const known = options.knownUrls ?? new Set<string>()
  const seen = new Map<string, ResearchCandidate>()
  const seenTitles = new Set<string>()
  for (const candidate of groups.flat()) {
    const url = canonicalizeUrl(candidate.url)
    if (!url || known.has(url)) continue
    const existing = seen.get(url)
    if (existing) {
      if ((candidate.quality ?? 0) > (existing.quality ?? 0)) {
        seen.set(url, { ...existing, ...candidate, url })
      }
      continue
    }
    const titleKey = candidate.title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}+#]+/gu, '')
    if (seenTitles.has(titleKey)) continue
    seenTitles.add(titleKey)
    seen.set(url, { ...candidate, url })
  }
  return [...seen.values()].slice(0, Math.max(1, options.limit ?? 20))
}

function lexicalRelevance(question: string, candidate: ResearchCandidate): number {
  const terms = new Set(tokenize(question).filter((term) => term.length >= 2))
  if (terms.size === 0) return 0
  const text = new Set(tokenize(`${candidate.title} ${candidate.summary}`))
  let hits = 0
  for (const term of terms) if (text.has(term)) hits++
  return hits / terms.size
}

function recencyScore(publishedAt?: number): number {
  if (!publishedAt) return 0.5
  const ageDays = Math.max(0, (Date.now() - publishedAt) / (24 * 60 * 60 * 1000))
  if (ageDays <= 30) return 1
  if (ageDays >= 730) return 0
  return 1 - ageDays / 730
}

export interface NegativeSignals {
  /** 被忽略过的域名 → 次数 */
  domains?: Map<string, number>
  /** 被忽略过的标题/摘要词 */
  terms?: Set<string>
}

function candidateHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

export function scoreCandidates(
  candidates: ResearchCandidate[],
  question: string,
  queryVector?: Float32Array | null,
  candidateVectors?: Float32Array[] | null,
  negative?: NegativeSignals,
  preferChinese = false,
): ResearchCandidate[] {
  return candidates
    .map((candidate, index) => {
      const vector = candidateVectors?.[index]
      const relevance =
        queryVector && vector
          ? Math.max(0, cosine(queryVector, vector))
          : lexicalRelevance(question, candidate)
      const content = contentPreferenceScore(candidate)
      const base =
        relevance * 0.62 +
        (candidate.quality ?? 0.5) * 0.16 +
        recencyScore(candidate.publishedAt) * 0.08 +
        content.score * 0.14
      const domainHits = negative?.domains?.get(candidateHost(candidate.url)) ?? 0
      let overlap = 0
      if (negative?.terms && negative.terms.size > 0) {
        const terms = new Set(
          tokenize(`${candidate.title} ${candidate.summary}`).filter(
            (term) => term.length >= 2,
          ),
        )
        for (const term of negative.terms) if (terms.has(term)) overlap++
      }
      const termRatio = negative?.terms?.size
        ? overlap / Math.min(negative.terms.size, 30)
        : 0
      const penalty =
        Math.min(0.24, domainHits * 0.06) + Math.min(0.2, termRatio * 0.45)
      const chinese = /[\u3400-\u9fff]/.test(
        `${candidate.title} ${candidate.summary}`,
      )
      const chineseBoost = preferChinese ? (chinese ? 0.15 : -0.03) : 0
      const sourceBoost = /掘金|知乎/.test(candidate.source) ? 0.05 : 0
      return {
        ...candidate,
        relevance,
        contentScore: content.score,
        contentLabels: content.labels,
        lowQuality: content.lowQuality,
        score: base - penalty + chineseBoost + sourceBoost,
      }
    })
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
}

interface Cached<T> {
  at: number
  value: T
}

const feedCache = new Map<string, Cached<ResearchCandidate[]>>()
const lobsterCache: { current: Cached<ResearchCandidate[]> | null } = { current: null }
const FEED_TTL = 10 * 60_000

export function clearConnectorCache(): void {
  feedCache.clear()
  lobsterCache.current = null
}

function absoluteUrl(value: string, base: string): string {
  try {
    return canonicalizeUrl(new URL(value, base).toString())
  } catch {
    return canonicalizeUrl(value)
  }
}

/** 解析 RSS 2.0 和 Atom；坏条目跳过，不影响整个订阅。 */
export function parseFeed(
  xml: string,
  feedUrl: string,
): { title: string; candidates: ResearchCandidate[] } {
  const isAtom = /<feed[\s>]/i.test(xml)
  const feedTitle = pick(xml, 'title') || new URL(feedUrl).hostname.replace(/^www\./, '')
  const entries = isAtom
    ? xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? []
    : xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? []

  const candidates: ResearchCandidate[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const title = pick(entry, 'title')
    if (!title || title.length < 4) continue
    // 自动抓取时不要收明显是广告/活动/招聘的条目。
    if (/(招聘|活动报名|直播预告|优惠券|折扣|抽奖|广告|推广位)/.test(title)) continue
    const atomAlternate =
      /<link\b[^>]*rel="alternate"[^>]*href="([^"]+)"/i.exec(entry)?.[1] ??
      /<link\b[^>]*href="([^"]+)"[^>]*rel="alternate"/i.exec(entry)?.[1]
    const atomPlain = /<link\b(?![^>]*\brel=)[^>]*href="([^"]+)"/i.exec(entry)?.[1]
    const atomLink = atomAlternate ?? atomPlain ?? /<link\b[^>]*href="([^"]+)"/i.exec(entry)?.[1]
    const rawLink = isAtom ? atomLink : pick(entry, 'link') || pick(entry, 'guid')
    if (!rawLink) continue
    const url = absoluteUrl(rawLink, feedUrl)
    if (!/^https?:/i.test(url) || seen.has(url)) continue
    seen.add(url)
    const summary = pick(entry, 'description') || pick(entry, 'summary') || pick(entry, 'content')
    const published = pick(entry, 'pubDate') || pick(entry, 'published') || pick(entry, 'updated')
    const publishedAt = published ? Date.parse(published) : undefined
    const baseTrust = domainTrust(url)
    const quality = Math.max(
      0.45,
      baseTrust - (summary.length < 60 ? 0.08 : 0),
    )
    candidates.push({
      id: `feed:${url}`,
      title,
      url,
      summary,
      source: feedTitle,
      publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
      quality,
    })
  }
  return { title: feedTitle, candidates }
}

const FEED_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 knowledge-graph/0.1',
  accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
}

export async function fetchFeedCandidates(
  feeds: string[],
  limitPerFeed = 6,
  fetchImpl: FetchLike = fetch,
): Promise<ResearchCandidate[]> {
  const limit = Math.max(1, Math.min(limitPerFeed, 12))
  const results = await Promise.all(
    feeds.slice(0, 20).map(async (feedUrl) => {
      const cached = feedCache.get(feedUrl)
      if (cached && Date.now() - cached.at < FEED_TTL) return cached.value
      try {
        const response = await fetchImpl(feedUrl, {
          headers: FEED_HEADERS,
          signal: timeoutSignal(20_000),
        })
        if (!response.ok) {
          feedCache.set(feedUrl, { at: Date.now(), value: [] })
          return []
        }
        const size = Number(
          response.headers?.get?.('content-length') ?? 0,
        )
        if (size > 2_000_000) {
          feedCache.set(feedUrl, { at: Date.now(), value: [] })
          return []
        }
        const parsed = parseFeed(await response.text(), feedUrl)
        const sorted = parsed.candidates
          .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
          .slice(0, limit)
        feedCache.set(feedUrl, { at: Date.now(), value: sorted })
        return sorted
      } catch {
        // 失败也缓存，避免每轮都卡在同一个坏源上。
        feedCache.set(feedUrl, { at: Date.now(), value: [] })
        return []
      }
    }),
  )
  return results.flat()
}

export async function searchLobsters(
  limit = 12,
  fetchImpl: FetchLike = fetch,
): Promise<ResearchCandidate[]> {
  const cached = lobsterCache.current
  if (cached && Date.now() - cached.at < FEED_TTL) return cached.value.slice(0, limit)
  try {
    const response = await fetchImpl('https://lobste.rs/hottest.json', {
      signal: timeoutSignal(15_000),
    })
    if (!response.ok) return []
    const json = (await response.json()) as Array<{
      short_id?: string
      title?: string
      url?: string
      description_plain?: string
      score?: number
      comment_count?: number
      created_at?: string
    }>
    const candidates = json.flatMap((story) => {
      const title = normalizeText(story.title)
      const url = story.url?.trim()
      if (!title || !url) return []
      const score = story.score ?? 0
      const comments = story.comment_count ?? 0
      const createdAt = story.created_at ? Date.parse(story.created_at) : undefined
      return [
        {
          id: `lobsters:${story.short_id ?? url}`,
          title,
          url: canonicalizeUrl(url),
          summary:
            normalizeText(story.description_plain) ||
            `${score} points · ${comments} comments`,
          source: 'Lobsters',
          publishedAt: Number.isFinite(createdAt) ? createdAt : undefined,
          quality: Math.max(0.4, Math.min(1, (score + comments * 2) / 100)),
        } satisfies ResearchCandidate,
      ]
    })
    lobsterCache.current = { at: Date.now(), value: candidates }
    return candidates.slice(0, limit)
  } catch {
    return []
  }
}

/** 通用网页搜索：Brave 和 Bing 的官方 Web Search API。 */
export async function searchJuejin(
  query: string,
  limit = 6,
  fetchImpl: FetchLike = fetch,
): Promise<ResearchCandidate[]> {
  const count = Math.max(1, Math.min(limit, 10))
  try {
    const url =
      'https://api.juejin.cn/search_api/v1/search?query=' +
      encodeURIComponent(query) +
      `&id_type=0&cursor=0&limit=${count * 2}&search_type=0&sort_type=0`
    const response = await fetchImpl(url, {
      headers: FEED_HEADERS,
      signal: timeoutSignal(20_000),
    })
    if (!response.ok) return []
    const json = (await response.json()) as {
      data?: Array<{
        result_type?: number
        result_model?: {
          article_info?: {
            article_id?: string
            title?: string
            brief_content?: string
            ctime?: string
            view_count?: number
            digg_count?: number
            collect_count?: number
          }
        }
      }>
    }
    const seen = new Set<string>()
    const results: ResearchCandidate[] = []
    for (const item of json.data ?? []) {
      if (item.result_type !== 2) continue
      const info = item.result_model?.article_info
      const articleId = info?.article_id
      const title = normalizeText(info?.title)
      if (!articleId || !title) continue
      const url = `https://juejin.cn/post/${articleId}`
      if (seen.has(url)) continue
      seen.add(url)
      const digg = Number(info?.digg_count ?? 0)
      const collect = Number(info?.collect_count ?? 0)
      const engagement = Math.min(0.16, (digg + collect * 2) / 2400)
      results.push({
        id: `juejin:${articleId}`,
        title,
        url,
        summary: normalizeText(info?.brief_content) || `${info?.view_count ?? 0} 阅读`,
        source: '掘金',
        publishedAt: info?.ctime ? Number(info.ctime) * 1000 : undefined,
        quality: Math.min(0.92, 0.68 + engagement),
      })
      if (results.length >= count) break
    }
    return results
  } catch {
    return []
  }
}

export async function searchWeb(
  query: string,
  limit: number,
  provider: 'brave' | 'bing' | 'serper' | 'tavily',
  apiKey: string,
  fetchImpl: FetchLike = fetch,
  options: { includeRawContent?: boolean; includeDomains?: string[] } = {},
): Promise<ResearchCandidate[]> {
  const count = Math.max(1, Math.min(limit, 10))
  try {
    if (provider === 'brave') {
      const response = await fetchImpl(
        `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`,
        {
          signal: timeoutSignal(20_000),
          headers: {
            accept: 'application/json',
            'x-subscription-token': apiKey,
          },
        },
      )
      if (!response.ok) return []
      const json = (await response.json()) as {
        web?: {
          results?: Array<{
            title?: string
            url?: string
            description?: string
            page_age?: string
          }>
        }
      }
      return (json.web?.results ?? []).flatMap((item) => {
        const title = normalizeText(item.title)
        const url = item.url?.trim()
        if (!title || !url) return []
        return [
          {
            id: `brave:${canonicalizeUrl(url)}`,
            title,
            url: canonicalizeUrl(url),
            summary: normalizeText(item.description),
            source: 'Brave',
            publishedAt: item.page_age ? Date.parse(item.page_age) : undefined,
            quality: Math.max(0.55, domainTrust(canonicalizeUrl(url))),
          } satisfies ResearchCandidate,
        ]
      })
    }

    if (provider === 'serper') {
      const chinese = /\p{Script=Han}/u.test(query)
      const response = await fetchImpl('https://google.serper.dev/search', {
        method: 'POST',
        signal: timeoutSignal(20_000),
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
        },
        body: JSON.stringify({
          q: query,
          num: count,
          gl: chinese ? 'cn' : 'us',
          hl: chinese ? 'zh-cn' : 'en',
        }),
      })
      if (!response.ok) return []
      const json = (await response.json()) as {
        organic?: Array<{ title?: string; link?: string; snippet?: string; date?: string }>
      }
      return (json.organic ?? []).flatMap((item) => {
        const title = normalizeText(item.title)
        const url = item.link?.trim()
        if (!title || !url) return []
        return [
          {
            id: `serper:${canonicalizeUrl(url)}`,
            title,
            url: canonicalizeUrl(url),
            summary: normalizeText(item.snippet),
            source: 'Serper',
            publishedAt: item.date ? Date.parse(item.date) : undefined,
            quality: Math.max(0.55, domainTrust(canonicalizeUrl(url))),
          } satisfies ResearchCandidate,
        ]
      })
    }

    if (provider === 'tavily') {
      const site = /site:([^\s]+)/i.exec(query)?.[1]?.replace(/^www\./i, '')
      const cleanQuery = query.replace(/site:[^\s]+/gi, ' ').replace(/\s+/g, ' ').trim()
      const response = await fetchImpl('https://api.tavily.com/search', {
        method: 'POST',
        signal: timeoutSignal(20_000),
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          query: cleanQuery || query,
          search_depth: 'basic',
          max_results: count,
          include_answer: false,
          include_raw_content: options.includeRawContent ?? false,
          include_images: false,
          topic: 'general',
          ...(options.includeDomains?.length
            ? { include_domains: options.includeDomains }
            : site
              ? { include_domains: [site] }
              : {}),
        }),
      })
      if (!response.ok) return []
      const json = (await response.json()) as {
        results?: Array<{
          title?: string
          url?: string
          content?: string
          raw_content?: string
          published_date?: string
          score?: number
        }>
      }
      return (json.results ?? []).flatMap((item) => {
        const title = normalizeText(item.title)
        const url = item.url?.trim()
        if (!title || !url) return []
        return [
          {
            id: `tavily:${canonicalizeUrl(url)}`,
            title,
            url: canonicalizeUrl(url),
            summary: normalizeText(item.content),
            rawContent: item.raw_content || undefined,
            source: 'Tavily',
            publishedAt: item.published_date
              ? Date.parse(item.published_date)
              : undefined,
            quality: Math.max(0.55, domainTrust(canonicalizeUrl(url))),
          } satisfies ResearchCandidate,
        ]
      })
    }

    const response = await fetchImpl(
      `https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}&count=${count}`,
      {
        signal: timeoutSignal(20_000),
        headers: {
          accept: 'application/json',
          'ocp-apim-subscription-key': apiKey,
        },
      },
    )
    if (!response.ok) return []
    const json = (await response.json()) as {
      webPages?: {
        value?: Array<{ name?: string; url?: string; snippet?: string }>
      }
    }
    return (json.webPages?.value ?? []).flatMap((item) => {
      const title = normalizeText(item.name)
      const url = item.url?.trim()
      if (!title || !url) return []
      return [
        {
          id: `bing:${canonicalizeUrl(url)}`,
          title,
          url: canonicalizeUrl(url),
          summary: normalizeText(item.snippet),
          source: 'Bing',
          quality: Math.max(0.55, domainTrust(canonicalizeUrl(url))),
        } satisfies ResearchCandidate,
      ]
    })
  } catch {
    return []
  }
}

/** 热榜是查询无关来源，按检索词过滤后再进入候选。 */
export async function searchLobstersForQuery(
  query: string,
  limit = 10,
  fetchImpl: FetchLike = fetch,
): Promise<ResearchCandidate[]> {
  const stories = await searchLobsters(50, fetchImpl)
  const terms = new Set(
    tokenize(query)
      .filter((term) => term.length >= 2)
      .map((term) => term.toLowerCase()),
  )
  if (terms.size === 0) return stories.slice(0, limit)
  return stories
    .filter((story) =>
      tokenize(`${story.title} ${story.summary}`).some((term) =>
        terms.has(term.toLowerCase()),
      ),
    )
    .slice(0, limit)
}

/** 默认中文技术源；用户可以在设置里关闭「中文内容优先」。 */
// 只保留偏深度/技术实践的中文源；新闻站和工具推荐站不再默认加入。
/** 长文源：默认只从这里取每日阅读，不再用新闻/工具站凑数。 */
export const CHINESE_LONG_FORM_FEEDS = [
  'https://www.infoq.cn/feed',
  'https://www.ruanyifeng.com/blog/atom.xml',
  'https://tech.meituan.com/feed/',
]

/** 少量英文长文源，作为中文供给不足时的补充；会自动补中文标题和摘要。 */
export const ENGLISH_LONG_FORM_FEEDS = [
  'https://simonwillison.net/atom/everything/',
  'https://fly.io/blog/feed.xml',
  'https://blog.cloudflare.com/rss/',
  'https://aeon.co/feed.rss',
  'https://www.quantamagazine.org/feed/',
  'https://asteriskmag.com/feed',
]

export const LONG_FORM_FEEDS = [
  ...CHINESE_LONG_FORM_FEEDS,
  ...ENGLISH_LONG_FORM_FEEDS,
]

const DOMAIN_TRUST: Record<string, number> = {
  'sspai.com': 0.8,
  'infoq.cn': 0.9,
  'qbitai.com': 0.65,
  'juejin.cn': 0.68,
  'cnblogs.com': 0.6,
  'oschina.net': 0.6,
  'ithome.com': 0.5,
  'leiphone.com': 0.65,
  'geekpark.net': 0.65,
  '36kr.com': 0.55,
  'ifanr.com': 0.65,
  'tmtpost.com': 0.6,
  'ruanyifeng.com': 0.92,
  'meituan.com': 0.9,
  'arxiv.org': 0.92,
  'news.ycombinator.com': 0.7,
  'lobste.rs': 0.72,
  'europepmc.org': 0.93,
  'pmc.ncbi.nlm.nih.gov': 0.95,
}

export function domainTrust(url: string): number {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
    for (const [domain, trust] of Object.entries(DOMAIN_TRUST)) {
      if (host === domain || host.endsWith(`.${domain}`)) return trust
    }
  } catch {
    /* ignore */
  }
  return 0.55
}

/** 健康和医学方向用 Europe PMC，拿到的是研究论文而不是新闻。 */
export async function searchEuropePmc(
  query: string,
  limit = 5,
  fetchImpl: FetchLike = fetch,
): Promise<ResearchCandidate[]> {
  try {
    const url =
      'https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=' +
      encodeURIComponent(query) +
      '&format=json&resultType=core&pageSize=' +
      encodeURIComponent(String(Math.max(1, Math.min(limit, 10))))
    const response = await fetchImpl(url, { signal: timeoutSignal(20_000) })
    if (!response.ok) return []
    const json = (await response.json()) as {
      resultList?: {
        result?: Array<{
          id?: string
          title?: string
          abstractText?: string
          journalTitle?: string
          pubYear?: string
          doi?: string
          pmcid?: string
        }>
      }
    }
    return (json.resultList?.result ?? []).flatMap((item) => {
      const title = normalizeText(item.title)
      if (!title || !item.id) return []
      const url = item.pmcid
        ? `https://pmc.ncbi.nlm.nih.gov/articles/${item.pmcid}/`
        : `https://europepmc.org/article/MED/${item.id}`
      const summary = normalizeText(item.abstractText)
      return [
        {
          id: `europepmc:${item.id}`,
          title,
          url: canonicalizeUrl(url),
          summary:
            `${summary}${item.journalTitle ? `\n\n期刊：${item.journalTitle}` : ''}`.trim(),
          source: 'Europe PMC',
          publishedAt: item.pubYear
            ? new Date(`${item.pubYear}-01-01T00:00:00Z`).getTime()
            : undefined,
          quality: 0.92,
        } satisfies ResearchCandidate,
      ]
    })
  } catch {
    return []
  }
}
