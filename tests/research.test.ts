import { describe, expect, it } from 'vitest'

import { openDb } from '../src/core/db/db.js'
import {
  canonicalizeUrl,
  clearConnectorCache,
  domainTrust,
  fetchFeedCandidates,
  mergeCandidates,
  parseArxivAtom,
  parseFeed,
  scoreCandidates,
  searchEuropePmc,
  searchHackerNews,
  searchJuejin,
  searchLobsters,
  searchLobstersForQuery,
  searchWeb,
} from '../src/core/research/connectors.js'
import {
  planResearchQueries,
  runResearch,
  selectResearchCandidates,
  type ResearchEventPayload,
} from '../src/core/research/research.js'
import {
  needsChinese,
  translateResearchCandidates,
} from '../src/core/research/translate.js'
import type { ResearchCandidate } from '../src/shared/models.js'

function candidate(overrides: Partial<ResearchCandidate>): ResearchCandidate {
  return {
    id: 'c1',
    title: 'Attention Is All You Need',
    url: 'https://example.com/attention',
    summary: 'Self-attention replaces recurrence and enables parallel training.',
    source: 'arXiv',
    quality: 0.8,
    ...overrides,
  }
}

describe('canonicalizeUrl', () => {
  it('removes tracking params, fragment and www', () => {
    expect(
      canonicalizeUrl('https://www.Example.com/post/?utm_source=x&id=1#section'),
    ).toBe('https://example.com/post?id=1')
  })
})

describe('searchHackerNews', () => {
  it('keeps external stories and skips HN self-posts', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({
        hits: [
          {
            objectID: '42',
            title: 'A useful story',
            url: 'https://example.com/deep-dive?utm_source=hn',
            story_text: null,
            created_at_i: 1_700_000_000,
            points: 120,
            num_comments: 30,
          },
          {
            objectID: '43',
            title: 'Ask HN: a long discussion thread',
            url: null,
            story_text: 'Some <b>text</b> ' + 'useful detail '.repeat(20),
            created_at_i: 1_700_000_000,
            points: 5,
            num_comments: 1,
          },
        ],
      }),
    })) as unknown as typeof fetch

    const results = await searchHackerNews('attention', 3, fetchImpl)
    expect(results).toHaveLength(1)
    expect(results[0]?.title).toBe('A useful story')
    expect(results[0]?.url).toBe('https://example.com/deep-dive')
    expect(results[0]?.quality).toBeGreaterThan(0.8)
  })
})

describe('parseArxivAtom', () => {
  it('reads title, abstract and canonical abs URL', () => {
    const xml = `<feed><entry>
      <id>http://arxiv.org/abs/2403.01643v1</id>
      <published>2024-03-03T00:00:00Z</published>
      <title>New attention mechanisms</title>
      <summary>We study &amp; compare attention variants.</summary>
    </entry></feed>`
    const results = parseArxivAtom(xml)
    expect(results).toHaveLength(1)
    expect(results[0]?.url).toBe('https://arxiv.org/abs/2403.01643')
    expect(results[0]?.title).toBe('New attention mechanisms')
    expect(results[0]?.summary).toContain('compare attention')
  })
})

describe('Europe PMC connector', () => {
  it('turns medical search results into research candidates', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({
        resultList: {
          result: [
            {
              id: '123',
              title: 'Sleep and cognitive performance: a systematic review',
              abstractText: '<h4>Background</h4>Sleep quality is associated with cognition.',
              journalTitle: 'Sleep Medicine',
              pubYear: '2025',
              pmcid: 'PMC123',
            },
          ],
        },
      }),
    })) as unknown as typeof fetch
    const results = await searchEuropePmc('sleep cognition', 3, fetchImpl)
    expect(results[0]?.source).toBe('Europe PMC')
    expect(results[0]?.url).toContain('PMC123')
    expect(results[0]?.summary).toContain('Sleep quality')
    expect(results[0]?.quality).toBeGreaterThan(0.9)
  })
})

