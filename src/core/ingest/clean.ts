const UI_WORDS = [
  '关注',
  '推荐',
  '热榜',
  '专栏',
  '圈子',
  'AI Works',
  'Beta',
  '故事',
  '直答',
  '切换模式',
  '登录',
  '注册',
  '打开知乎',
  '下载知乎',
  '举报',
  '分享',
  '收藏',
  '评论',
  '赞同',
  '喜欢',
]

const UI_LINE =
  /^(关注|推荐|热榜|专栏|圈子|AI Works|Beta|故事|直答|切换模式|登录|注册|登录\/注册|打开知乎|下载知乎|举报|分享|收藏|评论|赞同|喜欢|作者|编辑|发布于|更新于|阅读|全文|目录|广告|相关推荐|写回答|邀请回答|查看全部|收起|展开)$/i

function isUiLine(line: string): boolean {
  if (UI_LINE.test(line)) return true
  if (/^(打开|下载).{0,8}(知乎|App)/i.test(line)) return true
  if (/^(赞同|评论|收藏|喜欢|分享)\s*\d*$/.test(line)) return true
  if (/^\d+\s*(人?赞同|条评论|个收藏|次浏览|阅读)/.test(line)) return true
  if (/^[·\-–—\s|]+$/.test(line)) return true
  const hits = UI_WORDS.filter((word) => line.includes(word)).length
  return hits >= 3 && line.length <= 50
}

/**
 * Tavily 的 raw_content 会带知乎/网页的导航和按钮文案。
 * 这里只做保守清理：删掉整行 UI 文案，保留正文、标题、列表和图片。
 */
const FOOTER =
  /^(申请转载|未登录用户|还没有评论|关于作者|大家都在搜|想来知乎工作|在「我的页」右上角打开扫一扫|其他扫码方式|验证码登录|密码登录|开通机构号|中国 \+86|获取短信验证码|忘记密码|其他方式登录|未注册手机验证后自动登录|扫码下载知乎 App|关闭二维码)/

function plainLine(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function isAdLine(line: string): boolean {
  if (!/(广告|阿里云|ECS|云服务器|限量秒杀|查看详情|折扣|优惠|促销)/i.test(line)) {
    return false
  }
  return /(Image\s*\d+|广告|查看详情|限量秒杀|阿里云|ECS)/i.test(line)
}

export function cleanRawArticle(text: string): string {
  const lines = text.replace(/\u200b/g, '').split(/\r?\n/)
  // 知乎正文后面会接评论区、作者卡、热搜和登录弹窗；在第一个页脚标记处截断。
  const footerAt = lines.findIndex((line) => FOOTER.test(plainLine(line)))
  const scoped = footerAt >= 0 ? lines.slice(0, footerAt) : lines
  const out: string[] = []
  for (const raw of scoped) {
    const line = raw.trimEnd()
    const trimmed = line.trim()
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('')
      continue
    }
    const imageLike = /!\[/.test(trimmed)
    if (
      imageLike &&
      /(static\.zhihu\.com|wechat-share-logo|_l\.jpg|needBackground=1|zhuanlan\.zhihu\.com\/p\/)/.test(
        trimmed,
      )
    ) {
      continue
    }
    if (isAdLine(trimmed)) continue
    // 单独成行的短标签（专注 / 专注力 / 冥想）不是正文。
    if (
      !imageLike &&
      !/^[#>*\-+]/.test(trimmed) &&
      /^[\p{Script=Han}A-Za-z0-9·、，,]{1,6}$/u.test(trimmed) &&
      !/[。！？.!?]/.test(trimmed)
    ) {
      continue
    }
    // 去掉知乎正文里的站内搜索 / 人物 / 话题链接，只保留文字，避免一屏都是跟踪参数。
    const cleanedLine = line
      .replace(
        /\[([^\]]+)\]\((https?:\/\/zhida\.zhihu\.com\/search[^)]*)\)/g,
        '$1',
      )
      .replace(
        /\[([^\]]+)\]\((https?:\/\/(?:www\.)?zhihu\.com\/(?:people|topic)\/[^)]*)\)/g,
        '$1',
      )
    const plain = cleanedLine
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!imageLike && (!plain || isUiLine(plain))) continue
    out.push(cleanedLine)
  }
  while (out.length > 0 && out[0] === '') out.shift()
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n')
}
