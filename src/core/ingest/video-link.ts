import type { DownloadInfo } from './checkpoint.js'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'
import { parseMedia, type AsrConfig } from './media.js'
import { decodeEntities } from './markdown.js'

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36'

export interface VideoLinkOptions {
  demoMode?: boolean
  fetchHtml?: (url: string) => Promise<string>
  asr?: AsrConfig
  fetchVideo?: typeof fetch
  fetchMedia?: (url: string, referer?: string) => Promise<Buffer>
}

const VIDEO_HOSTS =
  /(^|\.)(bilibili\.com|b23\.tv|youtube\.com|youtu\.be|xiaohongshu\.com|xhslink\.com|douyin\.com|vimeo\.com|ixigua\.com)$/i

export function isVideoUrl(url: string): boolean {
  try {
    const { protocol, hostname, pathname } = new URL(url)
    return /^https?:$/.test(protocol) && (VIDEO_HOSTS.test(hostname) ||
      (/(^|\.)weibo\.com$/i.test(hostname) && pathname.startsWith('/tv')))
  } catch { return false }
}

export function youtubeVideoId(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (/(^|\.)youtu\.be$/i.test(parsed.hostname)) {
      return parsed.pathname.split('/').filter(Boolean)[0] ?? null
    }
    if (/(^|\.)youtube\.com$/i.test(parsed.hostname)) {
      if (parsed.searchParams.get('v')) return parsed.searchParams.get('v')
      const match = /\/(shorts|embed|live)\/([^/?#]+)/i.exec(parsed.pathname)
      return match?.[2] ?? null
    }
    return null
  } catch {
    return null
  }
}

export async function parseVideoUrl(url: string, options: VideoLinkOptions): Promise<ParsedDoc> {
  if (options.asr?.apiKey && options.asr.checkpoint) {
    const saved = await options.asr.checkpoint.savedMedia(url)
    if (saved) return decodeDownload(url, saved.data, saved.info, options.asr)
  }
  const host = new URL(url).hostname
  if (/bilibili\.com|b23\.tv/i.test(host)) return parseBilibili(url, options)
  if (/youtube\.com|youtu\.be/i.test(host)) return parseYouTube(url, options.fetchVideo)
  if (/xiaohongshu\.com|xhslink\.com/i.test(host)) return parseXiaohongshu(url, options)
  if (/douyin\.com/i.test(host)) {
    const html = await options.fetchHtml?.(url)
    const media = html && extractMediaUrl(html, url)
    if (media) return parseVideoStream(url, media, options)
    if (new URL(url).pathname.includes('/video/')) {
      throw new UnsupportedInputError('未找到抖音视频流，请检查登录状态或导入本地文件')
    }
    const { parseWeb, parseRenderedHtml } = await import('./web.js')
    return html ? parseRenderedHtml(html, url) : parseWeb(url)
  }
  return parseGenericVideo(url, options)
}

const XHS_PUNCT_TITLE = /\s*[-—|·]\s*小红书\s*$/

function metaContent(html: string, key: string): string | undefined {
  const patterns = [
    new RegExp(`<meta[^>]+property=["']${key}["'][^>]+content=["']([^"']+)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${key}["']`, 'i'),
    new RegExp(`<meta[^>]+name=["']${key}["'][^>]+content=["']([^"']+)["']`, 'i'),
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(html)
    if (match?.[1]) return decodeOne(match[1])
  }
  return undefined
}

function decodeOne(value: string): string {
  return decodeEntities(value)
}

/** 小红书图文笔记：正文在 __INITIAL_STATE__ 的 desc / meta description，图在 imageList。 */
async function parseXiaohongshu(url: string, options: VideoLinkOptions): Promise<ParsedDoc> {
  const finalUrl = /xhslink\.com/i.test(url) ? await followRedirect(url) : url
  const html = options.fetchHtml ? await options.fetchHtml(finalUrl) : ''

  // 视频笔记：页面里有可下载流就按视频处理
  if (/<title[^>]*>[^<]*(登录|安全验证|访问受限)/i.test(html)) {
    throw new UnsupportedInputError('小红书需要登录或验证，请在浏览器打开笔记，使用扩展收录正文')
  }
  const mediaUrl = html && extractMediaUrl(html, finalUrl)
  if (mediaUrl) {
    const title = metaContent(html, 'og:title')?.replace(XHS_PUNCT_TITLE, '').trim()
    return parseVideoStream(finalUrl, mediaUrl, options, title, url)
  }

  let desc: string | undefined
  const stateMatch = /"desc":"((?:[^"\\]|\\.)*)"/.exec(html || '')
  if (stateMatch?.[1]) {
    try {
      desc = JSON.parse(`"${stateMatch[1]}"`) as string
    } catch {
      desc = stateMatch[1]
    }
  }
  desc = (desc || metaContent(html, 'og:description') || metaContent(html, 'description') || '').trim()
  const images = Array.from(
    new Set((html || '').match(/https:\/\/[^"'\\]+(?:sns-webpic|sns-image|xhscdn)[^"'\\]*/g) ?? []),
  ).slice(0, 18)

  if (desc.length < 20) {
    // 拿不到笔记正文：有渲染源码就直接解析，否则回退网页抓取
    const { parseRenderedHtml, parseWeb } = await import('./web.js')
    if (html) {
      return parseRenderedHtml(html, finalUrl)
    }
    return parseWeb(finalUrl, { fetchHtml: options.fetchHtml })
  }

  const title = (metaContent(html, 'og:title') || metaContent(html, 'title') || '小红书笔记')
    .replace(XHS_PUNCT_TITLE, '')
    .trim()
  const blocks: ParsedDoc['blocks'] = [{ text: desc, modality: 'text' }]
  if (images.length > 0) {
    blocks.push({
      text: `（本笔记含 ${images.length} 张图片：${images.slice(0, 6).join('；')}${images.length > 6 ? '…' : ''}）`,
      modality: 'text',
    })
  }
  return {
    kind: 'web',
    title: title.slice(0, 120),
    trust: 0.55,
    blocks,
    meta: { platform: 'xiaohongshu', url: finalUrl, images, source: 'note-state' },
    quality: desc.length >= 100 ? 0.8 : 0.55,
  }
}

async function parseYouTube(url: string, request: typeof fetch = fetch): Promise<ParsedDoc> {
  const id = youtubeVideoId(url)
  if (!id) throw new UnsupportedInputError('没有从链接里识别出 YouTube 视频 ID')

  // Route subtitle requests through the desktop network stack (including system proxy).
  const timeout = AbortSignal.timeout(30_000)
  const fetchTrack: typeof fetch = (input, init) => request(input, { ...init, signal: timeout })
  const { fetchTranscript } = await import('youtube-transcript')
  let cues: Array<{ text: string; offset: number; duration: number }> = []
  let lastError: unknown
  for (const lang of [undefined, 'zh-Hans', 'zh', 'en']) {
    try {
      const result = await fetchTranscript(id, { lang, fetch: fetchTrack })
      if (result.length > 0) {
        cues = result
        break
      }
    } catch (error) {
      lastError = error
      if (timeout.aborted || (error instanceof Error && /fetch failed|net::ERR_/i.test(error.message))) break
    }
  }

  if (cues.length === 0) {
    throw new UnsupportedInputError(
      `YouTube 没有可用的公开字幕，或当前网络无法访问 YouTube。${lastError instanceof Error ? `（${lastError.message.slice(0, 80)}）` : ''}可以先把视频下载到本地再拖进来。`,
    )
  }

  let title = `YouTube ${id}`
  let author: string | undefined
  try {
    const response = await request(
      `https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}&format=json`,
      { signal: AbortSignal.timeout(10_000) },
    )
    if (response.ok) {
      const data = (await response.json()) as { title?: string; author_name?: string }
      if (data.title) title = data.title
      author = data.author_name
    }
  } catch {
    /* 标题拿不到就用 ID */
  }

  // youtube-transcript parses srv3 in milliseconds and classic XML in seconds.
  // Choose one scale for the whole track, including its first ten seconds.
  const durations = cues.map(c => c.duration).filter(n => n > 0).sort((a, b) => a - b)
  const scale = (durations[Math.floor(durations.length / 2)] ?? 0) >= 100 ? 1000 : 1
  const flat = cues
    .map((cue) => ({
      start: cue.offset / scale,
      end: (cue.offset + cue.duration) / scale,
      text: cue.text,
    }))
    .filter((cue) => cue.text.trim())

  return {
    kind: 'video',
    title,
    author,
    trust: 0.7,
    blocks: groupCues(flat),
    meta: { platform: 'youtube', videoId: id, url, source: 'subtitle' },
    quality: 0.95,
  }
}

// ---------------------------------------------------------------- Bilibili

class BiliRefusal extends UnsupportedInputError {
  constructor(stage: string, code = 'HTTP 412') {
    super(`B 站${stage}请求被拒绝（${code}）。请稍后再试，或导入本地视频、音频或字幕。`)
  }
}

function checkBiliCode(code: number | undefined, stage: string) {
  if (code === -412 || code === -352) throw new BiliRefusal(stage, `接口码 ${code}`)
}

interface BiliVideo {
  title?: string
  desc?: string
  pubdate?: number
  owner?: { name?: string }
  pages?: Array<{ cid?: number; part?: string }>
}

// 只解析公开页面的 JSON，不执行页面脚本，也不向页面转发分享跟踪参数。
async function readBiliPage(request: typeof fetch, bvid: string, part: number): Promise<BiliVideo | undefined> {
  const url = 'https://www.bilibili.com/video/' + bvid + '/' + (part === 1 ? '' : '?p=' + part)
  try {
    const response = await request(url, { signal: AbortSignal.timeout(12_000) })
    if (response.status === 412) throw new BiliRefusal('视频页面')
    if (!response.ok) return
    const html = await response.text()
    if (/<title[^>]*>\s*验证码/.test(html)) throw new BiliRefusal('视频页面', '验证码')
    const raw = /<script\b[^>]*>\s*window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\})\s*(?:;\s*\(function|;?\s*<\/script>)/i.exec(html)?.[1]
    if (!raw) return
    const video = JSON.parse(raw)?.videoData
    if (video?.bvid !== bvid || typeof video.title !== 'string' || !video.title.trim() ||
        !Array.isArray(video.pages) || !Number.isSafeInteger(video.pages[part - 1]?.cid) ||
        video.pages[part - 1].cid <= 0) return
    return video
  } catch (error) {
    if (error instanceof BiliRefusal) throw error
    // 页面结构变动或加载超时，交给原视频信息接口。
    return
  }
}

async function readBiliView(request: typeof fetch, bvid: string, headers: Record<string, string>): Promise<BiliVideo> {
  const viewResponse = await request(
    `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
    { headers, signal: AbortSignal.timeout(15_000) },
  )
  if (viewResponse.status === 412) throw new BiliRefusal('视频信息')
  if (!viewResponse.ok) throw new UnsupportedInputError(`B 站接口失败：HTTP ${viewResponse.status}`)
  const view = (await viewResponse.json()) as {
    code: number
    message?: string
    data?: BiliVideo
  }
  checkBiliCode(view.code, '视频信息')
  if (view.code !== 0 || !view.data) {
    throw new UnsupportedInputError(`B 站接口返回错误：${view.message ?? view.code}`)
  }

  return view.data
}

async function parseBilibili(url: string, options: VideoLinkOptions): Promise<ParsedDoc> {
  const request = options.fetchVideo ?? fetch
  const finalUrl = /(^|\.)b23\.tv$/i.test(new URL(url).hostname) ? await followRedirect(url, request) : url
  const bvid = /BV[0-9A-Za-z]{10}/.exec(finalUrl)?.[0]
  if (!bvid) throw new UnsupportedInputError('没有从链接里识别出 B 站视频 ID（BV 号）')

  const headers = { 'user-agent': UA, referer: 'https://www.bilibili.com' }
  const part = Number(new URL(finalUrl).searchParams.get('p') || '1')
  if (!Number.isSafeInteger(part) || part < 1) throw new UnsupportedInputError('未找到所选 B 站分 P，请核对链接')
  const page = options.fetchVideo && await readBiliPage(request, bvid, part)
  const data = page ?? await readBiliView(request, bvid, headers)
  const cid = data.pages?.[part - 1]?.cid
  if (part !== 1 && !cid) throw new UnsupportedInputError('未找到所选 B 站分 P，请核对链接')
  const meta = {
    bvid,
    cid,
    platform: 'bilibili',
    url: finalUrl,
  }

  // 先试公开字幕（有的话最划算：准、免费、带时间戳）
  if (cid) {
    const subtitles = await fetchBilibiliSubtitles(bvid, cid, headers, request).catch(error => {
      if (error instanceof BiliRefusal) throw error
      return null
    })
    if (subtitles && subtitles.length > 0) {
      return {
        kind: 'video',
        title: data.title ?? bvid,
        author: data.owner?.name,
        publishedAt: data.pubdate ? data.pubdate * 1000 : undefined,
        trust: 0.75,
        blocks: groupCues(subtitles),
        meta: { ...meta, source: 'subtitle' },
        quality: 0.95,
      }
    }
  }

  // 没有字幕：下载音轨转写
  if (options.demoMode) throw new UnsupportedInputError('演示模式不调用语音转写。请关闭演示模式后重试，或直接导入字幕文件。')
  if (!options.asr?.apiKey) {
    throw new UnsupportedInputError(
      `这个 B 站视频没有公开字幕。语音转写需要先在「设置 → 模型与服务」里添加阿里云百炼，然后重试。`,
    )
  }
  if (!cid) throw new UnsupportedInputError('B 站接口没有返回分 P 信息')

  const download = async () => {
    const urls = await fetchBilibiliAudio(bvid, cid, headers, request)
    for (const [index, audioUrl] of urls.entries()) {
      try {
        return await (options.fetchMedia ?? plainDownload)(audioUrl, 'https://www.bilibili.com/')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/HTTP\s*412\b/i.test(message)) throw new BiliRefusal('音轨下载')
        // 只对传输中断使用同一音轨的官方备用地址，平台拒绝、授权错误不换线重试。
        if (index + 1 >= urls.length || !/ERR_(CONTENT_LENGTH_MISMATCH|CONNECTION_RESET|TIMED_OUT|CONNECTION_CLOSED|INCOMPLETE_CHUNKED_ENCODING)|ECONNRESET|fetch failed|timed? ?out|超时|HTTP 50[234]/i.test(message)) throw error
        options.asr?.checkpoint?.progress?.('音轨下载中断，正在尝试备用地址…')
      }
    }
    throw new UnsupportedInputError('没有拿到可下载的音轨（可能需要登录或该视频受限）')
  }
  const info = {
    audioOnly: true, bvid, cid, title: data.title ?? bvid, author: data.owner?.name,
    publishedAt: data.pubdate ? data.pubdate * 1000 : undefined,
  }
  const buffer = options.asr.checkpoint
    ? await options.asr.checkpoint.download(url, download, info)
    : await download()
  return decodeDownload(url, buffer, info, options.asr)
}

interface Cue {
  start: number
  end: number
  text: string
}

async function fetchBilibiliSubtitles(
  bvid: string,
  cid: number,
  headers: Record<string, string>,
  request: typeof fetch,
): Promise<Cue[] | null> {
  const response = await request(
    `https://api.bilibili.com/x/player/v2?bvid=${bvid}&cid=${cid}`,
    { headers, signal: AbortSignal.timeout(12_000) },
  )
  if (response.status === 412) throw new BiliRefusal('字幕列表')
  if (!response.ok) return null
  const json = (await response.json()) as {
    code?: number
    data?: { subtitle?: { subtitles?: Array<{ subtitle_url?: string }> } }
  }
  checkBiliCode(json.code, '字幕列表')
  const list = json.data?.subtitle?.subtitles ?? []
  for (const item of list) {
    let subtitleUrl = item.subtitle_url
    if (!subtitleUrl) continue
    if (subtitleUrl.startsWith('//')) subtitleUrl = `https:${subtitleUrl}`
    const body = await request(subtitleUrl, { headers, signal: AbortSignal.timeout(12_000) }).catch(
      () => null,
    )
    if (body?.status === 412) throw new BiliRefusal('字幕文件')
    if (!body?.ok) continue
    const jsonBody = (await body.json()) as { body?: Array<{ from?: number; to?: number; content?: string }> }
    const cues = (jsonBody.body ?? [])
      .map((cue) => ({ start: cue.from ?? 0, end: cue.to ?? 0, text: (cue.content ?? '').trim() }))
      .filter((cue) => cue.text)
    if (cues.length > 0) return cues
  }
  return null
}

async function fetchBilibiliAudio(
  bvid: string,
  cid: number,
  headers: Record<string, string>,
  request: typeof fetch,
): Promise<string[]> {
  const url = `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=16&fnval=16&fourk=0`
  const response = await request(url, { headers, signal: AbortSignal.timeout(15_000) })
  if (response.status === 412) throw new BiliRefusal('音轨信息')
  if (!response.ok) throw new UnsupportedInputError(`B 站音轨请求失败 HTTP ${response.status}`)
  const json = (await response.json()) as {
    code?: number
    data?: { dash?: { audio?: Array<{ baseUrl?: string; base_url?: string; backupUrl?: string[]; backup_url?: string[]; bandwidth?: number }> } }
  }
  checkBiliCode(json.code, '音轨信息')
  const audio = (json.data?.dash?.audio ?? []).slice().sort(
    (a, b) => (a.bandwidth ?? 0) - (b.bandwidth ?? 0),
  )
  const first = audio[0]
  const backups = first?.backupUrl ?? first?.backup_url
  const urls = [first?.baseUrl ?? first?.base_url, ...(Array.isArray(backups) ? backups : [])]
  return [...new Set(urls.filter((url): url is string => typeof url === 'string' && /^https?:\/\//i.test(url)))].slice(0, 3)
}

async function followRedirect(url: string, request: typeof fetch = fetch): Promise<string> {
  const response = await request(url, {
    redirect: 'follow',
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 412 && /(^|\.)b23\.tv$/i.test(new URL(url).hostname)) throw new BiliRefusal('短链接')
  if (!response.ok) throw new UnsupportedInputError(`短链接访问失败 HTTP ${response.status}`)
  const target = new URL(response.url || url)
  const expected = new URL(url).hostname.endsWith('b23.tv') ? 'bilibili.com' : 'xiaohongshu.com'
  if (target.hostname !== expected && !target.hostname.endsWith('.' + expected)) {
    throw new UnsupportedInputError('短链接没有跳转到原平台，请复制完整分享链接')
  }
  return target.href
}

// ---------------------------------------------------------------- generic

async function parseGenericVideo(url: string, options: VideoLinkOptions): Promise<ParsedDoc> {
  if (!options.fetchHtml) {
    throw new UnsupportedInputError('这个平台需要渲染页面才能拿到视频地址')
  }
  const html = await options.fetchHtml(url)
  const mediaUrl = extractMediaUrl(html, url)
  if (!mediaUrl) {
    throw new UnsupportedInputError(
      '没有在页面里找到可下载的视频流。可能需要登录、或平台对下载做了限制。可以先把视频下载到本地再拖进来。',
    )
  }
  return parseVideoStream(url, mediaUrl, options)
}

async function parseVideoStream(
  url: string, mediaUrl: string, options: VideoLinkOptions, title?: string, original = url,
): Promise<ParsedDoc> {
  if (/\.m3u8(\?|$)/i.test(mediaUrl)) {
    throw new UnsupportedInputError('这个平台给的是 HLS 切片流，暂不支持直接拉取。请先下载成 mp4 再拖进来。')
  }
  if (options.demoMode) throw new UnsupportedInputError('演示模式不调用语音转写。请关闭演示模式后重试，或直接导入字幕文件。')
  if (!options.asr?.apiKey) {
    throw new UnsupportedInputError(
      '找到视频流了，但语音转写需要先在「设置 → 模型与服务」里添加阿里云百炼。',
    )
  }

  // Chromium 会拒绝跨站携带完整分享链接的请求，尤其不能把分享令牌传给 CDN。
  const page = new URL(url)
  const target = new URL(mediaUrl)
  const referer = page.protocol === 'https:' && target.protocol === 'http:'
    ? undefined
    : page.origin === target.origin ? url : page.origin + '/'
  if (!/^https?:$/.test(target.protocol)) throw new UnsupportedInputError('无法下载此视频流，请导入本地文件')
  const download = () => (options.fetchMedia ?? plainDownload)(mediaUrl, referer)
  const info = { audioOnly: false, title }
  const buffer = options.asr.checkpoint
    ? await options.asr.checkpoint.download(original, download, info)
    : await download()
  return decodeDownload(original, buffer, info, options.asr)
}

async function decodeDownload(url: string, buffer: Buffer, info: DownloadInfo, asr: AsrConfig): Promise<ParsedDoc> {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-video-'))
  const temp = path.join(folder, info.audioOnly ? 'audio.m4a' : 'media.mp4')
  const cleanup = () => fs.rm(folder, { recursive: true, force: true }).catch(() => {})
  try {
    await fs.writeFile(temp, buffer)
    const doc = await parseMedia(temp, asr)
    // Bilibili keeps the transcript as the original. Other platforms archive the MP4 in saveRaw.
    if (info.audioOnly) await cleanup()
    return {
      ...doc, kind: 'video', title: info.title || doc.title, author: info.author, publishedAt: info.publishedAt,
      meta: {
        ...(info.audioOnly ? { platform: 'bilibili', bvid: info.bvid, cid: info.cid } : doc.meta),
        durationMs: doc.meta.durationMs, url, source: 'asr',
      },
      cleanup: info.audioOnly ? undefined : cleanup,
    }
  } catch (error) {
    await cleanup()
    if (error instanceof Error && error.message.startsWith('ffmpeg 处理失败')) {
      await asr.checkpoint?.discardDownload(url)
    }
    throw error
  }
}

function extractMediaUrl(html: string, pageUrl: string): string | null {
  const patterns = [
    /<meta[^>]+property=["']og:video(?::url)?["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video/i,
    /<video[^>]+src=["']([^"']+)["']/i,
    /"contentUrl"\s*:\s*"([^"]+)"/i,
    /"masterUrl"\s*:\s*"([^"]+)"/i,
    /"video_?url"\s*:\s*"([^"]+)"/i,
    /"url"\s*:\s*"(https?:[^"]+\.mp4[^"]*)"/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(html)
    if (match?.[1]) {
      try {
        // outerHTML 会把属性中的 & 编码为 &amp;，脚本里的 JSON 则保留原值。
        const raw = match[0].startsWith('<') ? decodeEntities(match[1]) : match[1]
        return new URL(raw.replace(/\\u002F/g, '/'), pageUrl).toString()
      } catch {
        /* ignore */
      }
    }
  }
  return null
}

// ---------------------------------------------------------------- helpers

function groupCues(cues: Cue[]): ParsedDoc['blocks'] {
  const blocks: ParsedDoc['blocks'] = []
  let buffer: Cue[] = []
  let size = 0
  const flush = () => {
    if (buffer.length === 0) return
    const text = buffer.map((cue) => cue.text).join('\n')
    if (text.trim()) {
      blocks.push({
        text,
        modality: 'subtitle',
        startMs: Math.round((buffer[0]?.start ?? 0) * 1000),
        endMs: Math.round((buffer[buffer.length - 1]?.end ?? 0) * 1000),
      })
    }
    buffer = []
    size = 0
  }
  for (const cue of cues) {
    buffer.push(cue)
    size += cue.text.length
    if (size >= 1200) flush()
  }
  flush()
  return blocks
}

async function plainDownload(url: string, referer?: string): Promise<Buffer> {
  const response = await fetch(url, {
    headers: { 'user-agent': UA, ...(referer ? { referer } : {}) },
    signal: AbortSignal.timeout(180_000),
  })
  if (!response.ok) throw new UnsupportedInputError(`视频下载失败：HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}
