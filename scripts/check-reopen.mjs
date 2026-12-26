import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import electron from 'electron'

const tmp = mkdtempSync(join(tmpdir(), 'loci-reopen-'))
try {
  const result = spawnSync(electron, ['--user-data-dir='+join(tmp,'profile'), '--use-mock-keychain',
    '--no-first-run','--no-default-browser-check','scripts/check-reopen.cjs'], {
    encoding:'utf8', timeout:75000, killSignal:'SIGKILL',
    env:{ ...process.env, TEST_LOCI_MAIN:process.argv[2] ? resolve(process.argv[2],'Contents/Resources/app.asar/dist/main/index.cjs') : '', KG_HOME:join(tmp,'library'), KG_NO_FOCUS:'1' },
  })
  console.log(result.stdout)
  if (result.error) throw result.error
  if (result.status !== 0 || !result.stdout.split('\n').includes('REOPEN_OK')) {
    console.error(result.stderr.slice(-2000))
    process.exitCode = 1
  }
} finally { rmSync(tmp,{recursive:true,force:true,maxRetries:3}) }
