import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

function kill(pattern) {
  try {
    execFileSync('pkill', ['-f', pattern], { stdio: 'ignore' })
  } catch {
    /* 没有匹配进程就忽略 */
  }
}

// 先停掉旧的 watcher 和 Electron
kill('scripts/dev-watch.mjs')
kill('scripts/esbuild-watch.mjs')
kill('knowledge-graph/node_modules/.bin/vite')
kill('knowledge-graph/node_modules/electron')

await new Promise((resolve) => setTimeout(resolve, 800))

const logPath = path.join(root, '.dev.log')
const log = fs.openSync(logPath, 'a')
const child = spawn('npm', ['run', 'dev:watch'], {
  cwd: root,
  detached: true,
  stdio: ['ignore', log, log],
})
child.unref()

process.stdout.write(`restarted dev watcher (pid ${child.pid}), log: ${logPath}\n`)
