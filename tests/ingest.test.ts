import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { parseCodeFile } from '../src/core/ingest/code.js'
import { htmlToMarkdown } from '../src/core/ingest/markdown.js'
import { resolveInputs } from '../src/core/ingest/resolve.js'
import { parseSubtitle } from '../src/core/ingest/subtitle.js'

async function tempFile(name: string, content: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-test-'))
  const file = path.join(dir, name)
  await fs.writeFile(file, content, 'utf8')
  return file
}

it('演示模式在读取音轨之前提示用户导入字幕', async () => {
  const file = await tempFile('demo.wav', 'only a fixture')
  try {
    await expect(resolveInputs({ kind: 'file', path: file }, { demoMode: true })).rejects.toThrow(/演示模式.*字幕/)
  } finally { await fs.rm(path.dirname(file), { recursive: true, force: true }) }
})

describe('htmlToMarkdown', () => {
  it('keeps headings and lists', () => {
    const md = htmlToMarkdown('<h2>标题</h2><p>正文</p><ul><li>一</li><li>二</li></ul>')
    expect(md).toContain('## 标题')
    expect(md).toContain('正文')
    expect(md).toContain('- 一')
    expect(md).toContain('- 二')
  })

  it('decodes entities', () => {
    expect(htmlToMarkdown('<p>a &amp; b &lt;c&gt;</p>')).toBe('a & b <c>')
  })
})

describe('parseSubtitle', () => {
  it('parses srt cues and keeps timestamps', async () => {
    const file = await tempFile(
      'demo.srt',
      `1
00:00:01,000 --> 00:00:04,000
自注意力机制没有顺序概念。

2
00:00:04,500 --> 00:00:07,000
所以需要位置编码。
`,
    )
    const doc = await parseSubtitle(file)
    expect(doc.blocks).toHaveLength(1)
    expect(doc.blocks[0]?.startMs).toBe(1000)
    expect(doc.blocks[0]?.endMs).toBe(7000)
    expect(doc.blocks[0]?.text).toContain('位置编码')
  })
})

describe('parseCodeFile', () => {
  it('wraps source in a fenced block', async () => {
    const file = await tempFile('sample.ts', 'export const x = 1\n')
    const doc = await parseCodeFile(file)
    expect(doc.kind).toBe('repo')
    expect(doc.blocks[0]?.modality).toBe('code')
    expect(doc.blocks[0]?.text).toContain('```ts')
    expect(doc.blocks[0]?.text).toContain('export const x = 1')
  })

  it('rejects binary files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kg-test-'))
    const file = path.join(dir, 'bin.ts')
    await fs.writeFile(file, Buffer.from([0, 1, 2, 3]))
    await expect(parseCodeFile(file)).rejects.toThrow(/二进制/)
  })
})
