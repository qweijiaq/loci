import { describe, expect, it } from 'vitest'

import { cleanRawArticle } from '../src/core/ingest/clean.js'

describe('cleanRawArticle', () => {
  it('removes page chrome but keeps article text and images', () => {
    const raw = `[![Image 1](https://zhuanlan.zhihu.com/p/123)](javascript:void(0))

[关注](https://www.zhihu.com/signin?next=%2Ffollow)[推荐](https://www.zhihu.com/signin?next=%2F)[热榜](https://www.zhihu.com/signin?next=%2Fhot)[专栏](https://www.zhihu.com/signin?next=%2Fcolumn-square)[圈子](https://www.zhihu.com/signin?next=%2Fring-feeds)[AI Works Beta](https://www.zhihu.com/project-square)[故事](https://www.zhihu.com/fiore/h5/vip-web)

[直答](https://zhida.zhihu.com/)

切换模式

登录/注册

![Image 1](https://picx.zhimg.com/a.jpg)

![Image 2: ZhiHu logo](https://static.zhihu.com/heifetz/assets/wechat-share-logo.39ea9ecd.png)

## [自驱力](https://zhida.zhihu.com/search?q=abc&zd_token=xyz)——正文小标题

真正有用的正文第一段。

- 列表项一
- 列表项二

赞同 123

评论 45`
    const cleaned = cleanRawArticle(raw)
    expect(cleaned).toContain('真正有用的正文第一段。')
    expect(cleaned).toContain('- 列表项一')
    expect(cleaned).toContain('![Image 1](https://picx.zhimg.com/a.jpg)')
    expect(cleaned).toContain('自驱力')
    expect(cleaned).not.toContain('登录/注册')
    expect(cleaned).not.toContain('切换模式')
    expect(cleaned).not.toContain('赞同 123')
    expect(cleaned).not.toContain('wechat-share-logo')
    expect(cleaned).not.toContain('zhuanlan.zhihu.com/p/123')
    expect(cleaned).not.toContain('zd_token')
    expect(cleaned).toContain('## 自驱力——正文小标题')
  })

  it('cuts zhihu footer, ads, hot search and login modal', () => {
    const raw = `专注

专注力

冥想

真正有用的正文第一段。

![Image 5: 图片第8代ECS低至4.5折1年！阿里云 的广告](https://example.com/ad.jpg)

![Image 6: 用户头像阿里云 的广告](https://example.com/avatar.jpg)

申请转载

未登录用户

还没有评论，发表第一个评论吧

关于作者

柚子聊健康

喜欢养生，一起健康吧！

回答 24文章 18关注者 12

关注她发私信

大家都在搜

换一换

黄仁勋辞任英伟达CEO 622 万热

想来知乎工作？请发送邮件到 jobs@zhihu.com

在「我的页」右上角打开扫一扫

其他扫码方式：微信

无障碍模式

验证码登录

密码登录

中国 +86

获取短信验证码

忘记密码

未注册手机验证后自动登录，注册即代表同意《知乎协议》《隐私保护指引》

扫码下载知乎 App

关闭二维码`
    const cleaned = cleanRawArticle(raw)
    expect(cleaned).toContain('真正有用的正文第一段。')
    expect(cleaned).not.toContain('专注力')
    expect(cleaned).not.toContain('阿里云')
    expect(cleaned).not.toContain('申请转载')
    expect(cleaned).not.toContain('大家都在搜')
    expect(cleaned).not.toContain('验证码登录')
    expect(cleaned).not.toContain('关闭二维码')
  })
})
