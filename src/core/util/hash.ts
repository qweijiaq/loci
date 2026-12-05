import { createHash } from 'node:crypto'

export function sha256(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

export function shortHash(input: string | Uint8Array, len = 16): string {
  return sha256(input).slice(0, len)
}

/** claim 去重统一用这个规范化：忽略大小写与空白差异。 */
export function normalizeClaimText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '')
}

export function claimFingerprint(text: string): string {
  return sha256(normalizeClaimText(text))
}
