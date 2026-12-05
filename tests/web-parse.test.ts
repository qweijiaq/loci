import { afterEach, describe, expect, it, vi } from 'vitest'

import { parseWeb } from '../src/core/ingest/web.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('parseWeb error semantics', () => {
  it('reports a network failure instead of a misleading "content too short"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('fetch failed'))),
    )
    await expect(parseWeb('https://example.com/post')).rejects.toThrow(/网络|无法访问/)
  })

  it('refuses oversized PDF downloads before buffering them', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({
            'content-type': 'application/pdf',
            'content-length': String(80 * 1024 * 1024),
          }),
          arrayBuffer: async () => new ArrayBuffer(8),
        } as unknown as Response),
      ),
    )
    await expect(parseWeb('https://example.com/big.pdf')).rejects.toThrow(/太大/)
  })
})
