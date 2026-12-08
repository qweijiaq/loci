import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const LEGACY_HOME_NAMES = ['Knowledge Graph', '.knowledge-graph']
// 只搬我们自己的数据，不动旧 Chromium 缓存 / 登录态，避免污染新目录。
const MIGRATE_ENTRIES = [
  'kg.db',
  'kg.db-wal',
  'kg.db-shm',
  'settings.json',
  'settings.json.bak',
  'raw',
  'logs',
  // Electron 的 userData 与数据目录同名同路径：一并搬走界面状态（onboarding、主题、草稿）
  'Local Storage',
  'Session Storage',
  'IndexedDB',
]
let migrateChecked = false

/** 首次以 Loci 启动时，把旧版数据搬过来，避免用户丢库。 */
function migrateLegacyHome(target: string, legacy: string): void {
  if (migrateChecked) return
  migrateChecked = true
  if (fs.existsSync(path.join(target, 'kg.db'))) return
  if (!fs.existsSync(path.join(legacy, 'kg.db'))) return
  fs.mkdirSync(target, { recursive: true })
  for (const entry of MIGRATE_ENTRIES) {
    const from = path.join(legacy, entry)
    const to = path.join(target, entry)
    if (!fs.existsSync(from) || fs.existsSync(to)) continue
    try {
      fs.cpSync(from, to, { recursive: true, errorOnExist: false, force: false })
    } catch {
      // 单项失败不影响其他数据
    }
  }
}

export function kgHome(): string {
  const env = process.env.KG_HOME?.trim()
  if (env) return env
  if (process.platform === 'darwin') {
    const target = path.join(os.homedir(), 'Library', 'Application Support', 'Loci')
    migrateLegacyHome(
      target,
      path.join(os.homedir(), 'Library', 'Application Support', LEGACY_HOME_NAMES[0]!),
    )
    return target
  }
  const target = path.join(os.homedir(), '.loci')
  migrateLegacyHome(target, path.join(os.homedir(), LEGACY_HOME_NAMES[1]!))
  return target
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
