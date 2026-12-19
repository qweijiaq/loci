import type { ReportDoc } from '../../shared/models.js'

export interface ShareMeta {
  /** 资料原标题（可能为空） */
  sourceTitle?: string | null
  /** 原文链接 */
  sourceUri?: string | null
  author?: string | null
  /** 生成时间（毫秒） */
  generatedAt?: number | null
  /** 分享页公开地址，用于 og:url；发布后可再回填 */
  publicUrl?: string | null
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escAttr(value: string): string {
  return esc(value)
}

function dateLabel(timestamp: number | null | undefined): string {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`
}

function paragraphs(list: string[], className = 'r-para'): string {
  return list
    .filter((item) => item.trim())
    .map((item) => `<p class="${className}">${esc(item)}</p>`)
    .join('\n      ')
}

/**
 * 把精读报告渲染成单文件、自包含的分享网页（纸墨风，无任何外链资源）。
 * 用 esc() 处理所有文本：报告内容可由用户手改，必须防注入。
 */
export function buildReportShareHtml(report: ReportDoc, meta: ShareMeta = {}): string {
  const title = report.title.trim() || '精读报告'
  const sourceTitle = meta.sourceTitle?.trim() || ''
  const sourceUri = meta.sourceUri?.trim() || ''
  const author = meta.author?.trim() || ''
  const generated = dateLabel(meta.generatedAt)
  const publicUrl = meta.publicUrl?.trim() || ''

  const sections = report.sections
    .filter((section) => section.paragraphs.some((p) => p.trim()))
    .map(
      (section, index) => `    <section class="r-section">
      <h2 class="r-section-head"><span class="r-no">${String(index + 1).padStart(2, '0')}</span>${esc(section.title)}</h2>
      ${paragraphs(section.paragraphs)}
    </section>`,
    )
    .join('\n')

  const closing =
    report.closing.length > 0
      ? `    <section class="r-section r-closing">
      <h2 class="r-section-head"><span class="r-no">收</span>收束</h2>
      ${paragraphs(report.closing)}
    </section>`
      : ''

  const uncertain =
    report.uncertain.length > 0
      ? `    <aside class="r-uncertain">
      <div class="r-uncertain-label">待核实</div>
      <ul>
        ${report.uncertain
          .filter((item) => item.trim())
          .map((item) => `<li>${esc(item)}</li>`)
          .join('\n        ')}
      </ul>
    </aside>`
      : ''

  const sourceLineParts: string[] = []
  if (author) sourceLineParts.push(`作者 ${esc(author)}`)
  if (sourceTitle) sourceLineParts.push(`原文《${esc(sourceTitle)}》`)
  const sourceLine =
    sourceLineParts.length > 0 || generated
      ? `<div class="r-source">${sourceLineParts.join(' · ')}${sourceLineParts.length && generated ? ' · ' : ''}${
          generated ? `精读于 ${generated}` : ''
        }</div>`
      : ''

  const sourceLink = sourceUri
    ? `<a class="r-origin" href="${escAttr(sourceUri)}" target="_blank" rel="noopener noreferrer">查看原文</a>`
    : ''

  const ogUrl = publicUrl ? `<meta property="og:url" content="${escAttr(publicUrl)}" />` : ''
  const ogImage = meta.publicUrl ? '' : ''

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<meta name="description" content="${escAttr(report.dek.slice(0, 120))}" />
<meta name="theme-color" content="#f5f5f3" />
<meta property="og:type" content="article" />
<meta property="og:title" content="${escAttr(title)}" />
<meta property="og:description" content="${escAttr(report.dek.slice(0, 120))}" />
${ogUrl}${ogImage}
<style>
  :root {
    --paper: #f5f5f3;
    --paper-2: #ffffff;
    --ink: #111111;
    --ink-2: #525252;
    --ink-3: #737373;
    --line: #d4d4d0;
    --line-2: #a3a39e;
    --moss: #d62828;
    --moss-soft: #faeaea;
    --clay: #1e40af;
    color-scheme: light dark;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --paper: #111111;
      --paper-2: #181818;
      --ink: #f5f5f3;
      --ink-2: #a3a3a3;
      --ink-3: #737373;
      --line: #2e2e2e;
      --line-2: #444444;
      --moss: #ef4444;
      --moss-soft: #2a1616;
      --clay: #60a5fa;
    }
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    background: var(--paper);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
    line-height: 1.9;
    -webkit-font-smoothing: antialiased;
  }
  .r-wrap {
    max-width: 44rem;
    margin: 0 auto;
    padding: clamp(40px, 8vh, 96px) clamp(20px, 5vw, 40px) clamp(48px, 9vh, 96px);
  }
  .r-kicker {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    letter-spacing: 0.14em;
    color: var(--moss);
    text-transform: uppercase;
    margin-bottom: 18px;
  }
  .r-kicker::before {
    content: '';
    width: 22px;
    height: 2px;
    background: var(--moss);
    border-radius: 0;
  }
  h1.r-title {
    font-family: 'Helvetica Neue', 'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
    font-size: clamp(26px, 4.4vw, 38px);
    line-height: 1.24;
    font-weight: 700;
    margin: 0 0 22px;
    letter-spacing: -0.025em;
  }
  .r-dek {
    font-size: clamp(16px, 1.9vw, 17.5px);
    line-height: 1.9;
    color: var(--ink);
    margin: 0 0 18px;
    padding: 16px 20px;
    border: 1px solid var(--line);
    border-left: 3px solid var(--moss);
    background: var(--paper-2);
    border-radius: 0;
  }
  .r-source {
    font-size: 13px;
    color: var(--ink-3);
    margin-bottom: 6px;
  }
  .r-origin {
    display: inline-block;
    font-size: 13px;
    color: var(--clay);
    text-decoration: none;
    border-bottom: 1px solid color-mix(in srgb, var(--clay) 40%, transparent);
    padding-bottom: 1px;
    margin-bottom: 28px;
  }
  .r-rule {
    height: 1px;
    background: var(--line);
    margin: 8px 0 30px;
  }
  .r-section { margin: 0 0 34px; }
  .r-section-head {
    display: flex;
    align-items: baseline;
    gap: 12px;
    font-size: clamp(18px, 2.6vw, 21px);
    font-weight: 620;
    line-height: 1.5;
    margin: 0 0 12px;
  }
  .r-no {
    flex: none;
    font-family: 'SF Mono', Menlo, monospace;
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--moss);
    letter-spacing: 0.08em;
    padding-top: 4px;
  }
  .r-para {
    font-size: clamp(15.5px, 1.85vw, 16.5px);
    line-height: 2.05;
    margin: 0 0 14px;
    letter-spacing: 0.01em;
  }
  .r-closing .r-para { color: var(--ink-2); }
  .r-uncertain {
    margin: 34px 0 0;
    padding: 16px 20px;
    border: 1px solid var(--line);
    border-radius: 2px;
    background: var(--paper-2);
    color: var(--ink-2);
    font-size: 13.5px;
  }
  .r-uncertain-label {
    font-weight: 600;
    color: var(--ink-2);
    margin-bottom: 8px;
    letter-spacing: 0.04em;
  }
  .r-uncertain ul { margin: 0; padding-left: 20px; line-height: 1.85; }
  .r-foot {
    margin-top: 42px;
    padding-top: 18px;
    border-top: 1px solid var(--line);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 12.5px;
    color: var(--ink-3);
  }
  .r-brand { display: inline-flex; align-items: center; gap: 7px; letter-spacing: 0.02em; }
  .r-brand b { color: var(--moss); font-weight: 650; }
  .r-dot { width: 6px; height: 6px; border-radius: 0; background: var(--moss); display: inline-block; }
  @media print {
    body { background: #fff; }
    .r-wrap { max-width: none; padding: 0; }
  }
</style>
</head>
<body>
  <main class="r-wrap">
    <div class="r-kicker">精读 · Loci</div>
    <h1 class="r-title">${esc(title)}</h1>
    <p class="r-dek">${esc(report.dek)}</p>
    ${sourceLine}
    ${sourceLink}
    <div class="r-rule"></div>
${sections}
${closing}
${uncertain}
    <footer class="r-foot">
      <span class="r-brand"><span class="r-dot"></span>由 <b>Loci</b> 精读生成</span>
      <span>写给没读过原文的人</span>
    </footer>
  </main>
</body>
</html>`
}
