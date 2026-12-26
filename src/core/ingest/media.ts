import type { CaptureCheckpoint } from './checkpoint.js'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { generateText } from 'ai'

import { resolveModel, type AiRuntime } from '../ai/models.js'
import type { Block, ParsedDoc } from './types.js'
import { UnsupportedInputError } from './types.js'

const CHUNK_SECONDS = 120
const SAMPLE_RATE = 16000
const MAX_FRAMES = 12

/**
 * 把一段 ASR 文本按句子切开，并按字符数比例分配时间戳。
 * 短句自动合并到 ~20 字以上，单条 cue 不超过 60 字；块尾对齐 chunk 结束。
 */
export function splitTranscriptWithTime(
  text: string,
  startMs: number,
  endMs: number,
): Array<{ text: string; startMs: number; endMs: number }> {
  const trimmed = text.trim()
  if (!trimmed) return []
  const sentences: string[] = []
  let buf = ''
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!
    buf += ch
    const next = trimmed[i + 1]
    const isBreak =
      '。！？；'.includes(ch) ||
      (ch !== '.' && ['!', '?', ';'].includes(ch)) ||
      (ch === '.' && !(next !== undefined && /[0-9]/.test(next)))
    if (isBreak) {
      if (buf.trim()) sentences.push(buf.trim())
      buf = ''
    }
  }
  if (buf.trim()) sentences.push(buf.trim())

  const cues: string[] = []
  let acc = ''
  for (const s of sentences) {
    if (acc && (acc.length >= 10 || (acc + s).length > 60)) {
      cues.push(acc)
      acc = s
    } else {
      acc += s
    }
  }
  if (acc) cues.push(acc)

  const totalChars = cues.reduce((sum, c) => sum + c.length, 0) || 1
  const duration = endMs - startMs
  let cursor = startMs
  return cues.map((c, index) => {
    const span =
      index === cues.length - 1 ? endMs - cursor : Math.round((c.length / totalChars) * duration)
    const cue = { text: c, startMs: cursor, endMs: cursor + span }
    cursor += span
    return cue
  })
}

export interface AsrConfig {
  checkpoint?: CaptureCheckpoint
  apiKey: string
  baseUrl?: string
  model?: string
}

export interface VisualConfig {
  runtime: AiRuntime
  modelRef: string
  onProgress?: (message: string) => void
}

/**
 * 音视频：ffmpeg 抽音轨 → 16k 单声道 WAV → 分块 → 百炼 ASR。
 * 视频额外做画面理解：抽关键帧 → 视觉模型 → 按时间戳和语音合并。
 */
export async function parseMedia(
  filePath: string,
  asr?: AsrConfig,
  visual?: VisualConfig,
): Promise<ParsedDoc> {
  const ext = path.extname(filePath).toLowerCase()
  const isVideo = [
    '.mp4', '.mov', '.mkv', '.avi', '.flv', '.wmv', '.webm', '.m4v', '.mpg', '.mpeg', '.ts', '.3gp',
  ].includes(ext)

  if (!asr?.apiKey) {
    throw new UnsupportedInputError(
      '音视频需要语音转写。请在「设置 → 模型与服务」里添加一个阿里云百炼连接（或设置 ALIBABA_API_KEY）。',
    )
  }

  const ffmpeg = await resolveFfmpeg()
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-media-'))
  const wavPath = path.join(tempDir, 'audio.wav')

  try {
    await runFfmpeg(ffmpeg, [
      '-y', '-i', filePath, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'wav', wavPath,
    ])

    const buffer = await fs.readFile(wavPath)
    const wav = parseWav(buffer)
    const durationMs = Math.round((wav.dataSize / (SAMPLE_RATE * 2)) * 1000)

    const audioBlocks: Block[] = []
    const secondsTotal = durationMs / 1000
    for (let start = 0; start < secondsTotal; start += CHUNK_SECONDS) {
      const end = Math.min(start + CHUNK_SECONDS, secondsTotal)
      const slice = buffer.subarray(
        wav.dataOffset + start * SAMPLE_RATE * 2,
        wav.dataOffset + end * SAMPLE_RATE * 2,
      )
      const chunk = buildWav(slice, SAMPLE_RATE)
      const step = Math.floor(start / CHUNK_SECONDS) + 1
      const total = Math.ceil(secondsTotal / CHUNK_SECONDS)
      asr.checkpoint?.progress?.(`正在转写第 ${step} / ${total} 段…`)
      let text: string
      try {
        const run = () => transcribe(chunk, asr)
        text = asr.checkpoint
          ? await asr.checkpoint.transcribe(asr.model ?? 'qwen3-asr-flash', chunk, run)
          : await run()
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new UnsupportedInputError(`转写第 ${step} / ${total} 段失败，${reason}`)
      }
      if (!text.trim()) continue
      for (const cue of splitTranscriptWithTime(
        text,
        Math.round(start * 1000),
        Math.round(end * 1000),
      )) {
        audioBlocks.push({
          text: cue.text,
          modality: 'text',
          startMs: cue.startMs,
          endMs: cue.endMs,
        })
      }
    }

    let frameBlocks: Block[] = []
    if (isVideo && visual) {
      frameBlocks = await describeFrames(filePath, ffmpeg, durationMs, visual)
    }

    const blocks = [...audioBlocks, ...frameBlocks].sort(
      (a, b) => (a.startMs ?? 0) - (b.startMs ?? 0),
    )
    if (blocks.length === 0) throw new UnsupportedInputError('没有转写出任何内容')

    return {
      kind: isVideo ? 'video' : 'audio',
      title: path.basename(filePath, ext),
      trust: 0.65,
      blocks,
      meta: {
        filePath,
        durationMs,
        asr: asr.model ?? 'qwen3-asr-flash',
        visionModel: frameBlocks.length > 0 ? visual?.modelRef : undefined,
        frames: frameBlocks.length,
      },
      quality: 0.85,
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function describeFrames(
  input: string,
  ffmpeg: string,
  durationMs: number,
  visual: VisualConfig,
): Promise<Block[]> {
  const framesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-frames-'))
  try {
    const totalSeconds = Math.max(1, Math.round(durationMs / 1000))
    const interval = Math.max(2, Math.ceil(totalSeconds / MAX_FRAMES))

    await runFfmpeg(ffmpeg, [
      '-y', '-i', input,
      '-vf', `fps=1/${interval},scale=768:-2`,
      '-q:v', '3',
      path.join(framesDir, 'f_%03d.jpg'),
    ])

  const files = (await fs.readdir(framesDir))
    .filter((name) => name.endsWith('.jpg'))
    .sort()
    .slice(0, MAX_FRAMES)

  visual.onProgress?.(`画面理解使用 ${visual.modelRef}，抽 ${files.length} 帧（每 ${interval}s 一帧）`)

  const model = resolveModel(visual.modelRef, visual.runtime)
  const results: Array<Block | null> = new Array(files.length).fill(null)
  let cursor = 0
  let done = 0
  let failed = 0
  let stopped = false

  const worker = async () => {
    while (!stopped) {
      const index = cursor++
      if (index >= files.length) return
      const name = files[index]!
      const at = index * interval
      try {
        const image = await fs.readFile(path.join(framesDir, name))
        const result = await generateText({
          model,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: framePrompt(at) },
                { type: 'file', data: image, mediaType: 'image/jpeg' },
              ],
            },
          ],
          temperature: 0,
          maxOutputTokens: 500,
          reasoning: 'none',
        })
        const text = result.text.trim()
        if (text && !/^无[。.]?$/.test(text) && text.length >= 8) {
          results[index] = {
            text: `[画面 ${formatTime(at)}] ${text}`,
            modality: 'frame',
            startMs: at * 1000,
            endMs: (at + interval) * 1000,
            assetPath: path.join(framesDir, name),
          }
        }
        failed = 0
      } catch {
        failed++
        if (failed >= 3) {
          stopped = true
          visual.onProgress?.('画面理解多次失败，已保留语音转写')
        }
      } finally {
        done++
        if (!stopped) {
          visual.onProgress?.(
            `画面理解（${visual.modelRef}）${done}/${files.length} 帧…`,
          )
        }
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(3, files.length) }, () => worker()),
  )

  const blocks = results.filter((item): item is Block => item !== null)
  return blocks
  } finally {
    // assetPath 不入库，帧只是临时喂给视觉模型，用完即删
    await fs.rm(framesDir, { recursive: true, force: true }).catch(() => {})
  }
}