describe('web search connectors', () => {
  it('parses Brave web results', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({
        web: {
          results: [
            {
              title: 'Brave result',
              url: 'https://brave.example/post?utm_source=api',
              description: 'Brave summary',
            },
          ],
        },
      }),
    })) as unknown as typeof fetch
    const results = await searchWeb('attention', 5, 'brave', 'key', fetchImpl)
    expect(results).toHaveLength(1)
    expect(results[0]?.url).toBe('https://brave.example/post')
    expect(results[0]?.source).toBe('Brave')
  })

  it('parses Bing web results', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({
        webPages: {
          value: [{ name: 'Bing result', url: 'https://bing.example/a', snippet: 'Bing summary' }],
        },
      }),
    })) as unknown as typeof fetch
    const results = await searchWeb('attention', 5, 'bing', 'key', fetchImpl)
    expect(results[0]?.title).toBe('Bing result')
    expect(results[0]?.source).toBe('Bing')
  })
})

describe('feed and lobsters connectors', () => {
  it('applies domain trust and skips obvious low-quality feed entries', () => {
    expect(domainTrust('https://www.infoq.cn/article/1')).toBeGreaterThan(0.8)
    expect(domainTrust('https://unknown.example/post')).toBeLessThan(0.6)
    const parsed = parseFeed(
      `<rss><channel><title>Feed</title>
        <item><title>活动报名：免费送书</title><link>https://infoq.cn/ad</link><description>ad</description></item>
        <item><title>一篇正常的工程文章</title><link>https://infoq.cn/post</link><description>这是一段足够长的摘要，说明文章有实际内容。</description></item>
      </channel></rss>`,
      'https://www.infoq.cn/feed',
    )
    expect(parsed.candidates).toHaveLength(1)
    expect(parsed.candidates[0]?.quality).toBeGreaterThanOrEqual(0.75)
  })

  it('parses RSS and Atom feeds', () => {
    const rss = parseFeed(
      `<rss><channel><title>Example Blog</title><item>
        <title>RSS post</title>
        <link>https://blog.example/post?utm_source=rss</link>
        <description>RSS summary</description>
        <pubDate>Wed, 01 Oct 2025 10:00:00 GMT</pubDate>
      </item></channel></rss>`,
      'https://blog.example/feed.xml',
    )
    expect(rss.title).toBe('Example Blog')
    expect(rss.candidates[0]?.url).toBe('https://blog.example/post')
    expect(rss.candidates[0]?.source).toBe('Example Blog')
    expect(rss.candidates[0]?.summary).toBe('RSS summary')

    const atom = parseFeed(
      `<feed><title>Atom Blog</title><entry>
        <title>Atom post</title>
        <link rel="alternate" href="/atom-post" />
        <summary>Atom summary</summary>
        <updated>2025-10-01T10:00:00Z</updated>
      </entry></feed>`,
      'https://atom.example/feed.xml',
    )
    expect(atom.candidates[0]?.url).toBe('https://atom.example/atom-post')
    expect(atom.candidates[0]?.source).toBe('Atom Blog')
  })

  it('fetches feeds with caching and parses Lobsters stories', async () => {
    clearConnectorCache()
    let feedCalls = 0
    const feedFetch = (async () => {
      feedCalls++
      return {
        ok: true,
        text: async () =>
          `<rss><channel><title>Feed</title><item><title>Post</title><link>https://example.com/post</link><description>D</description></item></channel></rss>`,
      }
    }) as unknown as typeof fetch
    const first = await fetchFeedCandidates(['https://example.com/feed'], 3, feedFetch)
    const second = await fetchFeedCandidates(['https://example.com/feed'], 3, feedFetch)
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
    expect(feedCalls).toBe(1)

    const lobsterFetch = (async () => ({
      ok: true,
      json: async () => [
        {
          short_id: 'abc',
          title: 'Lobsters story',
          url: 'https://lobste.rs/story',
          description_plain: 'story summary',
          score: 42,
          comment_count: 8,
          created_at: '2025-10-01T10:00:00Z',
        },
      ],
    })) as unknown as typeof fetch
    const stories = await searchLobsters(5, lobsterFetch)
    expect(stories[0]?.source).toBe('Lobsters')
    clearConnectorCache()
    const filtered = await searchLobstersForQuery('codex agent', 5, (async () => ({
      ok: true,
      json: async () => [
        {
          short_id: 'a',
          title: 'Inside Codex agents',
          url: 'https://lobste.rs/a',
          description_plain: 'agent architecture',
          score: 20,
          comment_count: 2,
        },
        {
          short_id: 'b',
          title: 'Gardening tips',
          url: 'https://lobste.rs/b',
          description_plain: 'tomatoes',
          score: 10,
          comment_count: 1,
        },
      ],
    })) as unknown as typeof fetch)
    expect(filtered.map((item) => item.title)).toEqual(['Inside Codex agents'])
    expect(stories[0]?.title).toBe('Lobsters story')
    expect(stories[0]?.quality).toBeGreaterThan(0.4)
    clearConnectorCache()
  })
})

