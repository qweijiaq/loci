import { describe, expect, it, vi } from 'vitest'

import { parseVideoUrl } from '../src/core/ingest/video-link.js'
import { parseWeb } from '../src/core/ingest/web.js'

const XHS_HTML = `<!doctype html><html><head>
<meta property="og:title" content="三年后端面试的一些心得 - 小红书">
</head><body><script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"x":{"note":{"desc":"从秋招来看，八股文重要但不决定结果；项目经历要能讲出取舍。","imageList":[{"url":"https://sns-webpic-qc.xhscdn.com/a.jpg"},{"url":"https://sns-webpic-qc.xhscdn.com/b.jpg"}]}}}}}</script></body></html>`

describe('xiaohongshu / douyin capture', () => {
  it('parses a xiaohongshu image-text note via rendered page', async () => {
    const doc = await parseVideoUrl('https://www.xiaohongshu.com/explore/abc123', {
      fetchHtml: async () => XHS_HTML,
    })
    expect(doc.kind).toBe('web')
    expect(doc.title).toContain('三年后端面试')
    expect(doc.blocks.map((b) => b.text).join('')).toContain('八股文重要但不决定结果')
    expect(doc.meta.images).toEqual([
      'https://sns-webpic-qc.xhscdn.com/a.jpg',
      'https://sns-webpic-qc.xhscdn.com/b.jpg',
    ])
    expect(doc.meta.platform).toBe('xiaohongshu')
  })

  it('falls back to web parsing when a xiaohongshu page has no note state', async () => {
    const longText = '这是一段足够长的正文内容。'.repeat(20)
    const doc = await parseVideoUrl('https://www.xiaohongshu.com/explore/xyz', {
      fetchHtml: async () => `<html><head><title>页面</title></head><body><article><p>${longText}</p></article></body></html>`,
    })
    expect(doc.blocks.map((b) => b.text).join('')).toContain('足够长的正文')
  })

  it('gives an honest error when xiaohongshu content is unavailable', async () => {
    await expect(
      parseVideoUrl('https://www.xiaohongshu.com/explore/needlogin', {
        fetchHtml: async () => '<html><head><title>登录</title></head><body>请先登录</body></html>',
      }),
    ).rejects.toThrow(/登录|没读到/)
  })

  it('douyin image-text posts fall back to web parsing', async () => {
    const longText = '抖图文案内容，讲的是一个产品经理的日常思考。'.repeat(10)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(`<html><head><title>抖音</title></head><body><div>${longText}</div></body></html>`, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      ),
    )
    const doc = await parseVideoUrl('https://www.douyin.com/note/123', {})
    expect(doc.blocks.map((b) => b.text).join('')).toContain('产品经理的日常')
    vi.unstubAllGlobals()
  })
})

describe('web capture with blocked status', () => {
  it('403 falls through to rendered fetch before failing', async () => {
    const longText = '知乎正文内容，需要登录态渲染才能拿到的长文。'.repeat(15)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('blocked', { status: 403 })),
    )
    const doc = await parseWeb('https://zhuanlan.zhihu.com/p/123', {
      fetchHtml: async () => `<html><body><article><p>${longText}</p></article></body></html>`,
    })
    expect(doc.blocks.map((b) => b.text).join('')).toContain('需要登录态渲染')
    vi.unstubAllGlobals()
  })

  it('4xx without render capability still reports the status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })))
    await expect(parseWeb('https://example.com/gone', {})).rejects.toThrow(/HTTP 404/)
    vi.unstubAllGlobals()
  })
})
