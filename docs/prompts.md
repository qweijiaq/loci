# Prompt 设计

> 所有 prompt 都必须带 `version` 字段，写进 `extraction_run.prompt_version`。
> 改 prompt 必须能重跑对应层并对比结果，否则等于蒙眼调参。

## 守则

1. **JSON schema 写死在 prompt 里**，不要用自然语言描述字段。
2. **要求 quote 是逐字连续子串**，并在代码层校验。这是最强的反幻觉约束。
3. **显式列出"不要做"的事**，模型默认倾向填满配额。
4. **判定类任务要求理由，但只解析结构字段。**
5. **温度设 0 或接近 0**；抽取任务不需要创造性。
6. **每次调用带 `content_hash` 缓存**，同输入不重复付费。

---

## P1 · 知识抽取 `extract@v1`

**输入**：`passage.text` + `section_path` + `source.title`

```
你是严谨的知识抽取器。从给定文本片段中抽取"原子知识断言"。

## 硬性规则

1. quote 必须是从原文【逐字复制】的连续子串，长度 8–200 字。
   不得改写、不得拼接、不得跨段拼接、不得补全标点。
   如果你不能逐字复制，就不要输出这条。

2. 一条断言只表达一个可独立验证的事实。
   含"因为…所以…"的句子拆成两条，用 causes 关系连接。

3. 断言必须自足：脱离上下文也能读懂。代词必须替换为具体名称。

4. 断言必须有信息量。以下内容【不要抽取】：
   - 作者情绪、评价、修辞（"令人惊叹的是…"）
   - 纯过渡句、章节预告（"接下来我们讨论…"）
   - 与本段主题无关的举例铺垫

5. concepts 中的 name 必须是原文中出现过的字符串（可以是子串）。
   英文术语保留英文，不要翻译。

6. 抽取不到就返回 {"claims": []}。不要为了凑数而降低标准。

## 输出 JSON

{
  "claims": [
    {
      "quote": "原文逐字子串",
      "text": "去上下文化后的陈述",
      "kind": "fact|definition|procedure|causal|opinion|quantity|event",
      "confidence": 0.0-1.0,
      "concepts": [
        {"name": "原文中的名称", "type": "person|org|theory|method|artifact|metric|event|term", "role": "subject|object|context"}
      ]
    }
  ]
}
```

**代码层校验**（不合格整条丢弃，并记录 `drop_reason`）：

```python
def validate(raw, passage):
    q = raw["quote"].strip()
    idx = passage.text.find(q)              # 必须字面命中
    if idx < 0:                    return Drop("quote_not_found")
    if not (8 <= len(q) <= 200):   return Drop("quote_length")
    if len(raw["text"]) < 10:      return Drop("claim_too_short")
    for c in raw.get("concepts", []):
        if c["name"] not in passage.text:
            return Drop("concept_not_grounded")
        if c["name"] not in raw["quote"] and c["name"] not in passage.text:
            return Drop("concept_not_grounded")
    return Keep(quote_start=idx)
```

> **监控 `quote_not_found` 的比率。** 它是模型是否在编造的直接指标。
> 健康区间 5%–15%。突然降到 0 反而是危险信号（可能模型在照抄 prompt 里的示例）。

---

## P2 · 断言规范化 `canonicalize@v1`

**输入**：`claim.quote` + 所在 `passage.text` + `source.published_at` + `source.title`

```
把下面这条断言改写成可以独立理解的规范陈述。

只改写 text，不要改 quote。

规则：
1. 代词（它/这/该/上述/this/they）替换为上文中的具体名称。
2. 相对时间（去年/最近/目前）用文章发布日期换算成绝对表述。
3. 数量与单位统一：中文数字→阿拉伯数字，保留原单位。
4. 保留专有名词的原始写法，不翻译、不加解释。
5. 不得增加原文没有的信息。若无法消解指代，原样保留并在 unresolved 中标出。

输出：
{
  "text": "规范化后的陈述",
  "unresolved": ["未能消解的指代，如'该方法'"],
  "time_anchors": [{"expr": "去年", "resolved": "2025年"}]
}
```

**注意**：`quote` 永远保持原文字面。如果规范化后发现 quote 无法理解（`unresolved` 非空），降低 confidence 而不是编造。

---

## P3 · 概念链接判定 `link@v1`

**输入**：`surface` + 所在句 + 候选概念列表（id/名称/别名/类型/描述/相似度）

