import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'

import { BrowserWindow } from 'electron'
import qiniu from 'qiniu'

import { readReport } from '../core/report/report.js'
import { buildReportShareHtml, type ShareMeta } from '../core/report/share-html.js'
import {
  normalizeQiniu,
  publicBase,
  qiniuReady,
  safeKey,
  type QiniuConfig,
} from '../core/report/share-config.js'
import type { Db } from '../core/db/db.js'
import type { ReportDoc } from '../shared/models.js'

export type { QiniuConfig }

function uploadBuffer(cfg: QiniuConfig, key: string, buffer: Buffer, mimeType: string): Promise<void> {
  const mac = new qiniu.auth.digest.Mac(cfg.accessKey, cfg.secretKey)
  const policy = new qiniu.rs.PutPolicy({ scope: `${cfg.bucket}:${key}` })
  const token = policy.uploadToken(mac)
  const uploader = new qiniu.form_up.FormUploader(new qiniu.conf.Config())
  const extra = new qiniu.form_up.PutExtra()
  extra.mimeType = mimeType
  return new Promise((resolve, reject) => {
    uploader.putStream(token, key, Readable.from(buffer), extra, (err, _body, info) => {
      if (err) return reject(new Error(`上传 ${key} 失败：${err.message || err}`))
      if (info?.statusCode !== 200) {
        return reject(new Error(`上传 ${key} 失败：HTTP ${info?.statusCode || '?'}`))
      }
      resolve()
    })
  })
}

function refreshCdn(cfg: QiniuConfig, urls: string[]): Promise<boolean> {
  const mac = new qiniu.auth.digest.Mac(cfg.accessKey, cfg.secretKey)
  const cdn = new qiniu.cdn.CdnManager(mac)
  return new Promise((resolve) => {
    cdn.refreshUrls(urls, (err) => resolve(!err))
  })
}

/** 测试七牛配置：能查到 bucket 即视为可用。 */
export async function testQiniu(raw: Partial<QiniuConfig>): Promise<{ ok: boolean; message: string }> {
  const cfg = normalizeQiniu(raw)
  if (!cfg.accessKey || !cfg.secretKey || !cfg.bucket) {
    return { ok: false, message: '先填 AccessKey、SecretKey 和 bucket' }
  }
  const mac = new qiniu.auth.digest.Mac(cfg.accessKey, cfg.secretKey)
  const manager = new qiniu.rs.BucketManager(mac, new qiniu.conf.Config())
  try {
    const info = await manager.getBucketInfo(cfg.bucket)
    const bucket = info?.data?.bucket || cfg.bucket
    const region = info?.data?.region || ''
    return { ok: true, message: `连接成功：${bucket}${region ? ` · ${region}` : ''}` }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/401/.test(message)) {
      return { ok: false, message: 'AK / SK 不正确，或没有这个 bucket 的权限' }
    }
    if (/612|404|not found|不存在/i.test(message)) {
      return { ok: false, message: `找不到 bucket「${cfg.bucket}」，检查名称是否与控制台完全一致` }
    }
    return { ok: false, message: `连接失败：${message}` }
  }
}

interface ReportSourceRow {
  id: string
  title: string | null
  title_zh: string | null
  uri: string
  author: string | null
  report: string | null
  report_generated_at: number | null
}

function loadReportContext(
  db: Db,
  sourceId: string,
): { report: ReportDoc; meta: ShareMeta; title: string } | null {
  const report = readReport(db, sourceId)
  if (!report) return null
  const row = db.get<ReportSourceRow>(
    'SELECT id, title, title_zh, uri, author, report, report_generated_at FROM source WHERE id = ?',
    sourceId,
  )
  if (!row) return null
  const displayTitle = row.title_zh?.trim() || row.title?.trim() || ''
  return {
    report,
    title: displayTitle || report.title,
    meta: {
      sourceTitle: row.title_zh?.trim() || row.title?.trim() || '',
      sourceUri: /^https?:\/\//i.test(row.uri) ? row.uri : null,
      author: row.author,
      generatedAt: row.report_generated_at,
    },
  }
}

