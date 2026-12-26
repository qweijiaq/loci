import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { parseHtmlFile } from '../src/core/ingest/markup.js'
import { extractWechat } from '../src/core/ingest/web.js'
import { isVideoUrl, parseVideoUrl, youtubeVideoId } from '../src/core/ingest/video-link.js'

const dirs: string[] = []

async function tempFile(name: string, content: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-adapter-'))
  dirs.push(dir)
  const file = path.join(dir, name)
  await fs.writeFile(file, content, 'utf8')
  return file
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('platform adapters', () => {
  it('renders a shared Xiaohongshu video once and keeps its token out of the CDN referrer', async () => {
    let renders = 0
    const requests: unknown[] = []
    const media = 'https://sns-video.xhscdn.com/stream/test.mp4?b=1&sign=test'
    await expect(parseVideoUrl('https://www.xiaohongshu.com/discovery/item/test?xsec_token=private', {
      fetchHtml: async () => {
        renders++
        return `<meta property="og:video" content="${media.replace('&', '&amp;')}">`
      },
      asr: { apiKey: 'test' },
      fetchMedia: async (...args) => {
        requests.push(args)
        throw new Error('stop before transcription')
      },
    })).rejects.toThrow('stop before transcription')
    expect(requests).toEqual([[media, 'https://www.xiaohongshu.com/']])
    expect(renders).toBe(1)
  })

  it('extracts a WeChat-like article with Chinese text and code', async () => {
    const file = await tempFile(
      'wechat.html',
      `<!doctype html><html><head><title>2026 年的技术面试</title></head>
       <body><article>
         <h1>2026 年的技术面试已经变了</h1>
         <p>作者在技术社群调研后发现，今年面试中至少有三种相关问法。</p>
         <p>第一种问法是：给一个实习生加 Claude Code，能否替代候选人。</p>
         <pre><code>const answer = await model.generate(prompt)</code></pre>
       </article></body></html>`,
    )
    const doc = await parseHtmlFile(file)
    expect(doc.kind).toBe('web')
    expect(doc.title).toContain('2026')
    const text = doc.blocks.map((block) => block.text).join('\n')
    expect(text).toContain('三种相关问法')
    expect(text).toContain('const answer')
  })

  it('extracts a WeChat article from its DOM structure', async () => {
    const result = await extractWechat(`
      <html><head><title>页面标题</title></head><body>
        <h1 id="activity-name">公众号文章标题</h1>
        <a id="js_name">作者公众号</a>
        <div id="js_content">
          <p>第一段：这是公众号正文，应该被完整提取。</p>
          <pre><code>const tax = price * 0.13</code></pre>
          <script>window.bad = 1</script>
        </div>
      </body></html>`)
    expect(result.title).toBe('公众号文章标题')
    expect(result.byline).toBe('作者公众号')
    expect(result.text).toContain('公众号正文')
    expect(result.text).toContain('const tax')
    expect(result.text).not.toContain('window.bad')
  })

  it('recognizes the video platforms we support', () => {
    expect(isVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD')).toBe(true)
    expect(isVideoUrl('https://youtu.be/dQw4w9WgXcQ')).toBe(true)
    expect(isVideoUrl('https://example.com/article')).toBe(false)
    expect(youtubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(youtubeVideoId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(youtubeVideoId('https://www.youtube.com/shorts/abc123')).toBe('abc123')
  })
})
