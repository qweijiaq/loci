import type { Modality, SourceKind } from '../../shared/models.js'

export interface Block {
  text: string
  modality: Modality
  page?: number
  startMs?: number
  endMs?: number
  sectionPath?: string[]
  assetPath?: string
  assetDesc?: string
}

export interface ParsedDoc {
  cleanup?: () => Promise<void>
  kind: SourceKind
  title: string
  author?: string
  publishedAt?: number
  trust: number
  blocks: Block[]
  meta: Record<string, unknown>
  /** 解析置信度：低于 0.4 视为 low_quality，不进入抽取 */
  quality: number
}

export function documentText(doc: ParsedDoc): string {
  return doc.blocks.map((block) => block.text).join('\n\n')
}

export class UnsupportedInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsupportedInputError'
  }
}
