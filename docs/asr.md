# 语音转写（ASR）方案

> 默认走**阿里云百炼**，接口形态沿用 `english-penpal` 项目已验证的实现。
> 本地 whisper 只作为离线兜底，不作为默认。

---

## 1. 决策

| 项 | 选择 |
|---|---|
| Provider | 阿里云百炼（DashScope） |
| 模型 | `qwen3-asr-flash` |
| 协议 | OpenAI 兼容模式 `chat/completions` + `input_audio` |
| Key | `ALIBABA_API_KEY`，与 LLM 复用同一把 |
| 专属域名 | `DASHSCOPE_WORKSPACE`（留空走通用域名） |
| 本地兜底 | `@fugood/whisper.node`（可选，离线时才启用） |

### 为什么不用 OpenAI 的 `/audio/transcriptions`

百炼没有这个路径，实测 404。必须走 `chat/completions`，把音频以 data URI 放进消息体。

---

## 2. 接口契约

### 主路径：兼容模式

```
POST {base}/chat/completions
Authorization: Bearer {ALIBABA_API_KEY}
Content-Type: application/json
```

```json
{
  "model": "qwen3-asr-flash",
  "messages": [
    {
      "role": "user",
      "content": [
        { "type": "input_audio", "input_audio": { "data": "data:audio/wav;base64,...." } }
      ]
    }
  ],
  "stream": false,
  "asr_options": { "enable_itn": true }
}
```

`base` 取值：

```
有 workspace：https://{DASHSCOPE_WORKSPACE}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
无 workspace：https://dashscope.aliyuncs.com/compatible-mode/v1
```

响应取 `choices[0].message.content`：可能是字符串，也可能是 `[{text}]` 数组，都要处理。

`enable_itn: true` 打开逆文本正则化，把「二零二四年」还原成「2024年」。对知识抽取有用，别关。

### 兜底路径：百炼原生

部分账号/地域的兼容模式不开放 ASR。此时把 `compatible-mode/v1` 换成 `api/v1`，走原生同步端点：

```
POST {nativeBase}/services/aigc/multimodal-generation/generation
```

```json
{
  "model": "qwen3-asr-flash",
  "input": { "messages": [{ "role": "user", "content": [{ "audio": "data:audio/wav;base64,..." }] }] },
  "parameters": { "asr_options": { "enable_itn": true } }
}
```

响应取 `output.choices[0].message.content`。

**实现要求**：主路径失败时自动重试兜底路径，两条都失败才报错，并把两条错误一起抛出（便于排查是账号权限还是格式问题）。

---

## 3. 音频格式：只收 wav / mp3 / flac

这是最容易踩的坑。webm / mp4 / m4a / ogg 直接发过去会 400。

处理链路：

```
任意输入（mp4 / m4a / webm / mp3 / ogg / flac）
   ↓ 本地解码（@napi-audio/decoder）
   ↓ 重采样到 16kHz 单声道 PCM
   ↓ VAD 去静音（可选，直接省钱）
   ↓ 切块
   ↓ 编码为 16-bit WAV
   ↓ base64 → data URI
百炼 qwen3-asr-flash
```

不要依赖 `ffmpeg` 二进制：桌面应用再打包一个 ffmpeg 会让体积和签名都变麻烦。用解码库 + 自己写 WAV 头即可（44 字节头，PCM 数据，逻辑很短）。

---

## 4. 时间戳：这个接口不返回

**`qwen3-asr-flash` 的同步接口只返回纯文本，没有句级时间戳。**

而本项目的溯源承诺要求：点一条 claim，能跳到音频的 12:34。所以必须自己造时间轴。

三个方案：

| 方案 | 精度 | 成本 | 复杂度 |
|---|---|---|---|
| A. 分块转写 | 块级（±120s） | 低 | 低 |
| B. 分块 + 按字数比例分配 | 句级（±5s） | 低 | 低 |
| C. 改用异步「录音文件识别」 | 句级（±0.1s） | 中 | 中 |