describe('mergeCandidates / scoreCandidates', () => {
  it('dedupes URLs and known sources, keeping the higher quality copy', () => {
    const merged = mergeCandidates(
      [
        [candidate({ id: 'a', quality: 0.4 })],
        [
          candidate({
            id: 'b',
            url: 'https://example.com/attention?utm_source=hn',
            quality: 0.9,
          }),
          candidate({ id: 'known', url: 'https://known.com/a' }),
          candidate({ id: 'other', title: 'A different paper', url: 'https://other.com' }),
        ],
      ],
      { knownUrls: new Set(['https://known.com/a']) },
    )
    expect(merged.map((item) => item.id)).toEqual(['b', 'other'])
    expect(merged[0]?.quality).toBe(0.9)
  })

  it('boosts Chinese candidates when Chinese is preferred', () => {
    const english = candidate({
      id: 'en',
      title: 'attention mechanism',
      url: 'https://en.example',
      summary: 'attention mechanism',
    })
    const chinese = candidate({
      id: 'zh',
      title: '注意力机制详解',
      url: 'https://zh.example',
      summary: '注意力机制详解',
    })
    const without = scoreCandidates([english, chinese], 'attention mechanism')
    const withChinese = scoreCandidates(
      [english, chinese],
      'attention mechanism',
      null,
      null,
      undefined,
      true,
    )
    expect(withChinese.find((item) => item.id === 'zh')?.score).toBeGreaterThan(
      without.find((item) => item.id === 'zh')?.score ?? 0,
    )
  })

  it('downranks candidates similar to ignored ones', () => {
    const normal = candidate({
      id: 'normal',
      title: 'Attention mechanism overview',
      url: 'https://good.example/post',
      summary: 'Attention mechanism overview.',
    })
    const ignoredLike = candidate({
      id: 'ignored-like',
      title: 'Attention mechanism overview',
      url: 'https://ignored.example/post',
      summary: 'Attention mechanism overview.',
    })
    const ranked = scoreCandidates(
      [ignoredLike, normal],
      'attention mechanism',
      null,
      null,
      {
        domains: new Map([['ignored.example', 3]]),
        terms: new Set(['attention', 'mechanism']),
      },
    )
    expect(ranked[0]?.id).toBe('normal')
    expect(ranked[1]?.score).toBeLessThan(ranked[0]?.score ?? 0)
  })

  it('ranks lexical overlap above unrelated candidates without vectors', () => {
    const ranked = scoreCandidates(
      [
        candidate({
          id: 'unrelated',
          title: 'Gardening for beginners',
          url: 'https://example.com/garden',
          summary: 'How to grow tomatoes.',
        }),
        candidate({
          id: 'related',
          title: 'Parallel training with self-attention',
          url: 'https://example.com/attention-2',
          summary: 'Why attention removes recurrence and enables parallel training.',
        }),
      ],
      '为什么自注意力可以并行训练 attention',
    )
    expect(ranked[0]?.id).toBe('related')
    expect(ranked[1]?.relevance).toBeLessThan(ranked[0]?.relevance ?? 0)
  })
})

