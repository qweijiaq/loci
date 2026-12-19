import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'

export const CAPTURE_PORT = 47821

export type CaptureRequest =
  | { kind: 'url'; url: string; title?: string }
  | { kind: 'text'; text: string; title?: string }

export interface RecentCapture {
  id: string
  title: string
  status: string
  uri: string
  summary?: string
  digest?: {
    tldr: string
    learnings: string[]
    worthReading: string
  }
}

export interface CaptureServerOptions {
  port?: number
  host?: string
  /** 配置后 /capture 与 /recent 必须带 x-capture-token 头；/health 不受限 */
  token?: string
  onCapture: (request: CaptureRequest) => void | Promise<void>
  recent?: () => RecentCapture[] | Promise<RecentCapture[]>
}

export interface CaptureServer {
  port: number
  close: () => Promise<void>
}

interface CaptureBody {
  url?: unknown
  text?: unknown
  title?: unknown
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** 捕获目标不能指向环回 / 私网 / 链路本地（防 SSRF，含云元数据端点）。 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (host === '::1' || host === '0.0.0.0' || host.startsWith('fe80') || host.startsWith('fc') || host.startsWith('fd')) {
    return true
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])]
    if (a === 127 || a === 10 || a === 0) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 169 && b === 254) return true
    return false
  }
  return false
}

function isCaptureTargetAllowed(value: string): boolean {
  try {
    return !isPrivateHost(new URL(value).hostname)
  } catch {
    return false
  }
}

/** Host 头必须落在本机 / 绑定的网卡地址上，挡住 DNS rebinding。 */
function isLocalHostHeader(hostHeader: string | undefined, bindHost: string): boolean {
  if (!hostHeader) return false
  const raw = hostHeader.toLowerCase()
  const hostname = raw.startsWith('[')
    ? raw.match(/^\[([^\]]+)\]/)?.[1] ?? raw
    : raw.split(':')[0]!
  if (hostname === 'localhost' || hostname.startsWith('127.') || hostname === '::1') return true
  if (bindHost !== '0.0.0.0' && bindHost !== '::' && hostname === bindHost.toLowerCase()) return true
  return false
}

function isLocalOrigin(origin: string, bindHost: string): boolean {
  try {
    return isLocalHostHeader(new URL(origin).host, bindHost)
  } catch {
    return false
  }
}

/** 局域网 IPv4；找不到就返回 null。 */
export function lanAddress(): string | null {
  const interfaces = os.networkInterfaces()
  for (const list of Object.values(interfaces)) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) return item.address
    }
  }
  return null
}

export function captureUrl(port: number, lan: boolean): string {
  const host = lan ? lanAddress() ?? '127.0.0.1' : '127.0.0.1'
  return `http://${host}:${port}`
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 1_000_000) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function corsHeaders(origin: string | undefined): Record<string, string> {
  const allowed =
    !origin ||
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://') ||
    origin.startsWith('http://127.0.0.1') ||
    origin.startsWith('http://localhost') ||
    /^http:\/\/192\.168\./.test(origin) ||
    /^http:\/\/10\./.test(origin) ||
    /^http:\/\/172\.(1[6-9]|2\d|3[01])\./.test(origin)
  return {
    'access-control-allow-origin': allowed ? origin ?? '*' : 'null',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
  }
}

function send(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  origin?: string,
): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...corsHeaders(origin),
  })
  res.end(JSON.stringify(body))
}