function framePrompt(seconds: number): string {
  return `这是视频第 ${formatTime(seconds)} 秒的画面截图。只提取有信息量的内容：
1. 画面上出现的文字（逐字抄写，不要概括）
2. 如果是图表 / 幻灯片 / 代码，写清标题、结构和关键结论
3. 如果是软件界面，说明正在进行的操作
如果画面没有可提取的信息，只回复"无"。不要臆测画面之外的内容。`
}

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

// Electron 可以读取 asar 内的虚拟文件，但 spawn 必须使用磁盘上的可执行文件。
export function ffmpegExecutable(candidate: string): string {
  return candidate.replace(/([\\/])app\.asar(?=[\\/]node_modules[\\/]ffmpeg-static[\\/])/, '$1app.asar.unpacked')
}

export async function checkFfmpeg(): Promise<void> {
  await runFfmpeg(await resolveFfmpeg(), ['-version'])
}

async function resolveFfmpeg(): Promise<string> {
  try {
    const loaded = (await import('ffmpeg-static')) as unknown as { default?: string } | string
    const candidate = typeof loaded === 'string' ? loaded : loaded.default
    if (candidate && typeof candidate === 'string') {
      const executable = ffmpegExecutable(candidate)
      await fs.access(executable, fs.constants.X_OK)
      return executable
    }
  } catch {
    /* fall through */
  }
  throw new UnsupportedInputError('缺少 ffmpeg，无法处理音视频（依赖安装可能失败）')
}

function runFfmpeg(ffmpeg: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let error = ''
    child.stderr.on('data', (chunk) => {
      error += String(chunk).slice(-2000)
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new UnsupportedInputError(`ffmpeg 处理失败：${error.slice(-200)}`))
    })
  })
}

function parseWav(buffer: Buffer): { dataOffset: number; dataSize: number } {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') throw new UnsupportedInputError('音频解码结果不是 WAV')
  let offset = 12
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (id === 'data') return { dataOffset: offset + 8, dataSize: Math.min(size, buffer.length - offset - 8) }
    offset += 8 + size + (size % 2)
  }
  throw new UnsupportedInputError('WAV 结构异常')
}

function buildWav(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

async function transcribe(wav: Buffer, asr: AsrConfig): Promise<string> {
  const base = (asr.baseUrl?.trim() || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, '')
  const model = asr.model ?? 'qwen3-asr-flash'
  const dataUri = `data:audio/wav;base64,${wav.toString('base64')}`

  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${asr.apiKey}` },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: dataUri } }] }],
      stream: false,
      asr_options: { enable_itn: true },
    }),
    signal: AbortSignal.timeout(180_000),
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new UnsupportedInputError(`语音转写失败：HTTP ${response.status} ${body.slice(0, 160)}`)
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>
    output?: { text?: string }
  }
  const content = data.choices?.[0]?.message?.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof (item as { text?: string }).text === 'string' ? (item as { text: string }).text : ''))
      .join('')
      .trim()
  }
  return String(data.output?.text ?? '').trim()
}
