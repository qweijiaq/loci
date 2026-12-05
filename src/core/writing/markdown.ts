/** 把一段过渡文字插到指定小节末尾（下一个 `## ` 之前）。 */
export function insertAfterSection(
  markdown: string,
  sectionTitle: string,
  text: string,
): string {
  const title = sectionTitle.trim()
  const insertion = text.trim()
  if (!title || !insertion) return markdown

  const lines = markdown.split('\n')
  const headingIndex = lines.findIndex(
    (line) => /^##\s+/.test(line) && line.replace(/^##\s+/, '').trim() === title,
  )
  if (headingIndex < 0) {
    return `${markdown.trimEnd()}\n\n${insertion}\n`
  }

  let end = lines.length
  for (let index = headingIndex + 1; index < lines.length; index++) {
    if (/^##\s+/.test(lines[index] ?? '')) {
      end = index
      break
    }
  }

  // 插到下一节标题前的最后一个非空行之后
  let insertAt = end
  while (insertAt > headingIndex + 1 && !(lines[insertAt - 1] ?? '').trim()) insertAt--
  lines.splice(insertAt, 0, '', insertion)
  return lines.join('\n')
}

/** 把某个 `## ` 小节标题替换成新的小标题。 */
export function replaceSectionHeading(
  markdown: string,
  sectionTitle: string,
  nextTitle: string,
): string {
  const title = sectionTitle.trim()
  const next = nextTitle.trim()
  if (!title || !next) return markdown
  const lines = markdown.split('\n')
  const index = lines.findIndex(
    (line) => /^##\s+/.test(line) && line.replace(/^##\s+/, '').trim() === title,
  )
  if (index < 0) return markdown
  lines[index] = `## ${next}`
  return lines.join('\n')
}