**P1 选 B，P3 再评估 C。**

做法：

1. 按 **120 秒**切块（在静音处切，避免切在词中间）
2. 每块记录 `start_ms` / `end_ms`
3. 块内按句子切分，再按**字符数比例**把块的时长分配到每句
4. `passage.start_ms = 块起点 + 句内偏移`

精度足够支撑「跳到大概位置再往后听」，而且不引入任何额外 API。

> 如果以后要做逐字高亮，就必须上方案 C。但对知识图谱来说，句级定位已经够用。

---

## 5. 分块策略

| 参数 | 建议值 | 理由 |
|---|---|---|
| 块时长 | 120s | 单次请求 < 3MB，响应快、失败重试便宜 |
| 切分点 | 静音段（能量低于阈值 > 300ms） | 避免把词切成两半 |
| 采样率 | 16kHz 单声道 16-bit | 语音识别标准输入 |
| 并发 | 2–3 路 | 百炼有 QPS 限制，别打满 |
| 超时 | 180s / 块 | penpal 用 60s，那是针对短录音；120s 块要放宽 |
| 重试 | 2 次，指数退避 | 429 / 5xx 才重试，4xx 直接失败 |

**先在本地做 VAD 去静音再上传**。播客和网课里静音/音乐段落经常占 10–20%，这部分不该付费。

---

## 6. 成本控制

- 按音频时长计费，具体单价以百炼控制台为准（会变，不要写死在文档里）
- 真正的省钱手段是**上传前裁剪**：VAD 去静音 + 跳过片头片尾
- 转写结果按 `content_hash` 缓存，同一音频永不重复转写
- 转写文本入库后，后续所有 LLM 成本与音频无关

对比本地 whisper：云端省去了模型下载（几百 MB 到 3 GB）和 CPU 占用，代价是按时长付费。对**偶尔喂音频**的场景，云端明显更划算；对**批量灌几百小时**的场景，本地更省——所以保留 whisper 作为离线兜底开关，但默认不走。

---

## 7. 术语纠错

技术类音频里，专有名词被听错是常态（"Transformer" → "穿死佛么"）。

转写后必须过一遍**术语替换表**：

```ts
const TERM_FIXES: Array<[RegExp, string]> = [
  [/穿死佛[么嘛]/g, 'Transformer'],
  [/漏拉|罗拉/g, 'LoRA'],
]
```

这张表从已有 `concept_alias` 里自动生成：凡是图里已有的英文概念，把它可能的中文谐音变体作为候选，用强模型定期复核。**不要手工维护**，否则一定会腐坏。

---

## 8. 落库映射

| 数据 | 字段 |
|---|---|
| 音频总时长 | `source.duration_ms` |
| 原始文件 | `source.raw_path`（本地缓存，不删） |
| 转写全文 | `passage.text`（每块一条 passage） |
| 时间轴 | `passage.start_ms` / `passage.end_ms` |
| 溯源 | `claim.quote` 相对 passage 的字符偏移 |

于是「点 claim → 跳到 12:34」的完整路径是：

```
claim.quote_start
  → 定位到 passage 内的字符位置
  → passage.start_ms + (字符占比 × 块时长)
  → 音频播放器 seek
```

---

## 9. 实现清单

- [ ] `providers/asr.ts`：`transcribe(buffer, mime) → { text, provider, model, costEstimate }`
- [ ] 兼容模式 + 原生兜底，两条都失败时合并错误
- [ ] 解码 → 16k mono PCM → WAV 编码器
- [ ] VAD 去静音 + 静音处切块
- [ ] 并发池（2–3）+ 429/5xx 退避重试
- [ ] 术语替换
- [ ] 写 passage（带 start_ms / end_ms）
- [ ] whisper 离线兜底（可选依赖，懒加载）
