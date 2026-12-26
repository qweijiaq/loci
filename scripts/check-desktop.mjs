// Exercise the built renderer and real IPC in a fresh local library.
import { mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import electron from 'electron'

const dir = mkdtempSync(join(tmpdir(), 'loci-ui-'))
const executable = process.argv[2]
try {
  const args = ['--user-data-dir=' + join(dir, 'profile'), '--use-mock-keychain', '--no-first-run', '--no-default-browser-check']
  if (!executable) args.push('dist/main/index.cjs')
  const run = spawnSync(executable || electron, [...args, '--ui-smoke'], {
    env: { ...process.env, KG_HOME: join(dir, 'library') },
    encoding: 'utf8',
    timeout: 180000,
    killSignal: 'SIGKILL',
  })
  if (run.error) throw run.error
  const result = run.stdout.split('\n').find((s) => s.startsWith('UI_SMOKE_RESULT '))
  if (!result || run.status !== 0) throw new Error(run.stderr.slice(-1000) || '应用未返回验收结果')
  const report = JSON.parse(result.slice('UI_SMOKE_RESULT '.length))
  console.log(JSON.stringify(report, null, 2))
  if (!report.ok || report.consoleErrors.length) process.exitCode = 1
} finally {
  rmSync(dir, { force: true, recursive: true, maxRetries: 3 })
}
