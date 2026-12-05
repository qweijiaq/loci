import fs from 'node:fs/promises'
import path from 'node:path'

import { generateText } from 'ai'

import { resolveModel } from '../ai/models.js'
import type { VisualConfig } from './media.js'
import type { ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

interface OcrWorker {
  recognize: (image: string) => Promise<{ data: { text?: string; confidence?: number } }>
}

let workerPromise: Promise<OcrWorker> | null = null

async function getWorker(): Promise<OcrWorker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const loaded = (await import('tesseract.js')) as unknown as {
        createWorker?: (langs: string[]) => Promise<OcrWorker>
        default?: { createWorker: (langs: string[]) => Promise<OcrWorker> }
      }
      const createWorker = loaded.createWorker ?? loaded.default?.createWorker
      if (!createWorker) throw new UnsupportedInputError('OCR 引擎加载失败')
      return createWorker(['chi_sim', 'eng'])
    })().catch((error) => {
      workerPromise = null
      throw new UnsupportedInputError(
        `OCR 初始化失败（首次使用需要联网下载识别模型）：${error instanceof Error ? error.message : String(error)}`,
      )
    })
  }
  return workerPromise
}

export async function parseImage(filePath: string, visual?: VisualConfig): Promise<ParsedDoc> {
  // 优先用视觉模型：不用下载模型，能读图表和界面
  if (visual) {
    try {
      const model = resolveModel(visual.modelRef, visual.runtime)
      const image = await fs.readFile(filePath)
      const result = await generateText({
        model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: imagePrompt() },
              { type: 'file', data: image, mediaType: mediaTypeOf(filePath) },
            ],
          },
        ],
        temperature: 0,
        maxOutputTokens: 800,
        reasoning: 'none',
      })
      const text = result.text.trim()
      if (text.length >= 5 && !/^无[。.]?$/.test(text)) {
        return {
          kind: 'image',
          title: path.basename(filePath, path.extname(filePath)),
          trust: 0.6,
          blocks: [{ text, modality: 'image', assetPath: filePath }],
          meta: { filePath, visionModel: visual.modelRef },
          quality: 0.85,
        }
      }
    } catch (error) {
      if (process.env.KG_OCR !== '1') {
        throw new UnsupportedInputError(
          `图片理解失败：${error instanceof Error ? error.message.slice(0, 140) : String(error)}`,
        )
      }
    }
  }

  if (process.env.KG_OCR !== '1') {
    throw new UnsupportedInputError(
      '没有可用的视觉模型，OCR 也默认关闭。请在设置里配一个视觉模型（如百炼的 qwen3-vl-flash），或设置 KG_OCR=1 启用本地 OCR。',
    )
  }

  const worker = await getWorker()
  const result = await worker.recognize(filePath)
  const text = (result.data.text ?? '').trim()
  if (text.length < 5) {
    throw new UnsupportedInputError('图片里没有识别到文字。纯图表/照片需要视觉模型。')
  }

  const confidence = result.data.confidence ?? 0
  return {
    kind: 'image',
    title: path.basename(filePath, path.extname(filePath)),
    trust: 0.55,
    blocks: [{ text, modality: 'image', assetPath: filePath }],
    meta: { filePath, ocr: true, confidence },
    quality: confidence >= 60 ? 0.9 : confidence >= 40 ? 0.6 : 0.35,
  }
}

function mediaTypeOf(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.bmp') return 'image/bmp'
  if (ext === '.tif' || ext === '.tiff') return 'image/tiff'
  if (ext === '.heic' || ext === '.heif') return 'image/heic'
  if (ext === '.avif') return 'image/avif'
  return 'image/png'
}

function imagePrompt(): string {
  return `提取这张图片里的信息：
1. 全部可见文字（逐字抄写，不要概括）
2. 如果是图表 / 幻灯片 / 代码 / 界面，说明标题、结构、关键结论或正在进行的操作
没有可提取的信息就只回复"无"。不要臆测图片之外的内容。`
}
