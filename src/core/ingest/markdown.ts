import { load } from 'cheerio'

/** HTML → 轻量 Markdown：保留标题层级、列表、代码块、引用。 */
export function htmlToMarkdown(html: string): string {
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<h([1-6])[^>]*>/gi, (_match, level: string) => `\n\n${'#'.repeat(Number(level))} `)
    .replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/li>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<p[^>]*>/gi, '\n\n')
    .replace(/<\/p>/gi, '')
    .replace(/<blockquote[^>]*>/gi, '\n\n> ')
    .replace(/<\/blockquote>/gi, '\n')
    .replace(/<pre[^>]*>/gi, '\n\n```\n')
    .replace(/<\/pre>/gi, '\n```\n\n')
    .replace(/<table[^>]*>/gi, '\n\n')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')

  // 解码 HTML 实体，同时去掉残留标签
  try {
    text = load(`<div>${text}</div>`, null, false).text()
  } catch {
    /* 保持原样 */
  }

  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '')
}

/** 从 HTML/XHTML 里取一个像标题的文本。 */
export function extractTitle(html: string): string {
  try {
    const $ = load(html)
    const heading = $('h1').first().text().trim() || $('title').first().text().trim()
    return heading.slice(0, 120)
  } catch {
    return ''
  }
}

export function decodeEntities(text: string): string {
  try {
    return load(`<div>${text}</div>`, null, false).text()
  } catch {
    return text
  }
}
