import { describe, expect, it } from 'vitest'

import {
  discoverFeedsForSites,
  parseFeedLinks,
  siteOrigin,
} from '../src/core/discovery/feeds.js'

function response(body: string, contentType = 'text/html') {
  return {
    ok: true,
    text: async () => body,
    headers: { get: () => contentType },
  }
}

describe('parseFeedLinks', () => {
  it('finds RSS/Atom alternate links and resolves relative URLs', () => {
    const html = `
      <html><head>
        <link rel="stylesheet" href="/style.css">
        <link rel="alternate" type="application/rss+xml" title="Blog Feed" href="/rss.xml">
        <link type="application/atom+xml" href="https://other.example/atom.xml">
        <link type="application/opensearchdescription+xml" href="/search.xml">
      </head></html>`
    const links = parseFeedLinks(html, 'https://blog.example/posts/1')
    expect(links).toEqual([
      {
        url: 'https://blog.example/rss.xml',
        title: 'Blog Feed',
        siteUrl: 'https://blog.example',
      },
      {
        url: 'https://other.example/atom.xml',
        title: 'https://other.example',
        siteUrl: 'https://blog.example',
      },
    ])
  })
})

describe('discoverFeedsForSites', () => {
  it('uses the homepage alternate link first', async () => {
    const fetchImpl = (async (url: string) => {
      if (url === 'https://blog.example/') {
        return response(
          '<link rel="alternate" type="application/rss+xml" title="Blog" href="/feed.xml">',
        )
      }
      return { ok: false, text: async () => '', headers: { get: () => null } }
    }) as unknown as typeof fetch

    const suggestions = await discoverFeedsForSites(
      ['https://blog.example/some/post'],
      { fetchImpl },
    )
    expect(suggestions).toEqual([
      {
        url: 'https://blog.example/feed.xml',
        title: 'Blog',
        siteUrl: 'https://blog.example',
      },
    ])
  })

  it('falls back to common feed paths and validates the response', async () => {
    const fetchImpl = (async (url: string) => {
      if (url === 'https://plain.example/') return response('<html>no feed</html>')
      if (url === 'https://plain.example/feed') {
        return response('<rss><channel><title>Plain Feed</title></channel></rss>', 'application/rss+xml')
      }
      return { ok: false, text: async () => '', headers: { get: () => null } }
    }) as unknown as typeof fetch

    const suggestions = await discoverFeedsForSites(['https://plain.example/post'], {
      fetchImpl,
    })
    expect(suggestions[0]).toMatchObject({
      url: 'https://plain.example/feed',
      title: 'Plain Feed',
    })
  })

  it('skips sites whose origin already has a feed', async () => {
    let called = 0
    const fetchImpl = (async () => {
      called++
      return response('<html></html>')
    }) as unknown as typeof fetch
    const suggestions = await discoverFeedsForSites(['https://blog.example/post'], {
      fetchImpl,
      existingFeeds: ['https://blog.example/feed.xml'],
    })
    expect(suggestions).toEqual([])
    expect(called).toBe(0)
  })
})

describe('siteOrigin', () => {
  it('normalizes http(s) origins and ignores local inputs', () => {
    expect(siteOrigin('https://www.example.com/a/b?x=1')).toBe('https://example.com')
    expect(siteOrigin('paste://abc')).toBeNull()
    expect(siteOrigin('not a url')).toBeNull()
  })
})
