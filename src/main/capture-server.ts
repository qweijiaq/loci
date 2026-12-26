import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import { isIPv4 } from 'node:net'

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

type CaptureReceipt = void | { jobId: string }
export type CapturePhase = 'queued' | 'paused' | 'running' | 'done' | 'duplicate' | 'failed'

export interface CaptureServerOptions {
  port?: number
  host?: string
  /** 配置后 /capture 与 /recent 必须带 x-capture-token 头；/health 不受限 */
  token?: string
  onCapture: (request: CaptureRequest) => CaptureReceipt | Promise<CaptureReceipt>
  status?: (jobId: string) => CapturePhase | undefined
  recent?: () => RecentCapture[] | Promise<RecentCapture[]>
}

export interface CaptureServer {
  port: number
  lanUrl?: string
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
  if (hostname === 'localhost' || (isIPv4(hostname) && hostname.startsWith('127.')) || hostname === '::1') return true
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
      if (item.family === 'IPv4' && !item.internal && /^(?:192\.168|10\.\d+|172\.(?:1[6-9]|2\d|3[01]))\./.test(item.address)) return item.address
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
        // 继续排空请求，客户端才能收到明确的大小限制。
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (size <= 1_000_000) resolve(Buffer.concat(chunks).toString('utf8'))
    })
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
    'access-control-allow-headers': 'content-type, x-capture-token',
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
    'cache-control': 'no-store',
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
    :root { color-scheme: light dark; --paper:#faf9f6; --sunk:#efeee9; --ink:#20221f; --muted:#60625c; --accent:#b33826; }
    @media (prefers-color-scheme: dark) {
      :root { --paper:#1b1c1b; --sunk:#2b2c2a; --ink:#eeedea; --muted:#b5b5b0; --accent:#fa967b; }
    }
    * { box-sizing:border-box; }
    body { margin:0; background:var(--paper); color:var(--ink); font:16px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; -webkit-font-smoothing:antialiased; }
    main { max-width:540px; margin:auto; padding:clamp(28px,6vh,58px) 24px max(40px, env(safe-area-inset-bottom)); }
    .brand { display:flex; align-items:baseline; gap:9px; }
    h1 { font-size:30px; margin:0; letter-spacing:-.04em; }
    .brand span { font-size:14px; letter-spacing:.12em; color:var(--accent); }
    p.sub { color:var(--muted); margin:2px 0 32px; font-size:14px; }
    section + section { margin-top:28px; }
    label { display:block; font-size:15px; font-weight:550; margin-bottom:8px; }
    input, textarea, button { appearance:none; display:block; width:100%; border:0; background:var(--sunk); color:var(--ink); border-radius:7px; padding:11px 14px; font:inherit; }
    :focus-visible { outline:2px solid var(--muted); outline-offset:2px; }
    textarea { min-height:120px; resize:none; field-sizing:content; max-height:45vh; }
    ::placeholder { color:var(--muted); }
    button { margin-top:12px; font-weight:600; cursor:pointer; background:var(--ink); color:var(--paper); }
    #send-url { background:var(--sunk); color:var(--ink); }
    button:disabled, #send-url:disabled { cursor:wait; color:var(--muted); background:var(--sunk); }
    @media (prefers-reduced-motion:no-preference) {
      button { transition:transform .14s ease-out; }
      button:active:not(:disabled) { transform:scale(.985); }
    }
    .status { min-height:22px; margin-top:6px; font-size:13px; color:var(--muted); overflow-wrap:anywhere; }
    .status.err { color:var(--accent); }
  </style>
</head>
<body>
<main>
  <div class="brand"><h1>Loci</h1><span>忆所</span></div>
  <p class="sub">在同一 Wi-Fi 下把内容存进电脑上的资料库。</p>

  <section id="pairing" hidden>
    <label for="pass">访问口令</label>
    <input id="pass" type="password" autocomplete="off" placeholder="从电脑的设置页复制" />
    <div class="status" id="pair-status" role="status">验证通过后，本标签页会记住口令</div>
  </section>
  <section>
    <label for="url">网页链接</label>
    <input id="url" type="url" placeholder="https://…" autocomplete="off" />
    <button id="send-url">存入链接</button>
    <div class="status" id="url-status" role="status"></div>
  </section>

  <section>
    <label for="title">标题（可选）</label>
    <input id="title" type="text" placeholder="这段文字叫什么" autocomplete="off" />
    <label for="text" style="margin-top:12px">文字 / 笔记</label>
    <textarea id="text" placeholder="把没时间看的段落、想法、会议记录粘贴进来…"></textarea>
    <button id="send-text">存入文字</button>
    <div class="status" id="text-status" role="status"></div>
  </section>
</main>
<script>
  const pair = document.getElementById('pairing')
  const pass = document.getElementById('pass')
  const needsToken = __NEEDS_TOKEN__
  const headers = { 'content-type': 'application/json' }
  // 口令由桌面用户交给手机。网页不能把服务器的口令直接发给匿名访问者。
  if (needsToken) {
    function readPairing() {
      const shared = new URLSearchParams(location.hash.slice(1)).get('pair')
      if (shared) history.replaceState(null, '', location.pathname)
      let saved = ''
      try { saved = sessionStorage.getItem('loci.capture') || '' } catch {}
      headers['x-capture-token'] = shared || saved
      pair.hidden = !!headers['x-capture-token']
    }
    readPairing()
    window.addEventListener('hashchange', readPairing)
  }
  function askForToken(message) {
    pair.hidden = false
    document.getElementById('pair-status').textContent = message
    pass.focus()
    pass.select()
  }
  // While one item is being processed the reader may already be typing the next one.
  function receipt(el, message) {
    const fields = el.id === 'url-status' ? ['url'] : ['title','text']
    const changed = fields.some(id => document.getElementById(id).value.trim())
    el.dataset.receipt = message
    el.textContent = changed ? '上一条' + message + '。当前内容尚未提交' : message
  }
  for (const id of ['url', 'title', 'text']) {
    const field = document.getElementById(id)
    const status = document.getElementById(id === 'url' ? 'url-status' : 'text-status')
    field.addEventListener('input', () => {
      if (status.dataset.receipt) receipt(status, status.dataset.receipt)
    })
  }
  async function follow(jobId, el) {
    const labels = {
      queued: '已加入电脑上的采集队列', running: '正在电脑上整理', paused: '电脑上的采集队列已暂停',
      done: '已存入资料库', duplicate: '资料库中已有相同内容', failed: '采集失败，可在电脑的资料页重试',
    }
    for (let i = 0; i < 25 && el.dataset.job === jobId; i++) {
      try {
        await new Promise(resolve => setTimeout(resolve, i < 4 ? 700 : 2200))
        if (el.dataset.job !== jobId) return
        const response = await fetch('/capture-status/' + encodeURIComponent(jobId), { headers, signal: AbortSignal.timeout(5000) })
        const data = await response.json()
        if (el.dataset.job !== jobId) return
        if (!response.ok) throw new Error()
        receipt(el, labels[data.status] || '已接收，请到电脑上查看结果')
        if (data.status === 'failed') el.className = 'status err'
        if (!['running','queued','paused'].includes(data.status)) return
      } catch { break }
    }
    if (el.dataset.job === jobId) receipt(el, '已发送到电脑，请在资料页查看最终结果')
  }

  async function send(body, statusEl, button) {
    if (button.disabled) return
    delete statusEl.dataset.job
    if (needsToken && !pair.hidden) {
      headers['x-capture-token'] = pass.value.replace(/\\s+/g, '')
      if (!headers['x-capture-token']) { askForToken('请先填写访问口令'); return }
    }
    const fields = (body.url ? ['url'] : ['text', 'title']).map(id => document.getElementById(id))
    const before = fields.map(field => field.value)
    statusEl.className = 'status'
    statusEl.textContent = '正在提交…'
    button.disabled = true
    try {
      const response = await fetch('/capture', {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers,
        body: JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (response.status === 401) {
        try { sessionStorage.removeItem('loci.capture') } catch {}
        askForToken('口令不对，请重新复制')
        throw new Error('请核对口令后再次提交')
      }
      if (!response.ok || !data.ok) throw new Error(data.error || '提交失败，请重试')
      if (needsToken) {
        try { sessionStorage.setItem('loci.capture', headers['x-capture-token']) } catch {}
        pass.value = ''
        pair.hidden = true
      }
      if (fields.every((field, i) => field.value === before[i])) fields.forEach(field => { field.value = '' })
      receipt(statusEl, '已加入电脑上的采集队列')
      if (data.jobId) {
        statusEl.dataset.job = data.jobId
        void follow(data.jobId, statusEl)
      }
    } catch (error) {
      statusEl.className = 'status err'
      statusEl.textContent = error instanceof TypeError || error.name === 'TimeoutError' ? '连接中断，请在电脑上确认是否收到' : error.message || '提交失败'
    } finally {
      button.disabled = false
    }
  }

  document.getElementById('send-url').onclick = () => {
    const url = document.getElementById('url').value.trim()
    const status = document.getElementById('url-status')
    delete status.dataset.job
    delete status.dataset.receipt
    if (!url) { status.className = 'status err'; status.textContent = '先粘贴一个链接'; return }
    send({ url }, status, document.getElementById('send-url'))
  }

  document.getElementById('send-text').onclick = () => {
    const text = document.getElementById('text').value.trim()
    const title = document.getElementById('title').value.trim()
    const status = document.getElementById('text-status')
    delete status.dataset.job
    delete status.dataset.receipt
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
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(MOBILE_PAGE.replace('__NEEDS_TOKEN__', String(Boolean(token))))
      return
    }

    if (req.method === 'GET' && req.url === '/health') {
      send(res, 200, { ok: true, name: 'loci' }, origin)
      return
    }

    if (req.method === 'GET' && req.url?.split('?')[0] === '/recent') {
      if (!authorized || crossSite) {
        send(res, authorized ? 403 : 401, { ok: false, error: 'unauthorized' }, origin)
        return
      }
      void Promise.resolve().then(() => options.recent?.() ?? [])
        .then(items => send(res, 200, { ok: true, items: items.slice(0, 5) }, origin))
        .catch(() => send(res, 503, { ok: false, error: '暂时无法读取资料，请稍后刷新' }, origin))
      return
    }

    const statusId = /^\/capture-status\/([a-zA-Z0-9_-]{1,80})$/.exec(req.url ?? '')?.[1]
    if (req.method === 'GET' && statusId) {
      if (!authorized || crossSite) {
        send(res, authorized ? 403 : 401, { ok: false, error: 'unauthorized' }, origin)
        return
      }
      // 仅回传阶段，不把原文、文件名、错误堆栈带到手机或扩展。
      try {
        const status = options.status?.(statusId)
        if (status) send(res, 200, { ok: true, status }, origin)
        else send(res, 404, { ok: false, error: '任务已取消或记录已过期' }, origin)
      } catch { send(res, 503, { ok: false, error: '暂时无法获取进度' }, origin) }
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
          const receipt = await options.onCapture({ kind: 'url', url, title })
          send(res, 200, { ok: true, jobId: receipt?.jobId }, origin)
          return
        }

        const text = typeof parsed.text === 'string' ? parsed.text : ''
        if (text.trim().length < 2) {
          send(res, 400, { ok: false, error: 'url 或 text 至少提供一个' }, origin)
          return
        }
        const receipt = await options.onCapture({ kind: 'text', text, title })
        send(res, 200, { ok: true, jobId: receipt?.jobId }, origin)
      } catch (error) {
        send(
          res,
          error instanceof SyntaxError ? 400 : error instanceof Error && error.message === '请求体过大' ? 413 : 503,
          { ok: false, error: error instanceof SyntaxError ? '请求格式错误'
            : error instanceof Error && error.message === '请求体过大' ? '内容过长，请分段提交' : '暂时无法加入队列，请在电脑上检查资料库' },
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

/** 始终保留扩展使用的回环入口。手机只绑定当前局域网 IPv4，不监听全部接口。 */
export async function startCaptureEndpoints(
  options: Omit<CaptureServerOptions, 'host'>, lanHost?: string | null,
): Promise<CaptureServer> {
  const local = await startCaptureServer({ ...options, host: '127.0.0.1' })
  if (!lanHost) return local
  try {
    const phone = await startCaptureServer({ ...options, host: lanHost, port: local.port })
    return {
      port: local.port,
      lanUrl: `http://${lanHost}:${phone.port}`,
      close: async () => { await Promise.all([phone.close(), local.close()]) },
    }
  } catch {
    // 局域网地址不可用时保留本机入口。上层按缺失的 lanUrl 明确报告部分失败。
    return local
  }
}
