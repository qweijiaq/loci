import { describe, expect, it } from 'vitest'

import {
  buildImportPreview,
  detectAndParse,
  parseBookmarksHtml,
  parsePocketCsv,
  parseUrlList,
} from '../src/core/import/collections.js'

describe('collection import parsers', () => {
  it('parses Chrome/Safari bookmark exports', () => {
    const html = `
      <DL><DT><A HREF="https://example.com/a" ADD_DATE="1">Example A</A>
      <DT><A HREF="https://example.com/b?utm_source=x">Example B</A>
      <DT><A HREF="javascript:void(0)">Bad</A></DL>`
    const items = parseBookmarksHtml(html)
    expect(items).toEqual([
      { url: 'https://example.com/a', title: 'Example A' },
      { url: 'https://example.com/b', title: 'Example B' },
    ])
  })

  it('parses Pocket CSV with quoted titles and unread status', () => {
    const csv = `title,url,time_added,tags,status
"An, interesting post",https://example.com/post,1700000000,ai|tech,unread
Old post,https://example.com/old,1600000000,,archive`
    const items = parsePocketCsv(csv)
    expect(items).toHaveLength(2)
    expect(items[0]?.title).toBe('An, interesting post')
    expect(items[0]?.status).toBe('unread')
    expect(items[1]?.url).toBe('https://example.com/old')
  })

  it('parses a plain URL list with optional titles', () => {
    const items = parseUrlList(`
      # comment
      https://example.com/a
      Example B - https://example.com/b
      not a url
    `)
    expect(items.map((item) => item.url)).toEqual([
      'https://example.com/a',
      'https://example.com/b',
    ])
    expect(items[1]?.title).toContain('Example B')
  })

  it('detects file types and calculates duplicate/invalid counts', () => {
    const parsed = detectAndParse(
      'bookmarks.html',
      '<A HREF="https://example.com/a">A</A><A HREF="https://example.com/a">A again</A>',
    )
    const preview = buildImportPreview(
      parsed.kind,
      parsed.items,
      new Set(['https://known.example']),
    )
    expect(preview.kind).toBe('bookmarks')
    expect(preview.total).toBe(2)
    expect(preview.valid).toBe(1)
    expect(preview.duplicates).toBe(1)
    expect(preview.invalid).toBe(0)
  })
})
