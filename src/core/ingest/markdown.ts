import { load } from 'cheerio'

/** 整块丢弃的非正文标签（导航/脚本/交互控件等）。 */
const DROP = 'script, style, noscript, template, svg, canvas, iframe, form, input, button, select, textarea, nav, footer, aside'

/** domhandler 节点的最小结构视图，避免不同 cheerio/domhandler 版本的类型差异。 */
interface NodeLike {
  type?: string
  data?: string
  name?: string
  attribs?: Record<string, string>
  children?: NodeLike[]
}

const BLOCK_CONTAINERS = new Set(['div', 'main', 'article', 'section', 'figure', 'details', 'summary'])
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

function children(node: NodeLike): NodeLike[] {
  return node.children ?? []
}

function isText(node: NodeLike): boolean {
  return node.type === 'text'
}

function tagName(node: NodeLike): string {
  return (node.name ?? '').toLowerCase()
}

function attr(node: NodeLike, name: string): string {
  return node.attribs?.[name]?.trim() ?? ''
}

/** 行内渲染：文本、粗斜体、行内代码、链接、图片、换行。 */
function inline(nodes: NodeLike[]): string {
  let out = ''
  for (const node of nodes) {
    if (isText(node)) {
      out += (node.data ?? '').replace(/\s+/g, ' ')
      continue
    }
    const name = tagName(node)
    const kids = inline(children(node))
    switch (name) {
      case 'br':
        out += '\n'
        break
      case 'strong':
      case 'b':
        out += kids.trim() ? `**${kids.trim()}**` : ''
        break
      case 'em':
      case 'i':
      case 'cite':
      case 'var':
        out += kids.trim() ? `*${kids.trim()}*` : ''
        break
      case 'code':
      case 'kbd':
      case 'samp':
      case 'tt':
        out += kids.trim() ? '`' + kids.trim().replace(/`/g, '´') + '`' : ''
        break
      case 'a': {
        const href = attr(node, 'href')
        const label = kids.trim()
        if (!href || href.startsWith('javascript:') || !label) out += label
        else out += `[${label}](${href})`
        break
      }
      case 'img': {
        // 微信/小红书占位图常把真图放 data-src/data-original，src 是 1x1 或 svg 占位
        const src =
          attr(node, 'data-src') ||
          attr(node, 'data-original') ||
          attr(node, 'data-actualsrc') ||
          attr(node, 'src')
        if (src && !src.startsWith('javascript:')) {
          const dest = /[\s()<>]/.test(src) ? `<${src.replace(/[<>]/g, '')}>` : src
          out += `![${attr(node, 'alt')}]( ${dest} )`.replace('( ', '(').replace(' )', ')')
        }
        break
      }
      default:
        out += kids
    }
  }
  return out
}

/** 取一段原始文本（保留换行），用于代码块。 */
function nodeText(node: NodeLike): string {
  if (isText(node)) return node.data ?? ''
  if (tagName(node) === 'br') return '\n'
  return children(node).map(nodeText).join('')
}

/** 代码块：整块保留原文换行，标注语言。 */
function codeBlock(el: NodeLike): string {
  const code = children(el).find((child) => tagName(child) === 'code')
  const raw = code ? nodeText(code) : children(el).map(nodeText).join('')
  const klass = (code ? attr(code, 'class') : attr(el, 'class')) || ''
  const lang = klass.match(/lang(?:uage)?-([\w+-]+)/)?.[1] ?? ''
  return '```' + lang + '\n' + raw.replace(/\s+$/, '') + '\n```'
}

/** 列表：支持 ul/ol 嵌套，缩进两级空格。 */
function list(el: NodeLike, depth: number): string[] {
  const ordered = tagName(el) === 'ol'
  const lines: string[] = []
  let index = Number(attr(el, 'start') || '1')
  for (const li of children(el)) {
    if (tagName(li) !== 'li') continue
    const own: NodeLike[] = []
    const nested: string[] = []
    for (const child of children(li)) {
      const name = tagName(child)
      if (name === 'ul' || name === 'ol') nested.push(...list(child, depth + 1))
      else own.push(child)
    }
    const marker = ordered ? `${index++}. ` : '- '
    const text = inline(own).trim().replace(/\s+/g, ' ')
    lines.push('  '.repeat(depth) + marker + text)
    lines.push(...nested)
  }
  return lines
}

function collect(el: NodeLike, ...names: string[]): NodeLike[] {
  const out: NodeLike[] = []
  const walk = (node: NodeLike) => {
    const name = tagName(node)
    if (names.includes(name)) out.push(node)
    else children(node).forEach(walk)
  }
  children(el).forEach(walk)
  return out
}

function table(el: NodeLike): string {
  const matrix = collect(el, 'tr').map((row) =>
    collect(row, 'td', 'th').map((cell) =>
      inline(children(cell)).trim().replace(/\s+/g, ' ').replace(/\|/g, '\\|'),
    ),
  )
  if (matrix.length === 0) return ''
  const width = Math.max(...matrix.map((row) => row.length))
  const lines = matrix.map((row) => '| ' + [...row, ...Array(width - row.length).fill('')].join(' | ') + ' |')
  lines.splice(1, 0, '| ' + Array(width).fill('---').join(' | ') + ' |')
  return lines.join('\n')
}

function quote(el: NodeLike): string {
  return renderNodes(children(el))
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
}

/** 块级渲染：返回以空行分隔的 markdown 块。 */
function renderNodes(nodes: NodeLike[]): string {
  const blocks: string[] = []
  const push = (value: string) => {
    const trimmed = value.trim()
    if (trimmed) blocks.push(trimmed)
  }
  for (const node of nodes) {
    if (isText(node)) {
      push(node.data ?? '')
      continue
    }
    const name = tagName(node)
    if (!name) continue
    if (HEADINGS.has(name)) {
      push(`${'#'.repeat(Number(name[1]))} ${inline(children(node)).trim()}`)
    } else if (name === 'p') {
      push(inline(children(node)))
    } else if (name === 'pre') {
      push(codeBlock(node))
    } else if (name === 'ul' || name === 'ol') {
      push(list(node, 0).join('\n'))
    } else if (name === 'blockquote') {
      push(quote(node))
    } else if (name === 'table') {
      push(table(node))
    } else if (name === 'hr') {
      push('---')
    } else if (name === 'img') {
      push(inline([node]))
    } else if (name === 'figcaption') {
      push(`*${inline(children(node)).trim()}*`)
    } else if (BLOCK_CONTAINERS.has(name)) {
      const inner = renderNodes(children(node))
      if (inner) blocks.push(inner)
    } else {
      push(inline(children(node)))
    }
  }
  return blocks.join('\n\n')
}

function rootNodes(container: { get(i: number): unknown }): NodeLike[] {
  const el = container.get(0) as NodeLike | undefined
  return children(el ?? {})
}

/** HTML → Markdown：DOM 递归，保留结构（标题/列表/代码/表格/链接/强调）。 */
export function htmlToMarkdown(html: string): string {
  let source = html
  try {
    const probe = load(html, null, false)
    probe(DROP).remove()
    const article = probe('article, [role="main"], main').first()
    if (article.length > 0 && article.text().length > 200) source = article.html() ?? html
  } catch {
    /* 用整页继续 */
  }
  try {
    const $ = load(source, null, false)
    $(DROP).remove()
    const root = $('body').length > 0 ? $('body') : $.root()
    const nodes = rootNodes(root as unknown as { get(i: number): unknown })
    const out = renderNodes(nodes)
    return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  } catch {
    try {
      return load(`<div>${html}</div>`, null, false).text().trim()
    } catch {
      return html
    }
  }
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
