import fs from 'node:fs/promises'
import path from 'node:path'

import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

export const CODE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte',
  '.py', '.go', '.rs', '.java', '.kt', '.kts', '.scala', '.rb', '.php',
  '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.swift', '.m', '.mm',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.sql', '.lua', '.r',
  '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.env',
  '.xml', '.gradle', '.dockerfile', '.makefile',
])

export const CODE_FILENAMES = new Set([
  'dockerfile', 'makefile', 'rakefile', 'gemfile', 'procfile',
])

export function isCodeFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase()
  if (CODE_EXTENSIONS.has(ext)) return true
  return CODE_FILENAMES.has(path.basename(filePath).toLowerCase())
}

export async function parseCodeFile(filePath: string): Promise<ParsedDoc> {
  const stat = await fs.stat(filePath)
  if (stat.size > 2 * 1024 * 1024) {
    throw new UnsupportedInputError('代码文件超过 2MB，建议只导入相关目录')
  }
  const buffer = await fs.readFile(filePath)
  if (looksBinary(buffer)) {
    throw new UnsupportedInputError('这看起来是二进制文件，无法按文本解析')
  }
  const text = buffer.toString('utf8')
  if (!text.trim()) throw new UnsupportedInputError('文件是空的')

  const language = path.extname(filePath).replace(/^\./, '') || 'text'
  const name = path.basename(filePath)

  return {
    kind: 'repo',
    title: name,
    trust: 0.75,
    blocks: [
      {
        text: `# ${name}\n\n\`\`\`${language}\n${text}\n\`\`\``,
        modality: 'code',
        sectionPath: [name],
      },
    ],
    meta: { filePath, language, bytes: stat.size },
    quality: 1,
  }
}

function looksBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(8000, buffer.length))
  for (const byte of sample) if (byte === 0) return true
  return false
}
