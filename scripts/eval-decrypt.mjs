// 一次性评测辅助：在 Electron 里解密真实 Key，写到 .tmp/eval-home/keys.json 后退出。
import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

app.setName('Knowledge Graph')
app.disableHardwareAcceleration()

app.whenReady().then(() => {
  const home = path.resolve('.tmp/eval-home')
  const settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'))
  const out = {}
  for (const c of settings.connections ?? []) {
    let plain = ''
    try {
      plain = safeStorage.decryptString(Buffer.from(c.apiKeyEnc, 'base64'))
    } catch {
      plain = Buffer.from(c.apiKeyEnc, 'base64').toString('utf8')
    }
    out[c.name] = { provider: c.provider, baseUrl: c.baseUrl ?? '', apiKey: plain, models: c.models ?? [] }
  }
  out.fastModel = settings.fastModel
  out.strongModel = settings.strongModel
  fs.writeFileSync(path.join(home, 'keys.json'), JSON.stringify(out, null, 2))
  process.stdout.write(`decrypted ${Object.keys(out).length - 2} connections\n`)
  app.exit(0)
})
