import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openDb } from '../src/core/db/db.js'
import { CaptureCheckpoint } from '../src/core/ingest/checkpoint.js'
import { parseMedia } from '../src/core/ingest/media.js'
import { parseVideoUrl, isVideoUrl } from '../src/core/ingest/video-link.js'
import { parseWeb } from '../src/core/ingest/web.js'
import { ingest } from '../src/core/pipeline/ingest.js'
import { failureKind } from '../src/core/tasks.js'

const previous = process.env.KG_HOME
let home: string
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'loci-stability-'))
  process.env.KG_HOME = home
})
afterEach(async () => {
  vi.unstubAllGlobals()
  if (previous === undefined) delete process.env.KG_HOME
  else process.env.KG_HOME = previous
  await fs.rm(home, { recursive: true, force: true })
})

it('restores downloads after restart, invalidates corruption and isolates tasks', async () => {
  const fetchBytes = vi.fn(async () => Buffer.from('media'))
  const first = new CaptureCheckpoint('job')
  await first.download('page', fetchBytes)
  const restarted = new CaptureCheckpoint('job')
  expect(await restarted.download('page', fetchBytes)).toEqual(Buffer.from('media'))
  expect(fetchBytes).toHaveBeenCalledTimes(1)
  const name = (await fs.readdir(first.dir)).find(n => !n.includes('.'))!
  await fs.writeFile(path.join(first.dir, name), 'corrupt')
  await restarted.download('page', fetchBytes)
  await new CaptureCheckpoint('other').download('page', fetchBytes)
  expect(fetchBytes).toHaveBeenCalledTimes(3)
  await restarted.clear()
  await expect(fs.stat(first.dir)).rejects.toThrow()
})

it('restarts a real FFmpeg decode after loss of network and charges only unfinished chunks', async () => {
  const file = path.join(home, 'sample.wav')
  const bytes = 122 * 16000 * 2
  const wav = Buffer.alloc(bytes + 44)
  wav.write('RIFF'); wav.writeUInt32LE(bytes + 36, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36)
  wav.writeUInt32LE(bytes, 40)
  await fs.writeFile(file, wav)
  const sizes: number[] = []
  vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
    sizes.push(String(opts.body).length)
    if (sizes.length === 2) throw new Error('ECONNRESET')
    return Response.json({ output: { text: '测试音频内容。' } })
  })
  const run = () => parseMedia(file, { apiKey: 'test', checkpoint: new CaptureCheckpoint('persist') })
  await expect(run()).rejects.toThrow(/2 .*ECONNRESET/)
  const doc = await run()
  expect(sizes).toHaveLength(3)
  expect(sizes[0]).toBeGreaterThan(sizes[1]!)
  expect(sizes[1]).toEqual(sizes[2])
  expect(doc.blocks.at(-1)?.endMs).toBe(122000)
})

it('keeps failed batch entries visible and persists successful originals on disk', async () => {
  const db = openDb(path.join(home, 'test.db'))
  try {
    const file = path.join(home, 'a.txt')
    const text = '这是可正常导入的第一份材料。'.repeat(20)
    await fs.writeFile(file, text)
    const bad = path.join(home, 'missing.txt')
    const batch = await ingest({ kind: 'paths', paths: [bad, file] },
      { db, demoMode: true, fastModel: '', strongModel: '', runtime: { connections: [] } })
    expect(batch.failures.map(f => f.uri)).toEqual([bad])
    expect(batch.receipts).toHaveLength(1)
    expect(await fs.readFile(db.get<{raw_path:string}>('select raw_path from source')!.raw_path, 'utf8')).toBe(text)
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  } finally { db.close() }
})

it('does not downgrade a Douyin media failure to a web capture', async () => {
  await expect(parseVideoUrl('https://www.douyin.com/video/123', {
    fetchHtml: async () => '<video src="https://cdn.example/video.mp4"></video>',
    asr: { apiKey: 'test' },
    fetchMedia: async () => { throw new Error('ECONNRESET') },
  })).rejects.toThrow('ECONNRESET')
  expect(isVideoUrl('https://example.com/?url=youtube.com')).toBe(false)
  expect(isVideoUrl('https://notbilibili.com/video')).toBe(false)
})

