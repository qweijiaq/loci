import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const bin = (name) => path.join(root, 'node_modules', '.bin', name)

const children = []
let electron = null
let timer = null
let shuttingDown = false
let readyAt = Date.now() + 2500

function spawnChild(command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    stdio: 'inherit',
    cwd: root,
    env: { ...process.env, ...extraEnv },
  })
  children.push(child)
  child.on('exit', (code) => {
    if (!shuttingDown && typeof code === 'number' && code !== 0) {
      console.error(`[dev] ${path.basename(command)} exited with ${code}`)
    }
  })
  return child
}

function assetsReady() {
  return (
    fs.existsSync(path.join(root, 'dist/main/index.cjs')) &&
    fs.existsSync(path.join(root, 'dist/renderer/index.html'))
  )
}

function startElectron() {
  if (electron) {
    try {
      electron.kill('SIGTERM')
    } catch {
      /* ignore */
    }
  }
  electron = null

  if (!assetsReady()) {
    schedule('waiting for assets', 500)
    return
  }

  electron = spawnChild(bin('electron'), ['dist/main/index.cjs'], {
    // 开发时重启不要抢焦点，否则会打断用户正在做的事
    KG_NO_FOCUS: '1',
  })
  console.log(`[dev] electron started (pid ${electron.pid})`)
}

/**
 * 一次改动会触发多个构建事件（main + renderer + 多个产物文件）。
 * 等到完全安静下来再重启，避免一批改动重启好几次。
 */
const RESTART_DELAY = Number(process.env.KG_RESTART_DELAY ?? 2500)

let deferredLogged = false

/** macOS：判断当前前台应用是不是我们自己。 */
function ourAppIsFrontmost() {
  if (process.platform !== 'darwin') return false
  if (process.env.KG_RESTART_FORCE === '1') return false
  try {
    const front = execFileSync('lsappinfo', ['front'], { encoding: 'utf8' }).trim()
    if (!front) return false
    const info = execFileSync('lsappinfo', ['info', '-only', 'pid', front], { encoding: 'utf8' })
    const match = /"pid"=(\d+)/.exec(info)
    if (!match) return false
    const command = execFileSync('ps', ['-p', match[1], '-o', 'command='], { encoding: 'utf8' })
    return command.includes('knowledge-graph')
  } catch {
    return false
  }
}

function schedule(reason, delay = RESTART_DELAY) {
  if (shuttingDown || Date.now() < readyAt) return
  clearTimeout(timer)
  timer = setTimeout(() => {
    // 用户正在用这个应用时绝不重启：等他们切走再更新
    if (ourAppIsFrontmost()) {
      if (!deferredLogged) {
        console.log('[dev] 应用正在前台使用，推迟重启（切走后自动更新）')
        deferredLogged = true
      }
      schedule('deferred', 2500)
      return
    }
    deferredLogged = false
    console.log(`[dev] restart: ${reason}`)
    startElectron()
  }, delay)
}

function shutdown() {
  shuttingDown = true
  clearTimeout(timer)
  clearInterval(boot)
  if (electron) {
    try {
      electron.kill('SIGTERM')
    } catch {
      /* ignore */
    }
  }
  for (const child of children) {
    try {
      child.kill('SIGTERM')
    } catch {
      /* ignore */
    }
  }
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

spawnChild(process.execPath, ['scripts/esbuild-watch.mjs'])
spawnChild(bin('vite'), ['build', '--watch'])

for (const dir of ['dist/main', 'dist/renderer']) {
  fs.mkdirSync(path.join(root, dir), { recursive: true })
  fs.watch(path.join(root, dir), { recursive: true }, (_event, filename) => {
    const name = filename ? String(filename) : ''
    if (!name || name.startsWith('.')) return
    schedule(name)
  })
}

const boot = setInterval(() => {
  if (assetsReady()) {
    clearInterval(boot)
    readyAt = Date.now() + 600
    setTimeout(startElectron, 300)
  }
}, 200)

console.log('[dev] watching source; electron will restart after each build')
