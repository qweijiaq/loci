import { BrowserWindow } from 'electron'

import { buildExportHtml } from './export.js'

/** 用隐藏窗口把文章 HTML 渲染成 PDF。 */
export async function buildPdf(title: string, markdown: string): Promise<Buffer> {
  const html = await buildExportHtml(title, markdown)
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true },
  })
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    return await window.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 },
    })
  } finally {
    window.destroy()
  }
}