it('selects the requested Bilibili part and prefers subtitles before downloading audio', async () => {
  const requests: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url)
    if (url.includes('/view?')) return Response.json({ code: 0, data: { pages: [{cid: 1}, {cid: 99}] } })
    if (url.includes('cid=99')) return Response.json({ data: { subtitle: { subtitles: [{ subtitle_url: '//example.com/sub' }] } } })
    return Response.json({ body: [{ from: 0, to: 5, content: '第二节' }] })
  })
  const doc = await parseVideoUrl('https://www.bilibili.com/video/BV1VxU8zmEXE/?p=2', {})
  expect(doc.blocks[0]?.text).toBe('第二节')
  expect(requests).toHaveLength(3)
})

it('rejects WeChat verification pages and gives useful failure categories', async () => {
  vi.stubGlobal('fetch', async () => new Response('<title>环境异常</title><p>' + '需要验证'.repeat(80) + '</p>'))
  await expect(parseWeb('https://mp.weixin.qq.com/s/test')).rejects.toThrow('微信要求')
  expect(failureKind('net::ERR_INTERNET_DISCONNECTED')).toBe('网络异常')
  expect(failureKind('spawn ENOTDIR')).toContain('解码')
  expect(failureKind('net::ERR_BLOCKED_BY_CLIENT')).toContain('下载')
  expect(failureKind('语音转写失败 HTTP 401')).toContain('模型')
  expect(failureKind('ENOSPC')).toContain('空间')
})

it('uses one consistent YouTube time scale across the first ten seconds and the rest', async () => {
  const { fetchTranscript } = await import('youtube-transcript')
  vi.stubGlobal('fetch', async () => Response.json({ title: 'test' }))
  for (const scale of [1, 1000]) {
    vi.mocked(fetchTranscript).mockResolvedValueOnce([
      { text: 'intro', offset: 1 * scale, duration: 2 * scale },
      { text: 'end', offset: 16 * scale, duration: 2 * scale },
    ])
    const doc = await parseVideoUrl('https://youtu.be/abc', {})
    expect(doc.blocks[0]).toMatchObject({ startMs: 1000, endMs: 18000 })
  }
})
vi.mock('youtube-transcript', () => ({ fetchTranscript: vi.fn() }))

it('keeps a saved transcript and only retries the unfinished report stage', async () => {
  const db = openDb(path.join(home, 'test.db'))
  try {
    const input = { kind: 'url' as const, url: 'https://www.bilibili.com/video/BV1VxU8zmEXE/' }
    const taskId = 'resume'
    db.run(`INSERT INTO source(id,uri,kind,title,fetched_at,content_hash,raw_path,created_at,meta,digest)
      VALUES('s',?,'video','title',1,'hash','file',1,?,?)`, input.url, JSON.stringify({ captureTask: taskId }), '{"tldr":"saved"}')
    db.run(`INSERT INTO passage(id,source_id,seq,text,char_start,char_end,created_at) VALUES('p','s',0,?,0,60,1)`, '转写正文'.repeat(15))
    const network = vi.fn()
    vi.stubGlobal('fetch', network)
    const ctx = { db, taskId, runtime: { connections: [] }, fastModel: '', strongModel: '', demoMode: false }
    await expect(ingest(input, ctx)).rejects.toThrow('转写已保存')
    db.run("UPDATE source SET report='{}' WHERE id='s'")
    const result = await ingest(input, ctx)
    expect(result.receipts[0]?.sourceId).toBe('s')
    expect(network).not.toHaveBeenCalled()
    expect(db.get('SELECT status,digest FROM source')).toMatchObject({status:'ready',digest:'{"tldr":"saved"}'})
  } finally { db.close() }
})

it('uses the desktop transport for YouTube subtitles and title, without sharing URL tracking parameters', async () => {
  const { fetchTranscript } = await import('youtube-transcript')
  const desktop = vi.fn(async () => Response.json({ title: 'test' }))
  const outside = vi.fn()
  vi.stubGlobal('fetch', outside)
  vi.mocked(fetchTranscript).mockImplementationOnce(async (_id, config) => {
    await config!.fetch!('https://www.youtube.com/api/timedtext')
    return [{ offset: 0, duration: 3, text: 'test' }]
  })
  await parseVideoUrl('https://youtu.be/abc?token=private', { fetchVideo: desktop })
  expect(desktop).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(desktop.mock.calls)).not.toContain('private')
  expect(outside).not.toHaveBeenCalled()
})