const MOBILE_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Loci</title>
  <style>
    :root { color-scheme: light dark; --paper:#f5f5f3; --panel:#ffffff; --sunk:#efefec; --ink:#111111; --ink-2:#525252; --ink-3:#737373; --line:#d4d4d0; --line-2:#a3a39e; --moss:#111111; --on-moss:#ffffff; --accent:#d62828; --danger:#d62828; }
    @media (prefers-color-scheme: dark) {
      :root { --paper:#111111; --panel:#181818; --sunk:#0c0c0c; --ink:#f5f5f3; --ink-2:#a3a3a3; --ink-3:#737373; --line:#2e2e2e; --line-2:#444444; --moss:#f5f5f3; --on-moss:#111111; --accent:#ef4444; --danger:#ef4444; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--paper); color: var(--ink); font: 15px/1.7 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; -webkit-font-smoothing: antialiased; }
    main { max-width: 560px; margin: 0 auto; padding: 32px 18px 64px; }
    .brand { display: flex; align-items: baseline; gap: 8px; margin-bottom: 2px; }
    h1 { font-family: 'Helvetica Neue', 'Inter', -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; font-size: 23px; font-weight: 700; margin: 0; letter-spacing: -.02em; }
    .brand span { color: var(--accent); font-size: 11px; font-weight: 600; letter-spacing: .18em; }
    p.sub { color: var(--ink-3); margin: 6px 0 26px; font-size: 13px; }
    section { background: var(--panel); border: 1px solid var(--line); border-radius: 2px; padding: 16px; margin-bottom: 14px; }
    label { display: block; font-size: 12px; color: var(--ink-2); margin-bottom: 8px; }
    input, textarea { width: 100%; background: var(--sunk); border: 1px solid var(--line); color: var(--ink); border-radius: 2px; padding: 11px 12px; font: inherit; outline: none; transition: border-color 120ms ease, box-shadow 120ms ease; }
    input:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent); }
    textarea { min-height: 130px; resize: vertical; }
    ::placeholder { color: var(--ink-3); }
    button { width: 100%; margin-top: 10px; border: 1px solid var(--moss); border-radius: 2px; background: var(--moss); color: var(--on-moss); padding: 12px; font: inherit; font-weight: 600; cursor: pointer; transition: background 120ms ease; }
    button:disabled { opacity: .5; }
    .status { min-height: 22px; margin-top: 10px; font-size: 12px; color: var(--ink-2); }
    .status.err { color: var(--danger); }
  </style>
</head>
<body>
<main>
  <div class="brand"><h1>Loci</h1><span>忆所</span></div>
  <p class="sub">在同一 Wi-Fi 下把内容存进电脑上的资料库。</p>

  <section>
    <label for="url">网页链接</label>
    <input id="url" type="url" placeholder="https://…" autocomplete="off" />
    <button id="send-url">存入链接</button>
    <div class="status" id="url-status"></div>
  </section>

  <section>
    <label for="title">标题（可选）</label>
    <input id="title" type="text" placeholder="这段文字叫什么" autocomplete="off" />
    <label for="text" style="margin-top:12px">文字 / 笔记</label>
    <textarea id="text" placeholder="把没时间看的段落、想法、会议记录粘贴进来…"></textarea>
    <button id="send-text">存入文字</button>
    <div class="status" id="text-status"></div>
  </section>
</main>
<script>
  async function send(body, statusEl, button) {
    statusEl.className = 'status'
    statusEl.textContent = '正在存入…'
    button.disabled = true
    try {
      const response = await fetch('/capture', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-capture-token': '__CAPTURE_TOKEN__' },
        body: JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || '存入失败')
      statusEl.textContent = '已存入资料库'
      document.getElementById('url').value = ''
      document.getElementById('title').value = ''
      document.getElementById('text').value = ''
    } catch (error) {
      statusEl.className = 'status err'
      statusEl.textContent = error.message || '存入失败'
    } finally {
      button.disabled = false
    }
  }

  document.getElementById('send-url').onclick = () => {
    const url = document.getElementById('url').value.trim()
    const status = document.getElementById('url-status')
    if (!url) { status.className = 'status err'; status.textContent = '先粘贴一个链接'; return }
    send({ url }, status, document.getElementById('send-url'))
  }

  document.getElementById('send-text').onclick = () => {
    const text = document.getElementById('text').value.trim()
    const title = document.getElementById('title').value.trim()
    const status = document.getElementById('text-status')
    if (text.length < 2) { status.className = 'status err'; status.textContent = '至少写两个字'; return }
    send({ text, title }, status, document.getElementById('send-text'))
  }
</script>
</body>
</html>`

/** 本机采集入口：浏览器扩展 POST URL；手机页面可以 POST URL 或文字。 */
export async function startCaptureServer(
  options: CaptureServerOptions,
): Promise<CaptureServer> {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? CAPTURE_PORT
  const token = options.token ?? ''

  const server = http.createServer((req, res) => {
    const origin = req.headers.origin

    if (!isLocalHostHeader(req.headers.host, host)) {
      send(res, 403, { ok: false, error: 'forbidden host' }, origin)
      return
    }

    const authorized = !token || req.headers['x-capture-token'] === token
    const crossSite = Boolean(
      origin &&
        !origin.startsWith('chrome-extension://') &&
        !origin.startsWith('moz-extension://') &&
        !isLocalOrigin(origin, host),
    )

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders(origin))
      res.end()
      return
    }

    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(MOBILE_PAGE.replaceAll('__CAPTURE_TOKEN__', token))
      return
    }

    if (req.method === 'GET' && req.url === '/health') {
      send(res, 200, { ok: true, name: 'loci' }, origin)
      return
    }

    if (req.method === 'GET' && req.url?.startsWith('/recent')) {
      if (!authorized || crossSite) {
        send(res, authorized ? 403 : 401, { ok: false, error: 'unauthorized' }, origin)
        return
      }
      void Promise.resolve(options.recent?.() ?? [])
        .then((items) => send(res, 200, { ok: true, items: items.slice(0, 5) }, origin))
        .catch(() => send(res, 200, { ok: true, items: [] }, origin))
      return
    }

    if (req.method !== 'POST' || req.url !== '/capture') {
      send(res, 404, { ok: false, error: 'not found' }, origin)
      return
    }

    if (crossSite) {
      send(res, 403, { ok: false, error: 'cross-site request rejected' }, origin)
      return
    }
    if (!authorized) {
      send(res, 401, { ok: false, error: '缺少或错误的访问 token' }, origin)
      return
    }

    void (async () => {
      try {
        const raw = await readBody(req)
        const parsed = JSON.parse(raw || '{}') as CaptureBody
        const title = typeof parsed.title === 'string' ? parsed.title.trim() : undefined

        const url = typeof parsed.url === 'string' ? parsed.url.trim() : ''
        if (url) {
          if (!isHttpUrl(url)) {
            send(res, 400, { ok: false, error: 'url 必须是 http(s) 链接' }, origin)
            return
          }
          if (!isCaptureTargetAllowed(url)) {
            send(res, 400, { ok: false, error: '不能保存到本机或内网地址' }, origin)
            return
          }
          await options.onCapture({ kind: 'url', url, title })
          send(res, 200, { ok: true }, origin)
          return
        }

        const text = typeof parsed.text === 'string' ? parsed.text : ''
        if (text.trim().length < 2) {
          send(res, 400, { ok: false, error: 'url 或 text 至少提供一个' }, origin)
          return
        }
        await options.onCapture({ kind: 'text', text, title })
        send(res, 200, { ok: true }, origin)
      } catch (error) {
        send(
          res,
          400,
          { ok: false, error: error instanceof Error ? error.message : String(error) },
          origin,
        )
      }
    })()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve())
  })

  const address = server.address() as AddressInfo
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  }
}
