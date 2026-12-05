import { marked } from 'marked'

function sanitize(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[\s\S]*?>/gi, '')
    .replace(/<form[\s\S]*?<\/form>/gi, '')
    .replace(/<input[^>]*>/gi, '')
    .replace(/<button[\s\S]*?<\/button>/gi, '')
    .replace(/\son[a-z]+="[^"]*"/gi, '')
    .replace(/\son[a-z]+='[^']*'/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/<img /gi, '<img loading="lazy" referrerpolicy="no-referrer" ')
}

export function ArticleMarkdown({
  text,
  onOpenLink,
}: {
  text: string
  onOpenLink?: (url: string) => void
}) {
  const html = marked.parse(text, {
    gfm: true,
    breaks: false,
    async: false,
  }) as string

  return (
    <div
      className="article-markdown"
      onClick={(event) => {
        const anchor = (event.target as HTMLElement).closest('a')
        if (!anchor) return
        const href = anchor.getAttribute('href')
        if (!href) return
        event.preventDefault()
        onOpenLink?.(href)
      }}
      dangerouslySetInnerHTML={{ __html: sanitize(html) }}
    />
  )
}
