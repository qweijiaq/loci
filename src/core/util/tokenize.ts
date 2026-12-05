/**
 * 中英混排分词：拉丁词 + CJK 二元组。
 *
 * 不用 FTS5 的 trigram 分词器 —— 它只能匹配 ≥3 字，而中文核心词大量是两字
 * （向量 / 模型 / 矩阵 / 梯度），会直接漏召回。这里在写入前预切分，
 * 查询时用同样的规则切分，FTS 只负责索引。
 */
export function tokenize(text: string): string[] {
  const lower = text.toLowerCase()
  const tokens: string[] = []
  for (const match of lower.matchAll(/[a-z0-9_]+/g)) tokens.push(match[0])
  for (const match of lower.matchAll(/[\u3400-\u4dbf\u4e00-\u9fff]+/g)) {
    const run = match[0]
    if (run.length === 1) {
      tokens.push(run)
      continue
    }
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2))
  }
  return tokens
}

export function searchText(text: string): string {
  return tokenize(text).join(' ')
}

/** 估算 token 数：CJK 按 1 字 ≈ 1 token，拉丁按 4 字符 ≈ 1 token。 */
export function estimateTokens(text: string): number {
  let cjk = 0
  let latin = 0
  for (const ch of text) {
    if (/[\u3400-\u4dbf\u4e00-\u9fff]/.test(ch)) cjk++
    else latin++
  }
  return cjk + Math.ceil(latin / 4)
}

/** 把用户问题转成 FTS5 MATCH 表达式；返回 null 表示没有可用词。 */
export function ftsQuery(question: string): string | null {
  const tokens = Array.from(new Set(tokenize(question))).filter((t) => t.length > 0)
  if (tokens.length === 0) return null
  // 每个词加引号，避免 FTS5 把 + - * : 当成语法
  return tokens
    .slice(0, 24)
    .map((t) => `"${t.replace(/"/g, '')}"`)
    .join(' ')
}
