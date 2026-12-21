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
  fetchHtml?: (url: string) => Promise<string>
  asr?: AsrConfig
  fetchMedia?: (url: string, referer?: string) => Promise<Buffer>
}

const VIDEO_HOSTS =
  /(bilibili\.com|b23\.tv|youtube\.com|youtu\.be|xiaohongshu\.com|xhslink\.com|douyin\.com|vimeo\.com|ixigua\.com|weibo\.com\/tv)/i

export function isVideoUrl(url: string): boolean {
  return VIDEO_HOSTS.test(url)
}

export function youtubeVideoId(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (/youtu\.be$/i.test(parsed.hostname)) {
      return parsed.pathname.split('/').filter(Boolean)[0] ?? null
    }
    if (/youtube\.com$/i.test(parsed.hostname.replace(/^www\./i, ''))) {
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
  if (/bilibili\.com|b23\.tv/i.test(url)) return parseBilibili(url, options)
  if (/youtube\.com|youtu\.be/i.test(url)) return parseYouTube(url)
  if (/xiaohongshu\.com|xhslink\.com/i.test(url)) return parseXiaohongshu(url, options)
  if (/douyin\.com/i.test(url)) {
    try {
      return await parseGenericVideo(url, options)
    } catch {
      // 抖音图文（无视频流）回退网页解析
      const { parseWeb } = await import('./web.js')
      return parseWeb(url, { fetchHtml: options.fetchHtml })
    }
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
  const html = options.fetchHtml ? await options.fetchHtml(finalUrl).catch(() => '') : ''

  // 视频笔记：页面里有可下载流就按视频处理
  if (html && extractMediaUrl(html, finalUrl)) return parseGenericVideo(finalUrl, options)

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

async function parseYouTube(url: string): Promise<ParsedDoc> {
  const id = youtubeVideoId(url)
  if (!id) throw new UnsupportedInputError('没有从链接里识别出 YouTube 视频 ID')

  const { fetchTranscript } = await import('youtube-transcript')
  let cues: Array<{ text: string; offset: number; duration: number }> = []
  let lastError: unknown
  for (const lang of [undefined, 'zh-Hans', 'zh', 'en']) {
    try {
      const result = await fetchTranscript(id, lang ? { lang } : undefined)
      if (result.length > 0) {
        cues = result
        break
      }
    } catch (error) {
      lastError = error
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
    const response = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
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

  const flat = cues
    .map((cue) => ({
      start: cue.offset > 10_000 ? cue.offset / 1000 : cue.offset,
      end:
        (cue.offset > 10_000 ? (cue.offset + cue.duration) / 1000 : cue.offset + cue.duration),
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

async function parseBilibili(url: string, options: VideoLinkOptions): Promise<ParsedDoc> {
  const finalUrl = /b23\.tv/i.test(url) ? await followRedirect(url) : url
  const bvid = /BV[0-9A-Za-z]{10}/.exec(finalUrl)?.[0]
  if (!bvid) throw new UnsupportedInputError('没有从链接里识别出 B 站视频 ID（BV 号）')

  const headers = { 'user-agent': UA, referer: 'https://www.bilibili.com' }
  const viewResponse = await fetch(
    `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
    { headers, signal: AbortSignal.timeout(15_000) },
  )
  if (!viewResponse.ok) throw new UnsupportedInputError(`B 站接口失败：HTTP ${viewResponse.status}`)
  const view = (await viewResponse.json()) as {
    code: number
    message?: string
    data?: {
      title?: string
      desc?: string
      pubdate?: number
      owner?: { name?: string }
      pages?: Array<{ cid?: number; part?: string }>
    }
  }
  if (view.code !== 0 || !view.data) {
    throw new UnsupportedInputError(`B 站接口返回错误：${view.message ?? view.code}`)
  }

  const data = view.data
  const cid = data.pages?.[0]?.cid
  const meta = {
    bvid,
    cid,
    platform: 'bilibili',
    url: finalUrl,
  }

  // 先试公开字幕（有的话最划算：准、免费、带时间戳）
  if (cid) {
    const subtitles = await fetchBilibiliSubtitles(bvid, cid, headers).catch(() => null)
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
  if (!options.asr?.apiKey) {
    throw new UnsupportedInputError(
      `这个 B 站视频没有公开字幕。语音转写需要先在「设置 → API 连接」里添加阿里云百炼，然后重试。`,
    )
  }
  if (!cid) throw new UnsupportedInputError('B 站接口没有返回分 P 信息')

  const audioUrl = await fetchBilibiliAudio(bvid, cid, headers)
  if (!audioUrl) throw new UnsupportedInputError('没有拿到可下载的音轨（可能需要登录或该视频受限）')

  const buffer = options.fetchMedia
    ? await options.fetchMedia(audioUrl, 'https://www.bilibili.com')
    : await plainDownload(audioUrl, 'https://www.bilibili.com')

  const temp = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'kg-bili-')), 'audio.m4a')
  let media: ParsedDoc
  try {
    await fs.writeFile(temp, buffer)
    media = await parseMedia(temp, options.asr)
  } finally {
    await fs.rm(path.dirname(temp), { recursive: true, force: true }).catch(() => {})
  }

  return {
    ...media,
    kind: 'video',
    title: data.title ?? bvid,
    author: data.owner?.name,
    publishedAt: data.pubdate ? data.pubdate * 1000 : undefined,
    meta: { ...meta, source: 'asr' },
  }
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
): Promise<Cue[] | null> {
  const response = await fetch(
    `https://api.bilibili.com/x/player/v2?bvid=${bvid}&cid=${cid}`,
    { headers, signal: AbortSignal.timeout(12_000) },
  )
  if (!response.ok) return null
  const json = (await response.json()) as {
    data?: { subtitle?: { subtitles?: Array<{ subtitle_url?: string }> } }
  }
  const list = json.data?.subtitle?.subtitles ?? []
  for (const item of list) {
    let subtitleUrl = item.subtitle_url
    if (!subtitleUrl) continue
    if (subtitleUrl.startsWith('//')) subtitleUrl = `https:${subtitleUrl}`
    const body = await fetch(subtitleUrl, { headers, signal: AbortSignal.timeout(12_000) }).catch(
      () => null,
    )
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
): Promise<string | null> {
  const url = `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=16&fnval=16&fourk=0`
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) }).catch(
    () => null,
  )
  if (!response?.ok) return null
  const json = (await response.json()) as {
    data?: { dash?: { audio?: Array<{ baseUrl?: string; base_url?: string; bandwidth?: number }> } }
  }
  const audio = (json.data?.dash?.audio ?? []).slice().sort(
    (a, b) => (a.bandwidth ?? 0) - (b.bandwidth ?? 0),
  )
  const first = audio[0]
  return first?.baseUrl ?? first?.base_url ?? null
}

async function followRedirect(url: string): Promise<string> {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(15_000),
  })
  return response.url || url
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
  if (/\.m3u8(\?|$)/i.test(mediaUrl)) {
    throw new UnsupportedInputError('这个平台给的是 HLS 切片流，暂不支持直接拉取。请先下载成 mp4 再拖进来。')
  }
  if (!options.asr?.apiKey) {
    throw new UnsupportedInputError(
      '找到视频流了，但语音转写需要先在「设置 → API 连接」里添加阿里云百炼。',
    )
  }

  const buffer = options.fetchMedia
    ? await options.fetchMedia(mediaUrl, url)
    : await plainDownload(mediaUrl, url)

  const temp = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'kg-video-')), 'media.mp4')
  await fs.writeFile(temp, buffer)
  const doc = await parseMedia(temp, options.asr)
  return { ...doc, kind: 'video', meta: { ...doc.meta, url, mediaUrl } }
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
        return new URL(match[1].replace(/\\u002F/g, '/'), pageUrl).toString()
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

async function plainDownload(url: string, referer: string): Promise<Buffer> {
  const response = await fetch(url, {
    headers: { 'user-agent': UA, referer },
    signal: AbortSignal.timeout(180_000),
  })
  if (!response.ok) throw new UnsupportedInputError(`视频下载失败：HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}
