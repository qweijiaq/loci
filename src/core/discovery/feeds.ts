import type { FeedSuggestion } from '../../shared/models.js'
import type { Db } from '../db/db.js'
import { canonicalizeUrl, type FetchLike } from '../research/connectors.js'

const FALLBACK_PATHS = ['/feed', '/rss', '/atom.xml', '/feed.xml', '/index.xml']
const DEFAULT_SITES = 8

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
}

export function siteOrigin(uri: string): string | null {
  try {
    const url = new URL(uri)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return `${url.protocol}//${url.hostname.replace(/^www\./, '')}`
  } catch {
    return null
  }
}

function resolveUrl(href: string, base: string): string | null {
  try {
    const url = new URL(decodeEntities(href.trim()), base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return canonicalizeUrl(url.toString())
  } catch {
    return null
  }
}

/**
 * 从网页的 <link rel="alternate" type="application/rss+xml"> 里找订阅地址。
 * 同时兼容 href 在 type 前后的写法。
 */
export function parseFeedLinks(html: string, baseUrl: string): FeedSuggestion[] {
  const tags = html.match(/<link\b[^>]*>/gi) ?? []
  const result: FeedSuggestion[] = []
  const seen = new Set<string>()
  for (const tag of tags) {
    const type = /type=["']([^"']+)["']/i.exec(tag)?.[1] ?? ''
    // 只认 RSS/Atom；不要 OpenSearch、sitemap 这类 application/xml。
    if (!/(rss|atom)\+xml/i.test(type)) continue
    const href = /href=["']([^"']+)["']/i.exec(tag)?.[1]
    if (!href) continue
    const url = resolveUrl(href, baseUrl)
    if (!url || seen.has(url)) continue
    seen.add(url)
    const title =
      decodeEntities(/title=["']([^"']*)["']/i.exec(tag)?.[1] ?? '').trim() ||
      siteOrigin(url) ||
      url
    result.push({ url, title, siteUrl: siteOrigin(baseUrl) ?? baseUrl })
  }
  return result
}

function feedTitle(xml: string, fallback: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(xml)
  if (!match) return fallback
  const title = decodeEntities(
    (match[1] ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim()
  return title || fallback
}

function looksLikeFeed(text: string, contentType: string | null): boolean {
  if (/(rss|atom)\+xml/i.test(contentType ?? '')) return true
  const head = text.slice(0, 800)
  return /<rss[\s>]|<feed[\s>]|<rdf:RDF/i.test(head)
}

interface FetchResult {
  ok: boolean
  text: string
  contentType: string | null
}

async function fetchText(
  url: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<FetchResult | null> {
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': 'SecondBrain/0.1 (+personal discovery)' },
    })
    if (!response.ok) return null
    return {
      ok: true,
      text: await response.text(),
      contentType: response.headers.get('content-type'),
    }
  } catch {
    return null
  }
}

export interface FeedDiscoveryOptions {
  existingFeeds?: string[]
  maxSites?: number
  maxPerSite?: number
  fetchImpl?: FetchLike
  timeoutMs?: number
}

export async function discoverFeedsForSites(
  sites: string[],
  options: FeedDiscoveryOptions = {},
): Promise<FeedSuggestion[]> {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 12_000
  const maxSites = Math.max(1, Math.min(options.maxSites ?? DEFAULT_SITES, 20))
  const maxPerSite = Math.max(1, Math.min(options.maxPerSite ?? 2, 4))
  const existing = new Set((options.existingFeeds ?? []).map((url) => canonicalizeUrl(url)))
  const existingOrigins = new Set(
    (options.existingFeeds ?? [])
      .map((url) => siteOrigin(url))
      .filter((origin): origin is string => Boolean(origin)),
  )

  const origins = Array.from(
    new Set(
      sites
        .map((site) => siteOrigin(site))
        .filter((origin): origin is string => Boolean(origin)),
    ),
  )
    .filter((origin) => !existingOrigins.has(origin))
    .slice(0, maxSites)

  const results = await Promise.all(
    origins.map(async (origin): Promise<FeedSuggestion[]> => {
      const page = await fetchText(`${origin}/`, fetchImpl, timeoutMs)
      const links = page ? parseFeedLinks(page.text, origin) : []
      const freshLinks = links
        .filter((link) => !existing.has(link.url))
        .slice(0, maxPerSite)
      if (freshLinks.length > 0) return freshLinks

      const fallbacks = await Promise.all(
        FALLBACK_PATHS.map(async (path) => {
          const url = canonicalizeUrl(`${origin}${path}`)
          if (existing.has(url)) return null
          const response = await fetchText(url, fetchImpl, timeoutMs)
          if (!response || !looksLikeFeed(response.text, response.contentType)) return null
          return {
            url,
            title: feedTitle(response.text, origin.replace(/^https?:\/\//, '')),
            siteUrl: origin,
          } satisfies FeedSuggestion
        }),
      )
      return fallbacks.filter((suggestion): suggestion is FeedSuggestion => Boolean(suggestion)).slice(0, 1)
    }),
  )

  const seen = new Set<string>()
  return results.flat().filter((suggestion) => {
    if (existing.has(suggestion.url) || seen.has(suggestion.url)) return false
    seen.add(suggestion.url)
    return true
  })
}

/** 从已保存的网页来源里自动找订阅地址。 */
export function discoverFeedsFromLibrary(
  db: Db,
  existingFeeds: string[],
  options: FeedDiscoveryOptions = {},
): Promise<FeedSuggestion[]> {
  const rows = db.all<{ uri: string }>(
    `SELECT uri FROM source
     WHERE uri LIKE 'http://%' OR uri LIKE 'https://%'
     ORDER BY fetched_at DESC LIMIT 300`,
  )
  return discoverFeedsForSites(
    rows.map((row) => row.uri),
    { ...options, existingFeeds },
  )
}
