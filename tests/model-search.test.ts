import { expect, it, vi } from 'vitest'
import { filterModels } from '../src/renderer/components/model-search.js'
import { listConnectionModels } from '../src/main/connectivity.js'

it('finds models near the end of a large live catalog', async () => {
  const data = Array.from({length: 550}, (_, i) => ({ id: 'model-' + i }))
  vi.stubGlobal('fetch', async () => Response.json({ data }))
  try {
    const result = await listConnectionModels({ name: 'bailian', provider: 'alibaba', apiKey: 'test', models: ['model-424'] })
    expect(result.source).toBe('live')
    expect(result.models).toContain('model-549')
    expect(result.models[424]).toBe('model-424')
  } finally { vi.unstubAllGlobals() }
})

it('matches partial IDs, Chinese provider names, separate keywords and punctuation variants', () => {
  const options = ['qwen3.8-flash-preview', 'qwen3.8-flash', 'qwen3-max'].map(label => ({
    label, group: 'A · 阿里云百炼', value: 'a:' + label,
  }))
  const custom = { label: '自定义 id…', value: '__custom__' }
  const list = [...options, custom]
  expect(filterModels(list, ' QWEN38 FLASH ')).toEqual([options[1], options[0]])
  expect(filterModels(list, '百炼 MaX')).toEqual([options[2]])
  expect(filterModels(list, 'a:qwen3-max')).toEqual([options[2]])
  expect(filterModels(list, '不存在')).toEqual([])
  expect(filterModels(list, ' ')).toEqual(list)
})
