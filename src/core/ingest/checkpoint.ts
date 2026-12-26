import fs from 'node:fs/promises'
import path from 'node:path'
import { sha256 } from '../util/hash.js'
import { kgHome } from '../util/paths.js'
import { ulid } from '../util/id.js'

export type DownloadInfo = {
  audioOnly: boolean
  title?: string
  author?: string
  publishedAt?: number
  bvid?: string
  cid?: number
}

// One private directory per persistent job. Only publish a file after the write finishes.
export class CaptureCheckpoint {
  readonly dir: string
  constructor(id: string, readonly progress?: (message: string) => void) {
    this.dir = path.join(kgHome(), 'capture-cache', sha256(id))
  }

  private async write(name: string, bytes: Buffer | string) {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    const tmp = path.join(this.dir, ulid() + '.part')
    await fs.writeFile(tmp, bytes, { mode: 0o600 })
    await fs.rename(tmp, path.join(this.dir, name))
  }

  async savedMedia(url: string) {
    const name = sha256(url)
    try {
      const meta = JSON.parse(await fs.readFile(path.join(this.dir, name + '.json'), 'utf8'))
      const data = await fs.readFile(path.join(this.dir, name))
      if (!meta.info || meta.hash !== sha256(data)) return null
      this.progress?.('继续处理已下载的音视频…')
      return { data, info: meta.info as DownloadInfo }
    } catch { return null }
  }

  async download(url: string, fetchBytes: () => Promise<Buffer>, info: DownloadInfo = { audioOnly: false }) {
    const saved = await this.savedMedia(url)
    if (saved) return saved.data
    const name = sha256(url)
    this.progress?.('正在下载音视频…')
    const buffer = await fetchBytes()
    if (!buffer.length) throw new Error('媒体下载为空，请刷新分享链接后重试')
    await this.write(name, buffer)
    await this.write(name + '.json', JSON.stringify({ hash: sha256(buffer), info }))
    return buffer
  }

  async transcribe(model: string, wav: Buffer, run: () => Promise<string>) {
    const name = sha256(model + ':' + sha256(wav)) + '.json'
    const saved = await fs.readFile(path.join(this.dir, name), 'utf8').catch(() => '')
    if (saved) {
      try {
        const record = JSON.parse(saved)
        if (typeof record.text === 'string' && record.hash === sha256(record.text)) return record.text as string
      } catch { /* incomplete cache, repeat this segment only */ }
    }
    const text = await run()
    await this.write(name, JSON.stringify({ text, hash: sha256(text) }))
    return text
  }

  async discardDownload(url: string) {
    const name = sha256(url)
    for (const suffix of ['.json', '']) await fs.unlink(path.join(this.dir, name + suffix)).catch(() => {})
  }

  async clear() {
    await fs.rm(this.dir, { recursive: true, force: true }).catch(() => {})
  }
}