describe('planResearchQueries / selectResearchCandidates', () => {
  it('falls back to deterministic queries and top-ranked selection without a model', async () => {
    const db = openDb(':memory:')
    const queries = await planResearchQueries({
      db,
      runtime: { connections: [] },
      modelRef: 'mock:model',
      question: '自注意力为什么可以并行训练？',
      missing: '缺少机制解释',
      useModel: false,
    })
    expect(queries[0]).toContain('自注意力为什么可以并行训练')
    expect(queries.length).toBeGreaterThan(1)

    const selected = await selectResearchCandidates({
      db,
      runtime: { connections: [] },
      modelRef: 'mock:model',
      question: 'q',
      candidates: [
        candidate({ id: 'a' }),
        candidate({ id: 'b' }),
        candidate({ id: 'c' }),
        candidate({ id: 'd' }),
        candidate({ id: 'e' }),
      ],
      useModel: false,
    })
    expect(selected.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(selected[0]?.reason).toBe('相关性最高')
    db.close()
  })

  it('drops news and shallow candidates when quality signals exist', async () => {
    const db = openDb(':memory:')
    const selected = await selectResearchCandidates({
      db,
      runtime: { connections: [] },
      modelRef: 'mock:model',
      question: 'q',
      useModel: false,
      candidates: [
        candidate({
          id: 'deep',
          title: '分布式系统架构与故障复盘',
          contentScore: 0.8,
          contentLabels: ['depth'],
          lowQuality: false,
        }),
        candidate({
          id: 'news',
          title: '某公司发布新品',
          contentScore: 0.2,
          contentLabels: ['news'],
          lowQuality: true,
        }),
        candidate({
          id: 'shallow',
          title: '随便看看',
          contentScore: 0.3,
          contentLabels: [],
          lowQuality: false,
        }),
      ],
    })
    expect(selected.map((item) => item.id)).toEqual(['deep'])
    db.close()
  })
})

describe('translation helpers', () => {
  it('detects foreign text and keeps Chinese content untouched', async () => {
    expect(needsChinese('Attention Is All You Need')).toBe(true)
    expect(needsChinese('自注意力机制入门')).toBe(false)
    const original = [candidate({ title: 'Attention Is All You Need' })]
    const same = await translateResearchCandidates({
      db: openDb(':memory:'),
      runtime: { connections: [] },
      modelRef: 'mock:model',
      candidates: original,
      useModel: false,
    })
    expect(same).toEqual(original)
  })
})

describe('runResearch', () => {
  it('merges prefetched feeds into the candidate pool', async () => {
    const prefetched = candidate({
      id: 'feed',
      title: 'one Feed post',
      url: 'https://feed.example/post',
    })
    const result = await runResearch({
      question: 'q',
      knownUrls: new Set(),
      plan: async () => ['one'],
      search: async () => [],
      prefetch: async () => [prefetched],
      rank: async (items) => items,
      select: async (items) => [items[0]!],
      ingest: async (item) => ({ sourceId: 's-feed', title: item.title, url: item.url }),
      onEvent: () => {},
    })
    expect(result.added).toEqual([
      { sourceId: 's-feed', title: 'one Feed post', url: 'https://feed.example/post' },
    ])
  })

  it('plans, searches, ranks, selects and ingests candidates in order', async () => {
    const events: ResearchEventPayload[] = []
    const first = candidate({ id: 'a', title: 'First', url: 'https://a.example' })
    const second = candidate({
      id: 'b',
      title: 'Second',
      url: 'https://b.example',
      summary: 'Second summary',
    })

    const result = await runResearch({
      question: 'q',
      knownUrls: new Set(['https://known.example']),
      plan: async () => ['one', 'two'],
      search: async (query) => (query === 'one' ? [first, second] : [second]),
      rank: async (items) => items,
      select: async (items) => [items[0]!],
      ingest: async (item) => ({ sourceId: 's1', title: item.title, url: item.url }),
      onEvent: (event) => events.push(event),
    })

    expect(result.added).toEqual([
      { sourceId: 's1', title: 'First', url: 'https://a.example/' },
    ])
    expect(events.map((event) => event.type)).toEqual([
      'status',
      'queries',
      'status',
      'status',
      'candidates',
      'selected',
      'status',
      'ingest',
      'done',
    ])
    expect(events.find((event) => event.type === 'queries')?.queries).toEqual([
      'one',
      'two',
    ])
  })
})

describe('searchWeb (Serper)', () => {
  it('parses Google organic results without a proxy', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({
        organic: [
          {
            title: 'A deep dive',
            link: 'https://example.com/post?utm_source=x',
            snippet: 'A long form article.',
            date: '2026-11-01',
          },
        ],
      }),
    })) as unknown as typeof fetch

    const results = await searchWeb('deep dive', 3, 'serper', 'key', fetchImpl)
    expect(results).toHaveLength(1)
    expect(results[0]?.title).toBe('A deep dive')
    expect(results[0]?.url).toBe('https://example.com/post')
    expect(results[0]?.source).toBe('Serper')
    expect(results[0]?.summary).toContain('long form')
  })
})