it.each(['视频页面', '视频信息', '字幕列表', '字幕文件', '音轨信息', '音轨下载'])('preserves a Bilibili 412 at %s without retrying or billing', async stage => {
  const metadata = {code:0, data:{pages:[{cid:42}]}}
  const audio = {code:0,data:{dash:{audio:[{baseUrl:'https://example.com/a',backupUrl:['https://example.com/b']}]}}}
  const desktop = vi.fn(async (input: unknown) => {
    const url = String(input)
    const current = url.includes('/video/') ? '视频页面' : url.includes('/view?') ? '视频信息' : url.includes('/v2?') ? '字幕列表' :
      url.includes('/playurl?') ? '音轨信息' : '字幕文件'
    if (current === stage) return new Response(null,{status:412})
    if (current === '视频页面') return new Response('<script>window.__INITIAL_STATE__={"videoData":{"bvid":"BV1Sqmdz3EAH","title":"其他视频","pages":[{"cid":1}]}}</script>')
    if (current === '视频信息') return Response.json(metadata)
    if (current === '音轨信息') return Response.json(audio)
    return Response.json({data:{subtitle:{subtitles:stage==='字幕文件'?[{subtitle_url:'https://example.com/sub'}]:[]}}})
  })
  const media = vi.fn(async () => { throw new Error('媒体下载失败：HTTP 412') })
  vi.stubGlobal('fetch', desktop)
  await expect(parseVideoUrl('https://www.bilibili.com/video/BV1VxU8zmEXE/', {
    fetchVideo:desktop, fetchMedia:media, asr:{apiKey:'test'},
  })).rejects.toThrow(new RegExp(stage+'.*HTTP 412'))
  expect(media).toHaveBeenCalledTimes(stage==='音轨下载'?1:0)
  expect(failureKind('B 站'+stage+' HTTP 412')).toBe('平台拒绝请求')
})

it('uses the official alternate audio URL on incomplete downloads and keeps the desktop session', async () => {
  const desktop = vi.fn(async (input: unknown) => {
    const url=String(input)
    if(url.includes('/view?'))return Response.json({code:0,data:{pages:[{cid:42}]}})
    if(url.includes('/v2?'))return Response.json({code:0,data:{}})
    return Response.json({code:0,data:{dash:{audio:[{base_url:'https://example.com/a',backup_url:['https://example.com/a','https://example.com/b']}]}}})
  })
  vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('wrong session')}))
  const media = vi.fn(async (url:string) => { throw Error(url.endsWith('/a')?'net::ERR_CONTENT_LENGTH_MISMATCH':'backup reached') })
  await expect(parseVideoUrl('https://www.bilibili.com/video/BV1VxU8zmEXE/', {fetchVideo:desktop,fetchMedia:media,asr:{apiKey:'test'}})).rejects.toThrow('backup reached')
  expect(media.mock.calls.map(([url])=>url)).toEqual(['https://example.com/a','https://example.com/b'])
})

it('reads the selected part from the public Bilibili page without depending on the view endpoint', async () => {
  const data = { bvid: 'BV1Sqmdz3EAH', title: '公开课', pages: [{ cid: 123 }, { cid: 44528175770 }] }
  const calls: string[] = []
  const desktop = async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/view?')) return new Response(null, { status: 412 })
    if (url.includes('/video/')) return new Response('<script>window.__INITIAL_STATE__=' +
      JSON.stringify({ videoData: data }) + ';(function(){throw Error()})()</script>')
    if (url.includes('cid=44528175770')) return Response.json({ data: { subtitle: { subtitles: [{ subtitle_url: '//example.com/sub' }] } } })
    return Response.json({ body: [{ from: 0, to: 5, content: '第二节' }] })
  }
  const doc = await parseVideoUrl('https://www.bilibili.com/video/BV1Sqmdz3EAH/?trackid=private&p=2', { fetchVideo: desktop })
  expect(doc.title).toBe('公开课')
  expect(doc.blocks[0]?.text).toBe('第二节')
  expect(calls).toEqual(['https://www.bilibili.com/video/BV1Sqmdz3EAH/?p=2',
    'https://api.bilibili.com/x/player/v2?bvid=BV1Sqmdz3EAH&cid=44528175770', 'https://example.com/sub'])
})

it('stops before subtitle or audio requests when the public video page requires verification', async () => {
  const desktop = vi.fn(async () => new Response('<title>验证码_哔哩哔哩</title>'))
  await expect(parseVideoUrl('https://www.bilibili.com/video/BV1Sqmdz3EAH/', { fetchVideo: desktop }))
    .rejects.toThrow('B 站视频页面请求被拒绝（验证码）')
  expect(desktop).toHaveBeenCalledTimes(1)
})
