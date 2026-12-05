import type { ResearchCandidate } from '../../shared/models.js'

const NEWS_PATTERN =
  /(快讯|突发|刚刚|据悉|记者|报道|发布会|官宣|宣布|推出|发布|融资|收购|股价|财报|裁员|新品|上线|亮相|开卖|发售|售价|预售|上市|曝光|早知|早知道|早报|晚报|日报|周报|快报|简讯|午报|新机|国行|涨价|降价|销量|本周|今日|消息|落幕|正式开源|宣布开源|开源发布|大赛|比赛|报名|创下新高|获奖|冠军|圆满|news|announce|raise|funding|acquire|launch|release|earnings|layoff)/i
const TOOL_PATTERN =
  /(推荐|盘点|合集|神器|必备|插件大全|工具合集|网站推荐|资源清单|清单|入门教程|上手指南|怎么用|怎么选|选购|购买指南|值得买|开箱|实测|体验|评测|测评|好物|精选|值不值得|一文看懂|收藏|速看|派评|值得关注|考研|真题|四六级|雅思|托福|考公|公务员考试|刷题|题库|手册|创始人浅谈|赋能|训练营|加微信|扫码|私信|名额|主理人|开发.{0,10}助手|tool|tools|roundup|best of|awesome|guide|tutorial|hands-on|review)/i
const AD_PATTERN =
  /(优惠|折扣|活动报名|抽奖|招聘|广告|推广|带货|限时|免费领|福利|赞助|双十一|618|促销|大会|峰会|沙龙|meetup|线下活动|AICon|QCon|ArchSummit|GMTC|advertisement|sponsor|promo|discount|deal)/i
const JOKE_PATTERN = /(段子|搞笑|沙雕|离谱|笑死|吐槽|梗图|meme|joke|funny)/i
const CLICKBAIT_PATTERN =
  /(你绝对|震惊|必看|万万没想到|看完就懂|99%的人|不看后悔|惊了|炸了|刷屏|秒开|该跟进了|省\d+%)/i

const DEPTH_PATTERN =
  /(原理|机制|架构|源码|底层|复盘|实践|经验|研究|实验|证据|系统设计|设计取舍|性能优化|故障|分布式|数据库|编译|算法|协议|网络栈|工程化|方法论|认知|心理|健康|睡眠|运动|营养|饮食|长期|深度|分析|measurement|mechanism|architecture|source code|deep dive|postmortem|case study|research|evidence|experiment|systems?|protocol|algorithm|database|compiler)/i
const GROWTH_PATTERN =
  /(成长|学习|习惯|注意力|拖延|自律|复盘|长期主义|刻意练习|深度工作|专注|动机|目标|认知科学|habits?|learning|focus|deliberate practice|productivity|self-improvement)/i
const HEALTH_PATTERN =
  /(健康|睡眠|运动|力量训练|营养|饮食|心理|压力|焦虑|疾病|医疗|临床|睡眠质量|health|sleep|exercise|strength training|nutrition|diet|mental health|stress|clinical|medical|trial)/i

export interface ContentPreference {
  score: number
  labels: string[]
  lowQuality: boolean
}

/**
 * 内容偏好分：技术/硬核/成长/健康加分，新闻/工具推荐/广告/段子降权。
 * 只用于自动发现和排序，不改变原文或证据。
 */
export function contentPreferenceScore(
  candidate: Pick<ResearchCandidate, 'title' | 'summary' | 'url'>,
): ContentPreference {
  const title = candidate.title
  const text = `${candidate.title} ${candidate.summary}`
  let score = 0.5
  const labels: string[] = []

  // 低质量判断主要看标题，避免摘要里的普通词误伤技术文章。
  if (NEWS_PATTERN.test(title)) {
    score -= 0.32
    labels.push('news')
  }
  if (TOOL_PATTERN.test(title)) {
    score -= 0.28
    labels.push('tool-list')
  }
  if (AD_PATTERN.test(title)) {
    score -= 0.45
    labels.push('ad')
  }
  if (JOKE_PATTERN.test(title)) {
    score -= 0.35
    labels.push('joke')
  }
  if (CLICKBAIT_PATTERN.test(title)) {
    score -= 0.3
    labels.push('clickbait')
  }

  const depth = (text.match(DEPTH_PATTERN) ?? []).length
  if (depth > 0) {
    score += Math.min(0.2, depth * 0.08)
    labels.push('depth')
  }
  if (GROWTH_PATTERN.test(text)) {
    score += 0.1
    labels.push('growth')
  }
  if (HEALTH_PATTERN.test(text)) {
    score += 0.1
    labels.push('health')
  }
  if (candidate.summary.length >= 300) score += 0.06
  if (candidate.summary.length < 60) score -= 0.08

  try {
    const path = new URL(candidate.url).pathname.toLowerCase()
    if (/\/(tag|tags|category|categories|search|topic|topics|author)\//.test(path)) {
      score -= 0.2
      labels.push('list-page')
    }
  } catch {
    /* ignore */
  }

  score = Math.max(0, Math.min(1, score))
  const hardReject =
    labels.includes('ad') ||
    labels.includes('joke') ||
    labels.includes('tool-list') ||
    labels.includes('clickbait') ||
    labels.includes('news')
  return {
    score,
    labels,
    lowQuality: hardReject || score < 0.28,
  }
}

/** 自动发现只收长文：中文 2 万字，或英文 2 万词。按用户要求设置。 */
export const LONG_FORM_MIN_CHARS = 6_000
export const LONG_FORM_MIN_WORDS = 1_500

export interface LongFormStats {
  chars: number
  han: number
  words: number
}

export function longFormLength(text: string): LongFormStats {
  return {
    chars: text.length,
    han: (text.match(/\p{Script=Han}/gu) ?? []).length,
    words: (text.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []).length,
  }
}

export function isLongFormStats(stats: LongFormStats): boolean {
  // 中文按字符数算；英文按单词数算。混合内容里有足够汉字就按中文处理。
  const chinese =
    stats.han >= 2_000 || stats.han / Math.max(1, stats.chars) >= 0.2
  return chinese
    ? stats.chars >= LONG_FORM_MIN_CHARS
    : stats.words >= LONG_FORM_MIN_WORDS
}

export function isLongForm(text: string): boolean {
  return isLongFormStats(longFormLength(text))
}

const PAPER_HOSTS = [
  'arxiv.org',
  'openreview.net',
  'doi.org',
  'semanticscholar.org',
  'europepmc.org',
  'pubmed.ncbi.nlm.nih.gov',
  'ncbi.nlm.nih.gov',
  'nature.com',
  'science.org',
  'springer.com',
  'link.springer.com',
  'acm.org',
  'dl.acm.org',
  'ieee.org',
  'ieeexplore.ieee.org',
  'biorxiv.org',
  'medrxiv.org',
  'ssrn.com',
  'researchgate.net',
  'sciencedirect.com',
  'wiley.com',
]

/** 自动发现不收论文：arXiv / 期刊 / 预印本 / DOI 页面一律跳过。 */
export function isPaperCandidate(
  candidate: Pick<ResearchCandidate, 'url' | 'source' | 'title' | 'summary'>,
): boolean {
  if (candidate.source === 'arXiv' || candidate.source === 'Europe PMC') return true
  try {
    const host = new URL(candidate.url).hostname.replace(/^www\./i, '').toLowerCase()
    if (PAPER_HOSTS.some((paper) => host === paper || host.endsWith(`.${paper}`))) {
      return true
    }
  } catch {
    /* ignore */
  }
  return /^(abstract|摘要)[:：]/i.test(candidate.summary.trim())
}
