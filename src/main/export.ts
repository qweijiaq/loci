import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx'
import { marked } from 'marked'

function cleanInline(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .trim()
}

/** 把 Markdown 转成适合打印的 HTML。 */
export async function buildExportHtml(title: string, markdown: string): Promise<string> {
  const body = await marked.parse(markdown, { gfm: true })
  const safeTitle = title.replace(/[<>&]/g, '')
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${safeTitle}</title>
<style>
  @page { size: A4; margin: 22mm 20mm; }
  body {
    margin: 0;
    color: #1b1d24;
    background: #fff;
    font: 15px/1.85 -apple-system, BlinkMacSystemFont, "PingFang SC", "Songti SC", serif;
  }
  article { max-width: 760px; margin: 0 auto; }
  h1 { font-size: 26px; line-height: 1.35; margin: 0 0 22px; }
  h2 { font-size: 19px; margin: 30px 0 12px; border-bottom: 1px solid #e5e6ea; padding-bottom: 6px; }
  h3 { font-size: 16px; margin: 22px 0 8px; }
  p { margin: 0 0 12px; }
  blockquote { margin: 16px 0; padding: 8px 14px; border-left: 3px solid #8b7cf6; color: #555; background: #f7f7fb; }
  ul, ol { margin: 8px 0 14px; padding-left: 22px; }
  li { margin: 4px 0; }
  code { font-family: "SF Mono", Menlo, monospace; font-size: 13px; background: #f2f2f6; padding: 1px 4px; border-radius: 4px; }
  pre { background: #f2f2f6; padding: 12px; border-radius: 8px; overflow: hidden; white-space: pre-wrap; }
  a { color: #5b4bd6; text-decoration: none; }
</style>
</head>
<body><article>${body}</article></body>
</html>`
}

/** 把 Markdown 转成 Word 文档。 */
export async function buildDocx(title: string, markdown: string): Promise<Buffer> {
  const lines = markdown.split('\n')
  const children: Paragraph[] = []
  let inCode = false

  for (const raw of lines) {
    const line = raw.replace(/\r$/, '')
    if (/^```/.test(line.trim())) {
      inCode = !inCode
      continue
    }
    if (inCode) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: line, font: 'Menlo', size: 18 })],
        }),
      )
      continue
    }

    if (!line.trim()) {
      children.push(new Paragraph({ text: '' }))
      continue
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(line)
    if (heading) {
      const level =
        heading[1]?.length === 1
          ? HeadingLevel.HEADING_1
          : heading[1]?.length === 2
            ? HeadingLevel.HEADING_2
            : HeadingLevel.HEADING_3
      children.push(
        new Paragraph({
          text: cleanInline(heading[2] ?? ''),
          heading: level,
        }),
      )
      continue
    }

    const quote = /^>\s?(.*)$/.exec(line)
    if (quote) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: cleanInline(quote[1] ?? ''), italics: true })],
          indent: { left: 360 },
        }),
      )
      continue
    }

    const bullet = /^[-*]\s+(.*)$/.exec(line)
    if (bullet) {
      children.push(
        new Paragraph({
          text: cleanInline(bullet[1] ?? ''),
          bullet: { level: 0 },
        }),
      )
      continue
    }

    const numbered = /^\d+\.\s+(.*)$/.exec(line)
    if (numbered) {
      children.push(
        new Paragraph({
          text: cleanInline(numbered[1] ?? ''),
          numbering: { reference: 'article-numbering', level: 0 },
        }),
      )
      continue
    }

    children.push(new Paragraph({ text: cleanInline(line) }))
  }

  const doc = new Document({
    creator: 'Second Brain',
    title,
    numbering: {
      config: [
        {
          reference: 'article-numbering',
          levels: [
            {
              level: 0,
              format: 'decimal',
              text: '%1.',
              alignment: 'left',
            },
          ],
        },
      ],
    },
    sections: [{ properties: {}, children }],
  })

  return Packer.toBuffer(doc)
}