describe('searchWeb (Tavily)', () => {
  it('parses results and turns site: into include_domains', async () => {
    let requestBody: Record<string, unknown> = {}
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      requestBody = JSON.parse(String(init.body)) as Record<string, unknown>
      return {
        ok: true,
        json: async () => ({
          results: [
            {
              title: 'Agent engineering',
              url: 'https://infoq.cn/article/agent-engineering',
              content: 'A long-form engineering retrospective.',
              published_date: '2026-11-01',
              score: 0.9,
            },
          ],
        }),
      }
    }) as unknown as typeof fetch

    const results = await searchWeb(
      'site:infoq.cn agent engineering',
      5,
      'tavily',
      'tvly-test',
      fetchImpl,
    )
    expect(requestBody.query).toBe('agent engineering')
    expect(requestBody.include_domains).toEqual(['infoq.cn'])
    expect(requestBody.search_depth).toBe('basic')
    expect(results).toHaveLength(1)
    expect(results[0]?.source).toBe('Tavily')
    expect(results[0]?.url).toBe('https://infoq.cn/article/agent-engineering')
  })

  it('can request raw content and a domain allowlist for zhihu', async () => {
    let requestBody: Record<string, unknown> = {}
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      requestBody = JSON.parse(String(init.body)) as Record<string, unknown>
      return {
        ok: true,
        json: async () => ({
          results: [
            {
              title: 'Zhihu long article',
              url: 'https://zhuanlan.zhihu.com/p/123',
              content: 'summary',
              raw_content: 'x'.repeat(1200),
            },
          ],
        }),
      }
    }) as unknown as typeof fetch

    const results = await searchWeb(
      'focus habits',
      3,
      'tavily',
      'tvly-test',
      fetchImpl,
      { includeRawContent: true, includeDomains: ['zhihu.com'] },
    )
    expect(requestBody.include_raw_content).toBe(true)
    expect(requestBody.include_domains).toEqual(['zhihu.com'])
    expect(results[0]?.rawContent?.length).toBe(1200)
  })
})


describe('searchJuejin', () => {
  it('parses article results and builds post URLs', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({
        data: [
          {
            result_type: 2,
            result_model: {
              article_info: {
                article_id: '123456',
                title: 'Deep <b>article</b>',
                brief_content: 'A long form summary.',
                ctime: '1700000000',
                view_count: 1000,
                digg_count: 30,
                collect_count: 60,
              },
            },
          },
          { result_type: 1, result_model: {} },
        ],
      }),
    })) as unknown as typeof fetch

    const results = await searchJuejin('agent', 5, fetchImpl)
    expect(results).toHaveLength(1)
    expect(results[0]?.title).toBe('Deep article')
    expect(results[0]?.url).toBe('https://juejin.cn/post/123456')
    expect(results[0]?.source).toBe('掘金')
    expect(results[0]?.summary).toContain('long form')
  })
})

it('stops research between planning and search on cancellation', async () => {
  const c = new AbortController()
  let searched = false
  await expect(runResearch({
    question: 'test', knownUrls: new Set(), signal: c.signal,
    plan: async () => { c.abort(); return ['test'] },
    search: async () => { searched = true; return [] },
    rank: async rows => rows, select: async rows => rows,
    ingest: async () => { throw new Error('unexpected import') },
    onEvent: () => {},
  })).rejects.toMatchObject({ name: 'AbortError' })
  expect(searched).toBe(false)
})