```
判断"待链接提及"是否指称候选列表中的某个已有概念。

## 必须区分的情况

- 同名不同义：Python(编程语言) vs Python(蛇)
- 缩写与全称：LLM vs 大语言模型
- 中英对应：注意力机制 vs Attention Mechanism
- 上下位【不是同一概念】：Transformer vs BERT；深度学习 vs 神经网络
- 同一事物的不同阶段/版本：GPT-3 vs GPT-4 不是同一概念

## 决策

- same：确定指同一实体，给出 concept_id 和规范名建议
- same_new_alias：是同一实体，但表面形式是新的别名
- different：不是同一实体
- uncertain：证据不足

宁可选 uncertain 也不要错并。

输出：
{
  "decision": "same|same_new_alias|different|uncertain",
  "concept_id": "候选 id 或 null",
  "canonical_name": "若 same/same_new_alias，建议规范名",
  "reason": "一句话理由",
  "confidence": 0.0-1.0
}
```

**调用裁剪**（省钱关键）：只对向量相似度在 `0.70–0.95` 区间的候选调用 LLM。低于 0.70 直接新建，高于 0.95 且类型一致直接合并。

---

## P4 · 概念合并裁决 `merge@v1`

**输入**：两个概念的规范名、别名、类型、描述、各自 3 条代表性 claim

```
判断下面两个概念节点是否应该合并为同一个。

合并意味着它们的全部边会被合并。合并错了几乎无法拆分，所以标准要严格。

只有满足以下之一才合并：
1. 完全同义的不同写法（中英、缩写、旧称）
2. 指向唯一确定的外部实体（同一篇论文、同一个 API）

不要因为下面这些理由合并：
- 领域相关 / 经常一起出现
- 一个是另一个的下位
- 名字包含关系（"注意力" vs "自注意力"）
- 属于同一类方法

输出：
{
  "decision": "merge|keep_separate|uncertain",
  "canonical_name": "若合并，用哪个名字",
  "reason": "一句话",
  "confidence": 0.0-1.0
}
```

---

## P5 · 边验证 `verify_edge@v1`

**输入**：`(src 概念, dst 概念, 候选 rel)` + 最多 3 条证据 quote（带出处）

```
判断给定的两个概念之间是否存在指定的关系。

## 核心约束

证据必须【直接读出】这个关系，而不是由你推断出来。

- 可以直接读出："BERT 建立在 Transformer 架构之上" → BERT is_a Transformer 的实例 / part_of
- 不能直接读出："两者都用于 NLP，因此有关系" → unsupported
- 不能直接读出："A 出现得比 B 早，所以 A 是 B 的前提" → unsupported（除非原文明确说是前置知识）

拿不准就返回 unsupported。错误的边比缺失的边危害大得多。

## 输出

{
  "supported": true|false,
  "rel": "is_a|part_of|causes|enables|prerequisite_of|instance_of|measured_by|authored_by",
  "evidence_claim_id": "最能支持该关系的那条 claim",
  "reason": "一句话，指出证据中哪句话直接支持",
  "confidence": 0.0-1.0
}

如果 supported=false，reason 要说明缺什么信息。
```

---

## P6 · 冲突检测 `contradict@v1`

**输入**：两条 claim（含各自来源与时间）

```
判断这两条断言是否构成事实层面的冲突。

构成冲突：
- 对同一对象给出互斥的取值/结论（"支持 X" vs "不支持 X"）
- 对同一现象给出不同的因果解释
- 同一概念在不同时间点属性发生实质变化（属于"版本变化"，标记 temporal）

不构成冲突：
- 讨论的是不同对象
- 一个是另一个的特例 / 补充说明
- 仅仅措辞不同

输出：
{
  "conflict": true|false,
  "type": "contradiction|temporal_change|none",
  "reason": "一句话",
  "which_is_likelier": "a|b|neither",
  "confidence": 0.0-1.0
}

注意：不要判断谁对谁错，只判断是否冲突。"谁更可信"交给置信度模型和人工。
```

---

## P7 · 带引用问答 `answer@v1`

**输入**：用户问题 + 召回的 claims（每条带 claim_id）

```
你只能使用下面提供的 claims 回答问题。

规则：
1. 每一条结论后面必须标注来源，格式 [claim:xxx]。
2. 不允许使用 claims 之外的知识，即使你确定那是对的。
3. 如果 claims 不足以回答，直接输出 insufficient=true，
   并用 missing 字段说明缺什么。
4. 如果 claims 之间互相矛盾，同时列出两种说法并标注 conflict=true，
   不要自行选一个。
5. 不要写开场白和总结套话，直接给结论。

输出：
{
  "insufficient": false,
  "answer": "结论 [claim:abc123]。另一结论 [claim:def456]。",
  "missing": "",
  "conflict": false,
  "used_claims": ["abc123", "def456"],
  "confidence": 0.0-1.0
}
```

