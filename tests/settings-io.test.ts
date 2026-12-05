import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let home: string
let previousHome: string | undefined

// settings.ts 只依赖 electron 的 safeStorage，用透传实现模拟“加密不可用”场景
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8'),
  },
}))

async function freshSettings() {
  vi.resetModules()
  return await import('../src/main/settings.js')
}

beforeEach(async () => {
  previousHome = process.env.KG_HOME
  home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kg-settings-'))
  process.env.KG_HOME = home
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.KG_HOME
  else process.env.KG_HOME = previousHome
  await fs.promises.rm(home, { recursive: true, force: true })
})

describe('settings persistence', () => {
  it('writes atomically and keeps a .bak copy of the previous version', async () => {
    const mod = await freshSettings()
    const { settingsPath } = await import('../src/core/util/paths.js')

    const first = mod.readSettings()
    mod.writeSettings(first)
    const second = { ...mod.readSettings(), theme: 'light' as const }
    mod.writeSettings(second)

    expect(fs.existsSync(settingsPath())).toBe(true)
    expect(fs.existsSync(`${settingsPath()}.bak`)).toBe(true)
    expect(fs.readdirSync(path.dirname(settingsPath())).filter((n) => n.endsWith('.tmp'))).toEqual(
      [],
    )

    vi.resetModules()
    const reloaded = await freshSettings()
    expect(reloaded.readSettings().theme).toBe('light')
  })

  it('recovers connections from the backup file when the main settings file is corrupt', async () => {
    const mod = await freshSettings()
    const { settingsPath } = await import('../src/core/util/paths.js')

    const base = mod.readSettings()
    base.connections.push({
      id: 'conn-1',
      name: 'my-provider',
      provider: 'deepseek',
      baseUrl: '',
      apiKeyEnc: mod.encryptKey('sk-super-secret'),
      models: [],
      enabled: true,
    })
    mod.writeSettings(base)
    // 第二次写入生成 .bak（包含连接信息），然后把主文件写坏
    mod.writeSettings({ ...mod.readSettings(), theme: 'dark' })
    fs.writeFileSync(settingsPath(), '{"version": 2, "connect', 'utf8')

    const restored = await freshSettings()
    const settings = restored.readSettings()
    expect(settings.connections.map((c) => c.name)).toContain('my-provider')
    expect(restored.decryptKey(settings.connections[0]!.apiKeyEnc)).toBe('sk-super-secret')
  })
})
