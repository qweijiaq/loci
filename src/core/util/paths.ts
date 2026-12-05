import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function kgHome(): string {
  const env = process.env.KG_HOME?.trim()
  if (env) return env
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Knowledge Graph')
  }
  return path.join(os.homedir(), '.knowledge-graph')
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function dbPath(): string {
  return path.join(ensureDir(kgHome()), 'kg.db')
}

export function rawDir(): string {
  return ensureDir(path.join(kgHome(), 'raw'))
}

export function settingsPath(): string {
  return path.join(ensureDir(kgHome()), 'settings.json')
}

export function logPath(): string {
  return path.join(ensureDir(path.join(kgHome(), 'logs')), 'kg.log')
}

/** 在多个候选路径里找 db/schema.sql。 */
export function findSchemaFile(name: string): string | null {
  // ESM（tsx / vitest）下没有 __dirname；CJS 打包后（Electron）有
  const dir = typeof __dirname === 'string' ? __dirname : process.cwd()
  const candidates = [
    path.join(process.cwd(), 'db', name),
    path.join(process.cwd(), '..', 'db', name),
    path.join(dir, '..', '..', 'db', name),
    path.join(dir, '..', '..', '..', 'db', name),
    process.resourcesPath ? path.join(process.resourcesPath, 'db', name) : '',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}
