import http from 'node:http'

import { afterEach, describe, expect, it } from 'vitest'

import {
  startCaptureServer,
  type CaptureRequest,
  type CaptureServer,
} from '../src/main/capture-server.js'

let server: CaptureServer | null = null

afterEach(async () => {
  await server?.close()
  server = null
})

describe('capture server', () => {
  it('accepts a valid URL and reports health', async () => {
    const captured: CaptureRequest[] = []
    server = await startCaptureServer({
      port: 0,
      onCapture: (request) => {
        captured.push(request)
      },
    })
    const base = `http://127.0.0.1:${server.port}`

    const health = await fetch(`${base}/health`)
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ ok: true })

    const response = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/article', title: '示例' }),
    })
    expect(response.status).toBe(200)
    expect(captured).toEqual([
      { kind: 'url', url: 'https://example.com/article', title: '示例' },
    ])
  })

  it('serves the mobile page and accepts text', async () => {
    const captured: CaptureRequest[] = []
    server = await startCaptureServer({
      port: 0,
      onCapture: (request) => {
        captured.push(request)
      },
      recent: () => [
        { id: 's1', title: '最近一条', status: 'ready', uri: 'https://example.com' },
      ],
    })
    const base = `http://127.0.0.1:${server.port}`

    const recent = await fetch(`${base}/recent`)
    expect(await recent.json()).toMatchObject({
      ok: true,
      items: [{ id: 's1', title: '最近一条' }],
    })

    const page = await fetch(`${base}/`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Second Brain')

    const response = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '手机里的一段笔记', title: '手机保存' }),
    })
    expect(response.status).toBe(200)
    expect(captured).toEqual([
      { kind: 'text', text: '手机里的一段笔记', title: '手机保存' },
    ])
  })

  it('rejects non-http URLs and malformed bodies', async () => {
    server = await startCaptureServer({ port: 0, onCapture: () => {} })
    const base = `http://127.0.0.1:${server.port}`

    const badScheme = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'file:///etc/passwd' }),
    })
    expect(badScheme.status).toBe(400)

    const badJson = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    })
    expect(badJson.status).toBe(400)
  })

  it('answers CORS preflight for browser extensions', async () => {
    server = await startCaptureServer({ port: 0, onCapture: () => {} })
    const response = await fetch(`http://127.0.0.1:${server.port}/capture`, {
      method: 'OPTIONS',
      headers: { origin: 'chrome-extension://abc' },
    })
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('chrome-extension://abc')
  })

  it('requires the capture token on /capture and /recent when configured', async () => {
    const captured: CaptureRequest[] = []
    server = await startCaptureServer({
      port: 0,
      token: 'secret-token',
      onCapture: (request) => {
        captured.push(request)
      },
      recent: () => [{ id: 's1', title: 'x', status: 'ready', uri: 'https://example.com' }],
    })
    const base = `http://127.0.0.1:${server.port}`

    const noToken = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '投毒内容' }),
    })
    expect(noToken.status).toBe(401)
    expect(captured).toHaveLength(0)

    const recentNoToken = await fetch(`${base}/recent`)
    expect(recentNoToken.status).toBe(401)

    const withToken = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-capture-token': 'secret-token' },
      body: JSON.stringify({ text: '正常内容' }),
    })
    expect(withToken.status).toBe(200)
    expect(captured).toEqual([{ kind: 'text', text: '正常内容', title: undefined }])

    const health = await fetch(`${base}/health`)
    expect(health.status).toBe(200)
  })

  it('rejects browser requests from a foreign origin even with the token', async () => {
    const captured: CaptureRequest[] = []
    server = await startCaptureServer({
      port: 0,
      token: 'secret-token',
      onCapture: (request) => {
        captured.push(request)
      },
    })
    const base = `http://127.0.0.1:${server.port}`

    const crossSite = await fetch(`${base}/capture`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-capture-token': 'secret-token',
        origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ text: 'CSRF' }),
    })
    expect(crossSite.status).toBe(403)
    expect(captured).toHaveLength(0)
  })

  it('rejects DNS-rebinding hosts', async () => {
    server = await startCaptureServer({ port: 0, token: 't', onCapture: () => {} })
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: server!.port, path: '/health', headers: { host: `attacker.example.com:${server!.port}` } },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        },
      )
      req.on('error', reject)
      req.end()
    })
    expect(status).toBe(403)
  })

  it('refuses capture targets pointing at private / link-local addresses', async () => {
    const captured: CaptureRequest[] = []
    server = await startCaptureServer({
      port: 0,
      onCapture: (request) => {
        captured.push(request)
      },
    })
    const base = `http://127.0.0.1:${server.port}`

    for (const url of [
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:8080/admin',
      'http://10.0.0.5/internal',
      'http://localhost:6379',
    ]) {
      const response = await fetch(`${base}/capture`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url }),
      })
      expect(response.status, url).toBe(400)
    }
    expect(captured).toHaveLength(0)
  })

  it('embeds the token into the mobile page so same-origin POST keeps working', async () => {
    const captured: CaptureRequest[] = []
    server = await startCaptureServer({
      port: 0,
      token: 'page-token',
      onCapture: (request) => {
        captured.push(request)
      },
    })
    const page = await fetch(`http://127.0.0.1:${server.port}/`)
    const html = await page.text()
    expect(html).toContain('page-token')
    expect(html).not.toContain('__CAPTURE_TOKEN__')
  })
})
