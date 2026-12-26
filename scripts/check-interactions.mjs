// Run only against a disposable library and Chromium profile. Build the renderer first.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import electron from 'electron'
import { options } from './esbuild-options.mjs'

mkdirSync('.tmp', { recursive: true })
const sandbox = mkdtempSync(resolve('.tmp/loci-interactions-'))
try {
  await build({ ...options, entryPoints: { check: 'scripts/interaction-smoke.ts' }, outdir: sandbox })
  const run = spawnSync(electron, [
    '--use-mock-keychain', '--no-first-run', '--no-default-browser-check',
    '--user-data-dir=' + join(sandbox, 'profile'), join(sandbox, 'check.cjs'),
  ], {
    env: { ...process.env, KG_HOME: join(sandbox, 'library') },
    timeout: 300000, stdio: 'inherit', killSignal: 'SIGKILL',
  })
  if (run.error) throw run.error
  process.exitCode = run.status ?? 1
} finally {
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 4 })
}
