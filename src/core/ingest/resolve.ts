import fs from 'node:fs/promises'
import path from 'node:path'
import type { Dirent } from 'node:fs'

import type { IngestInput } from '../../shared/protocol.js'
import { kgHome } from '../util/paths.js'
import { shortId } from '../util/id.js'
import { parseEpub, parseMobi } from './ebook.js'
import { parseEmail } from './email.js'
import type { AsrConfig, VisualConfig } from './media.js'
import { isCodeFile, parseCodeFile } from './code.js'
import { parseHtmlFile, parseMhtml, parseRtf, parseTex } from './markup.js'
import { parseNotebook } from './notebook.js'
import { parseDocx, parseLegacyDoc, parsePptx, parseSpreadsheet } from './office.js'
import { convertWithLibreOffice } from './libreoffice.js'
import { parsePdf } from './pdf.js'
import { parseSubtitle } from './subtitle.js'
import { parseInlineText, parseTextFile, supportedTextExt } from './text.js'
import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'
import { parseWeb } from './web.js'

export interface ResolvedDoc {
  doc: ParsedDoc
  uri: string
}

export interface ResolveContext {
  demoMode?: boolean
  fetchHtml?: (url: string) => Promise<string>
  fetchVideo?: typeof fetch
  fetchMedia?: (url: string, referer?: string) => Promise<Buffer>
  asr?: AsrConfig
  visual?: VisualConfig
  onFailure?: (uri: string, message: string) => void
  maxFiles?: number
}

const PLAN_LABEL: Record<string, string> = {
  '.msg': 'Outlook 邮件',
  '.mobi': 'MOBI',
  '.azw3': 'AZW3',
  '.djvu': 'DJVU',
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tiff', '.tif', '.gif', '.heic', '.heif', '.avif'])
const AUDIO_EXT = new Set(['.mp3', '.wav', '.flac', '.aac', '.m4a', '.ogg', '.opus', '.wma', '.amr', '.aiff', '.ape'])
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.avi', '.flv', '.wmv', '.webm', '.m4v', '.mpg', '.mpeg', '.ts', '.3gp'])

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.nuxt', 'target', 'vendor', '.venv', 'venv', '__pycache__', '.idea', '.vscode'])

export async function resolveInputs(
  input: IngestInput,
  ctx: ResolveContext = {},
): Promise<ResolvedDoc[]> {
  switch (input.kind) {
    case 'text':
      return [{ doc: parseInlineText(input.text, input.title), uri: 'paste://inline' }]
    case 'url':
      return [{ doc: await parseUrl(input.url, ctx), uri: input.url }]
    case 'file':
      return resolvePath(input.path, ctx)
    case 'paths':
      return resolveMany(input.paths, ctx)
    case 'folder':
      return resolvePath(input.path, ctx)
  }
}

async function parseUrl(url: string, ctx: ResolveContext): Promise<ParsedDoc> {
  const { isVideoUrl, parseVideoUrl } = await import('./video-link.js')
  if (isVideoUrl(url)) {
    return parseVideoUrl(url, {
      fetchHtml: ctx.fetchHtml,
      fetchVideo: ctx.fetchVideo,
      fetchMedia: ctx.fetchMedia,
      demoMode: ctx.demoMode,
      asr: ctx.asr,
    })
  }
  return parseWeb(url, { fetchHtml: ctx.fetchHtml })
}

async function resolveMany(paths: string[], ctx: ResolveContext): Promise<ResolvedDoc[]> {
  const out: ResolvedDoc[] = []
  for (const item of paths) {
    try {
      out.push(...(await resolvePath(item, ctx)))
    } catch (error) {
      if (!ctx.onFailure) throw error
      ctx.onFailure(item, error instanceof Error ? error.message : String(error))
    }
  }
  return out
}

async function resolvePath(filePath: string, ctx: ResolveContext): Promise<ResolvedDoc[]> {
  const stat = await fs.stat(filePath).catch(() => null)
  if (!stat) throw new UnsupportedInputError(`文件不存在：${filePath}`)

  if (stat.isDirectory()) {
    const files = await scanDirectory(filePath, ctx.maxFiles ?? 200)
    if (files.length === 0) throw new UnsupportedInputError('这个文件夹里没有可导入的文件')
    const out: ResolvedDoc[] = []
    for (const file of files) {
      try {
        out.push(...(await resolvePath(file, ctx)))
      } catch (error) {
        ctx.onFailure?.(file, error instanceof Error ? error.message : String(error))
      }
    }
    if (!ctx.onFailure && out.length === 0) throw new UnsupportedInputError('文件夹里的文件都无法解析')
    return out
  }

  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.zip') return expandZip(filePath, ctx)

  return [{ doc: await parseFile(filePath, ext, ctx), uri: filePath }]
}

async function parseFile(filePath: string, ext: string, ctx: ResolveContext = {}): Promise<ParsedDoc> {
  if (ext === '.pdf') return parsePdf(filePath)
  if (supportedTextExt(ext)) return parseTextFile(filePath)
  if (ext === '.docx') return parseDocx(filePath)
  if (ext === '.doc') return parseLegacyDoc(filePath)
  if (ext === '.pptx') return parsePptx(filePath)
  if (ext === '.xlsx' || ext === '.csv' || ext === '.tsv') {
    return parseSpreadsheet(filePath)
  }
  if (ext === '.xls') {
    const converted = await convertWithLibreOffice(filePath, 'xlsx')
    if (converted) return parseSpreadsheet(converted)
    throw new UnsupportedInputError('旧版 .xls 需要 LibreOffice 转换。装一个 LibreOffice，或者另存为 .xlsx。')
  }
  if (ext === '.ppt') {
    const converted = await convertWithLibreOffice(filePath, 'pptx')
    if (converted) return parsePptx(converted)
    throw new UnsupportedInputError('旧版 .ppt 需要 LibreOffice 转换。装一个 LibreOffice，或者另存为 .pptx。')
  }
  if (ext === '.epub') return parseEpub(filePath)
  if (ext === '.mobi' || ext === '.azw3') return parseMobi(filePath)
  if (ext === '.html' || ext === '.htm' || ext === '.xhtml') return parseHtmlFile(filePath)
  if (ext === '.mhtml' || ext === '.mht') return parseMhtml(filePath)
  if (ext === '.rtf') return parseRtf(filePath)
  if (ext === '.tex' || ext === '.latex') return parseTex(filePath)
  if (ext === '.srt' || ext === '.vtt' || ext === '.ass' || ext === '.ssa') {
    return parseSubtitle(filePath)
  }
  if (ext === '.ipynb') return parseNotebook(filePath)
  if (ext === '.eml') return parseEmail(filePath)
  if (isCodeFile(filePath)) return parseCodeFile(filePath)
  if (IMAGE_EXT.has(ext)) {
    const mod = await import('./image.js')
    return mod.parseImage(filePath, ctx.visual)
  }
  if (AUDIO_EXT.has(ext) || VIDEO_EXT.has(ext)) {
    if (ctx.demoMode) throw new UnsupportedInputError('演示模式不调用语音转写。请关闭演示模式后重试，或直接导入字幕文件。')
    const mod = await import('./media.js')
    return mod.parseMedia(filePath, ctx.asr, ctx.visual)
  }

  const label = PLAN_LABEL[ext]
  if (label) {
    throw new UnsupportedInputError(
      `${label} 暂不支持。${ext === '.mobi' || ext === '.azw3' ? '建议先转成 EPUB。' : '建议另存为新格式，或安装 LibreOffice 后重试。'}`,
    )
  }
  throw new UnsupportedInputError(`不认识的格式：${ext || '(无扩展名)'}`)
}

async function scanDirectory(root: string, limit: number): Promise<string[]> {
  const files: string[] = []
  const walk = async (dir: string) => {
    if (files.length >= limit) return
    let entries: Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= limit) return
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await walk(full)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (isSupportedExtension(ext)) files.push(full)
      }
    }
  }
  await walk(root)
  return files
}