export function reportShareHtml(db: Db, sourceId: string): string | null {
  const context = loadReportContext(db, sourceId)
  if (!context) return null
  return buildReportShareHtml(context.report, context.meta)
}

/** 把精读报告发成公开网页：生成单文件 HTML 传到七牛，返回公网直链。 */
export async function publishReportShare(
  db: Db,
  sourceId: string,
  cfg: QiniuConfig,
): Promise<{ url: string; keys: string[] }> {
  if (!qiniuReady(cfg)) {
    throw new Error('七牛配置不完整：先在设置里填好 AccessKey、SecretKey、bucket 和公开域名')
  }
  const context = loadReportContext(db, sourceId)
  if (!context) throw new Error('这篇还没有精读报告')

  const dir = safeKey(cfg.prefix, `report-${sourceId}`)
  const indexUrl = `${publicBase(cfg.domain)}/${dir}/index.html`
  const html = buildReportShareHtml(context.report, { ...context.meta, publicUrl: indexUrl })
  const htmlKey = `${dir}/index.html`
  await uploadBuffer(cfg, htmlKey, Buffer.from(html, 'utf8'), 'text/html; charset=utf-8')
  await refreshCdn(cfg, [indexUrl])
  return { url: indexUrl, keys: [htmlKey] }
}

/** 用隐藏窗口把分享页按整页高度截成一张 PNG（CDP captureBeyondViewport，精确、可 2x）。 */
export async function captureLongImage(html: string, width = 900, targetScale = 2): Promise<Buffer> {
  const win = new BrowserWindow({
    show: false,
    width,
    height: 1200,
    useContentSize: true,
    webPreferences: { sandbox: true, backgroundThrottling: false },
  })
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    await win.webContents.executeJavaScript(
      `(document.fonts ? document.fonts.ready.then(() => true) : true)`,
    )
    const metrics = (await win.webContents.executeJavaScript(
      `({ h: Math.ceil(Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, ${width})), dpr: window.devicePixelRatio || 1 })`,
    )) as { h: number; dpr: number }
    const height = Math.min(Math.max(Number(metrics.h) || 0, 600), 40000)
    // clip.scale 会再乘窗口 DPR，这里除掉它，保证输出恒为 width * targetScale
    const scale = Math.max(0.5, targetScale / (metrics.dpr || 1))
    const dbg = win.webContents.debugger
    dbg.attach('1.3')
    try {
      await dbg.sendCommand('Page.enable')
      const shot = (await dbg.sendCommand('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale },
      })) as { data: string }
      return Buffer.from(shot.data, 'base64')
    } finally {
      dbg.detach()
    }
  } finally {
    win.destroy()
  }
}

/** 生成长图：存桌面；如果七牛可用，同时上传并返回公网直链。 */
export async function shareReportLongImage(
  db: Db,
  sourceId: string,
  cfg: QiniuConfig,
  desktopDir: string,
): Promise<{ path: string; url?: string }> {
  const context = loadReportContext(db, sourceId)
  if (!context) throw new Error('这篇还没有精读报告')
  const canUpload = qiniuReady(cfg)
  const html = buildReportShareHtml(context.report, { ...context.meta, sourceUri: null })
  const png = await captureLongImage(html)

  const safeTitle = (context.title || '精读报告')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  const filePath = path.join(desktopDir, `${safeTitle}-精读长图.png`)
  await fs.mkdir(desktopDir, { recursive: true })
  await fs.writeFile(filePath, png)

  if (!canUpload) return { path: filePath }

  const key = safeKey(cfg.prefix, `report-${sourceId}/share.png`)
  await uploadBuffer(cfg, key, png, 'image/png')
  const url = `${publicBase(cfg.domain)}/${key}`
  await refreshCdn(cfg, [url])
  return { path: filePath, url }
}
