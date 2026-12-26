import fs from 'node:fs/promises'
import path from 'node:path'

import { htmlToMarkdown } from './markdown.js'
import { parsePdf } from './pdf.js'
import { decodeSmart } from '../util/encoding.js'
import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36'

/** 直接解析已渲染好的 HTML（供小红书等已拿到渲染源码的场景复用，不再重复抓取）。 */
export async function parseRenderedHtml(html: string, url: string): Promise<ParsedDoc> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new UnsupportedInputError('URL 格式不正确')
  }
  const extracted = await extract(html, parsed.toString())
  if (extracted.text.length < 120) {
    throw new UnsupportedInputError(
      '正文太短，可能是需要登录或完全由脚本渲染的页面。可以把内容复制成文本再导入。',
    )
  }
  return {
    kind: 'web',
    title: extracted.title || parsed.hostname,
    author: extracted.byline,
    trust: 0.7,
    blocks: [{ text: extracted.text, modality: 'text' }],
    meta: { url: parsed.toString(), site: parsed.hostname },
    quality: 1,
  }
}

export async function parseWeb(
  url: string,
  options: { fetchHtml?: (url: string) => Promise<string> } = {},
): Promise<ParsedDoc> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new UnsupportedInputError('URL 格式不正确')
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new UnsupportedInputError('只支持 http / https 链接')
  }

  let fetchError: unknown = null
  const response = await fetch(parsed.toString(), {
    redirect: 'follow',
    signal: AbortSignal.timeout(25_000),
    headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/pdf', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' },
  }).catch((error) => {
    fetchError = error
    return null
  })

  if (response && !response.ok) {
    const status = response.status
    // 403/418/429/451/5xx 常是反爬或临时故障——带登录态的渲染还有一救
    const retryable = status === 403 || status === 418 || status === 429 || status === 451 || status >= 500
    if (!retryable || !options.fetchHtml) {
      throw new UnsupportedInputError(`抓取失败：HTTP ${status}，可改用浏览器扩展在已登录页面一键收录，或直接复制正文粘贴存入`)
    }
    let rendered = ''
    try {
      rendered = await options.fetchHtml(parsed.toString())
    } catch {
      /* 渲染也失败就报原始状态码 */
    }
    if (!rendered) throw new UnsupportedInputError(`抓取失败：HTTP ${status}，可改用浏览器扩展在已登录页面一键收录，或直接复制正文粘贴存入`)
    const renderedDoc = await extract(rendered, parsed.toString())
    if (renderedDoc.text.length < 120) {
      throw new UnsupportedInputError(`抓取被拒绝（HTTP ${status}），页面渲染也没拿到正文。可改用浏览器扩展在已登录页面一键收录，或直接复制正文粘贴存入`)
    }
    return {
      kind: 'web',
      title: renderedDoc.title || parsed.hostname,
      author: renderedDoc.byline,
      trust: 0.7,
      blocks: [{ text: renderedDoc.text, modality: 'text' }],
      meta: { url: parsed.toString(), site: parsed.hostname },
      quality: 1,
    }
  }

  // PDF 链接：下载后走 PDF 解析
  const contentType = response?.headers.get('content-type') ?? ''
  if (response && contentType.includes('application/pdf')) {
    const declaredSize = Number(response.headers.get('content-length') ?? '0')
    if (declaredSize > 50 * 1024 * 1024) {
      throw new UnsupportedInputError('PDF 文件太大（上限 50MB）')
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > 50 * 1024 * 1024) {
      throw new UnsupportedInputError('PDF 文件太大（上限 50MB）')
    }
    const temp = path.join(await fs.mkdtemp(path.join((await import('node:os')).tmpdir(), 'kg-pdf-')), 'download.pdf')
    await fs.writeFile(temp, buffer)
    const doc = await parsePdf(temp)
    return { ...doc, title: doc.title || parsed.hostname, meta: { ...doc.meta, url: parsed.toString() } }
  }

  let html = response ? decodeSmart(Buffer.from(await response.arrayBuffer())) : ''
  let extracted = await extract(html, parsed.toString())

  // 正文太短：可能是脚本渲染的页面，用隐藏窗口再试一次
  if (extracted.text.length < 200 && options.fetchHtml) {
    try {
      const rendered = await options.fetchHtml(parsed.toString())
      if (rendered) {
        const candidate = await extract(rendered, parsed.toString())
        if (candidate.text.length > extracted.text.length) {
          html = rendered
          extracted = candidate
        }
      }
    } catch {
      /* 渲染失败就用静态结果 */
    }
  }

  if (/(^|\.)mp\.weixin\.qq\.com$/.test(parsed.hostname) &&
      /<title[^>]*>[^<]*(环境异常|访问验证)|id=["']js_verify["']|当前环境异常，完成验证后即可继续访问/.test(html) &&
      !/id=["']js_content["']/.test(html)) {
    throw new UnsupportedInputError('微信要求完成访问验证，请在浏览器打开文章后用扩展收录')
  }
  if (extracted.text.length < 120) {
    if (fetchError) {
      throw new UnsupportedInputError('网络抓取失败：目标站点可能无法访问或超时。可稍后重试，或改用浏览器扩展收录 / 直接复制正文粘贴存入')
    }
    throw new UnsupportedInputError(
      '正文太短，可能是需要登录或完全由脚本渲染的页面。可以把内容复制成文本再导入。',
    )
  }

  return {
    kind: 'web',
    title: extracted.title || parsed.hostname,
    author: extracted.byline,
    trust: 0.7,
    blocks: [{ text: extracted.text, modality: 'text' }],
    meta: { url: parsed.toString(), site: parsed.hostname },
    quality: 1,
  }
}

/** 微信公众号正文结构比较固定，优先按 DOM 结构取，避免 Readability 把代码块/图片丢掉。 */
export async function extractWechat(
  html: string,
): Promise<{ title: string; byline?: string; text: string }> {
  try {
    const { JSDOM } = await import('jsdom')
    const dom = new JSDOM(html)
    const doc = dom.window.document
    const title =
      doc.querySelector('#activity-name')?.textContent?.trim() ||
      doc.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim() ||
      doc.title ||
      ''
    const content = doc.querySelector('#js_content')
    if (!content) return { title, text: '' }
    content
      .querySelectorAll('script, style, .js_ad_link, .rich_media_tool')
      .forEach((node) => node.remove())
    const text = htmlToMarkdown(content.innerHTML)
    const byline =
      doc.querySelector('#js_name')?.textContent?.trim() ||
      doc.querySelector('meta[name="author"]')?.getAttribute('content')?.trim() ||
      undefined
    return { title, byline, text }
  } catch {
    return { title: '', text: '' }
  }
}

async function extract(
  html: string,
  url: string,
): Promise<{ title: string; byline?: string; text: string }> {
  if (!html) return { title: '', text: '' }
  if (/mp\.weixin\.qq\.com/i.test(url)) {
    const wechat = await extractWechat(html)
    if (wechat.text.length >= 50) return wechat
  }
  try {
    const { JSDOM } = await import('jsdom')
    const { Readability } = await import('@mozilla/readability')
    const dom = new JSDOM(html, { url })
    const article = new Readability(dom.window.document).parse()
    const content = article?.content
    const text = content ? htmlToMarkdown(content) : htmlToMarkdown(html)
    return {
      title: article?.title?.trim() || extractTitleFromHtml(html),
      byline: article?.byline?.trim() || undefined,
      text,
    }
  } catch {
    return { title: extractTitleFromHtml(html), text: htmlToMarkdown(html) }
  }
}

function extractTitleFromHtml(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  return match ? match[1]!.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
}

export { htmlToMarkdown }
