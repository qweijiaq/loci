import { describe, expect, it } from 'vitest'

import { isQuotaError, pickVisionModel, textFallbackRefs } from '../src/core/ai/models.js'

const runtime = {
  connections: [
    { name: 'opencode-go', provider: 'opencode-go', apiKey: 'x' },
    { name: 'my-api', provider: 'alibaba', apiKey: 'y' },
  ],
}

describe('model routing', () => {
  it('treats 429 / quota / balance as quota errors', () => {
    expect(isQuotaError({ statusCode: 429 })).toBe(true)
    expect(isQuotaError({ statusCode: 402 })).toBe(true)
    expect(isQuotaError(new Error('insufficient balance'))).toBe(true)
    expect(isQuotaError(new Error('额度不足'))).toBe(true)
    expect(isQuotaError(new Error('invalid model'))).toBe(false)
  })

  it('falls back to Bailian when the primary is OpenCode Go', () => {
    const refs = textFallbackRefs(runtime, 'opencode-go:deepseek-v4.1-flash')
    expect(refs).toContain('my-api:qwen3.8-flash')
  })

  it('picks Bailian vision first', () => {
    expect(pickVisionModel(runtime)).toBe('my-api:qwen3-vl-flash')
  })

  it('uses Gemini when only OpenCode Go is available', () => {
    expect(
      pickVisionModel({
        connections: [{ name: 'opencode-go', provider: 'opencode-go', apiKey: 'x' }],
      }),
    ).toBe('opencode-go:gemini-4-argon')
  })

  it('returns null when no vision model is available', () => {
    expect(
      pickVisionModel({ connections: [{ name: 'x', provider: 'deepseek', apiKey: 'x' }] }),
    ).toBeNull()
  })
})
