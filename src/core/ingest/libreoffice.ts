import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const CANDIDATES = [
  'soffice',
  'libreoffice',
  '/Applications/LibreOffice.app/Contents/MacOS/soffice',
  '/usr/bin/soffice',
]

/** 用 LibreOffice headless 把旧格式转成新格式。没装就返回 null。 */
export async function convertWithLibreOffice(
  input: string,
  target: 'docx' | 'pptx' | 'xlsx',
): Promise<string | null> {
  const binary = await findBinary()
  if (!binary) return null

  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-lo-'))
  const args = ['--headless', '--convert-to', target, '--outdir', outDir, input]

  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn(binary, args, { stdio: 'ignore' })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve(false)
    }, 60_000)
    child.on('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve(code === 0)
    })
  })

  if (!ok) return null

  const base = path.basename(input, path.extname(input))
  const targetPath = path.join(outDir, `${base}.${target}`)
  return (await fs.stat(targetPath).catch(() => null)) ? targetPath : null
}

async function findBinary(): Promise<string | null> {
  for (const candidate of CANDIDATES) {
    if (candidate.includes('/')) {
      if (await fs.access(candidate).then(() => true).catch(() => false)) return candidate
      continue
    }
    const found = await new Promise<boolean>((resolve) => {
      const child = spawn('which', [candidate], { stdio: 'ignore' })
      child.on('error', () => resolve(false))
      child.on('exit', (code) => resolve(code === 0))
    })
    if (found) return candidate
  }
  return null
}