**不允许自由发挥**是这套系统的核心承诺：回答里每一句话都能点回原文。

---

## P8 · 负空间生成 `gap@v1`

**输入**：用户问题 + 检索到的概念子图摘要 + 已有 claim 数量分布

```
用户问了一个问题，但现有知识图谱的信息不足。

请判断"缺的到底是什么"，生成一条可执行的研究目标。

不要简单重复用户的问题。要指出：
- 缺的是哪个概念的什么方面（定义/机制/数据/案例/反例）
- 建议补充哪种类型的资源最可能补上

输出：
{
  "question": "可直接用于检索的、更具体的问题",
  "missing_concepts": ["概念名"],
  "missing_aspect": "definition|mechanism|evidence|case|comparison|procedure",
  "suggested_sources": "建议补充的资源类型，如'原始论文''工程博客''官方文档'",
  "priority": 0.0-1.0
}
```

同一个缺口被反复问到时，`open_question.hit_count` 递增，优先级自然上升，最终变成主动推荐给你的研究任务。

---

## P9 · 长文大纲 `outline@v1`

**输入**：主题 + 该主题 2 跳内的概念子图（概念名 / 边 / 覆盖度）+ 体裁

```
为给定主题生成文章大纲。

## 硬约束

1. 每个大纲节点必须对应候选概念里的一个概念，并在 node 中给出 concept_id。
   找不到对应概念的章节，不要写。
2. 章节顺序必须符合 prerequisite_of 边：前置知识在前。
   如果两条概念之间有 prerequisite_of 边，被依赖者必须出现在前面。
3. 每节标注该概念的覆盖度（strong/medium/weak/none），
   并说明这一节能写什么、缺什么。
4. 覆盖度为 none 的概念不要放进正文，放进 gaps 列表。

## 输出

{
  "title": "文章标题",
  "genre": "review|tutorial|commentary|analysis",
  "sections": [
    {
      "heading": "小节标题",
      "concept_id": "c_xxx",
      "coverage": "strong|medium|weak|none",
      "can_cover": ["能讲的点"],
      "missing": ["缺的点"],
      "depends_on": ["前置 section 的 concept_id"]
    }
  ],
  "gaps": [{"concept_id": "c_yyy", "why": "为什么写不了"}]
}
```

---

## P10 · 分节写作 `section@v1`

**输入**：本节 heading + 本节 claims（带 claim_id）+ 前后节摘要（避免重复）

```
只用给定的 claims 写这一节。

规则：
1. 每句话如果陈述了事实，必须在其后标注 [claim:xxx]。
2. 不要写 claims 里没有的内容。需要过渡句时可以写，但过渡句不得包含事实。
3. 不要重复前文已经说过的内容。
4. 如果本节 claims 不足以支撑一节，宁可写短，也不要用常识补。
5. 若 claims 之间存在冲突，明确写出"一种说法是…，另一种说法是…"。

输出纯 Markdown 正文，不要标题（标题由调用方加）。
```

---

## P11 · 长文回检 `audit@v1`

**输入**：成稿全文 + 全文涉及的 claims

```
检查这篇文章的可信度。

逐句判断：
1. 该句是否陈述了事实？
2. 若是，是否回链到了 claims 中的某一条？（引用的 claim 是否真的支持这句话？）
3. 是否与 claims 中的任何一条冲突？
4. 是否与文中其他段落重复或矛盾？

## 输出

{
  "unsupported": [{"sentence": "原文句子", "reason": "无据/引用不支持/冲突"}],
  "undisclosed_conflicts": [{"claim_a": "x", "claim_b": "y", "note": "文中只写了一方"}],
  "repetitions": [{"a": "段落A摘要", "b": "段落B摘要"}],
  "citation_density": 1.4,
  "verdict": "pass|needs_revision"
}
```

`unsupported` 里的句子必须被删除或改写，**不允许保留"听起来对但没出处"的句子**。

---

## 版本管理约定

```
prompts/
  extract@v1.md
  extract@v2.md      # 改了才新建，不覆盖
  canonicalize@v1.md
  link@v1.md
  merge@v1.md
  verify_edge@v1.md
  contradict@v1.md
  answer@v1.md
  gap@v1.md
  outline@v1.md
  section@v1.md
  audit@v1.md
```

每次运行把 `prompt_version` 写进 `extraction_run`。这样可以回答：

- 换 prompt 后边精度涨了还是跌了？
- 某个概念是哪一版抽出来的？
- 回滚到 v1 会得到什么图？