function isSupportedExtension(ext: string): boolean {
  if (supportedTextExt(ext)) return true
  if (ext === '.zip') return false
  return (
    ['.pdf', '.docx', '.doc', '.mhtml', '.mht', '.pptx', '.xlsx', '.xls', '.csv', '.tsv', '.epub', '.html', '.htm',
      '.xhtml', '.rtf', '.tex', '.latex', '.srt', '.vtt', '.ass', '.ssa', '.ipynb', '.eml']
      .includes(ext) ||
    IMAGE_EXT.has(ext) ||
    AUDIO_EXT.has(ext) ||
    VIDEO_EXT.has(ext) ||
    isCodeFile(`file${ext}`)
  )
}

async function expandZip(filePath: string, ctx: ResolveContext): Promise<ResolvedDoc[]> {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(await fs.readFile(filePath))
  const targetRoot = path.join(kgHome(), 'imports', shortId(10))
  await fs.mkdir(targetRoot, { recursive: true })

  const entries = Object.values(zip.files).filter((entry) => !entry.dir)
  const out: ResolvedDoc[] = []
  let count = 0

  for (const entry of entries) {
    if (count >= (ctx.maxFiles ?? 200)) break
    const name = entry.name
    if (name.includes('..') || path.isAbsolute(name)) continue
    const ext = path.extname(name).toLowerCase()
    if (!isSupportedExtension(ext)) continue

    const buffer = await entry.async('nodebuffer')
    const target = path.join(targetRoot, name)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, buffer)
    count++

    try {
      out.push({ doc: await parseFile(target, ext, ctx), uri: `${filePath}#${name}` })
    } catch (error) {
      ctx.onFailure?.(target, error instanceof Error ? error.message : String(error))
    }
  }

  if ((!count || !ctx.onFailure) && out.length === 0) throw new UnsupportedInputError('压缩包里没有可导入的文件')
  return out
}

export function detectKindFromPath(filePath: string): string {
  return path.extname(filePath).toLowerCase()
}

