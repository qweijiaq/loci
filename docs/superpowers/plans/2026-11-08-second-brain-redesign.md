# 第二大脑重设计 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把现有的「知识树 / 概念图谱」产品改成「收件箱 + 单篇导读 + 跨篇问答」的第二大脑。

**Architecture:** 保留现有的 Electron + `node:sqlite` + 采集适配器 + claim/quote 证据层 + 后台队列。新增按资源的 `digest`（结构化导读）、收件箱查询、带作用域的问答、问答历史与笔记层；移除知识树、主题单元、概念关系作为主界面。

**Tech Stack:** TypeScript, Electron, React, `node:sqlite`, FTS5, Vite, Vitest, 现有 AI SDK 连接层。

**Spec:** `docs/superpowers/specs/2026-11-07-second-brain-redesign-design.md`

## Global Constraints

- 原文、passage、claim 永不丢失；任何生成内容不得写入证据层。
- 导读和答案中的「事实 / 学习点」必须绑定 claim id；绑不上就不展示。
- 处理状态只能是：`raw`（仅原文）、`processing`（处理中）、`ready`（已消化）、`failed`（失败）。
- 没有配置模型时，新内容停在 `raw`，不标 `failed`。
- 所有控件继续使用 `src/renderer/components/controls.tsx` 里的自定义组件，不新增原生 `<select>`、数字步进器或 `confirm()`。
- 每批改动完成后运行：`npx vitest run`、`npm run typecheck`、`npm run build`。
- 涉及界面的改动完成后运行 `npm run ui-smoke`，并重启一次 Electron：`npm run app:restart`。
- 旧数据一共 3 条，直接后台全量重跑；不保留长期「旧版导读」状态。

## Review Focus

- 处理失败时，原文是否仍然可搜、可打开、可重试（不能只剩标题）。
- 长 PDF / 长视频是否会截断，导读是否在内容不完整时仍然自信地写结论。
- 中文两字词是否能用关键词搜到（FTS 的 unicode61 + 应用层二元组切分）。
- 单篇问答是否真的只检索本篇；扩展相关篇时是否标清 `[本篇]` / `[相关]`。
- 多选对比少于 2 条时是否给出明确提示，而不是编造对比。
- 生成内容是否混进证据层，或回答只引用另一个回答。
- 旧数据升级是否会重复入队、卡在 `processing`、或消耗额度而用户不知情。
- 全局快捷键是否会把非 URL 的剪贴板内容误存。
- 删除资源时，问答历史、笔记引用、后台任务是否留下悬空数据。

---

## Task 1: 数据模型：状态、导读、问答历史、笔记

**Files:**
- Modify: `db/schema.sql`
- Modify: `src/core/db/db.ts`
- Modify: `src/shared/models.ts`
- Create: `tests/schema-v2.test.ts`

**Interfaces:**
- Produces:
  - `source.status TEXT NOT NULL DEFAULT 'raw'`，取值 `raw|processing|ready|failed`
  - `source.status_error TEXT`
  - `source.digest TEXT`（JSON）
  - `source.digest_model TEXT`
  - `source.digest_version TEXT`
  - `source.processed_at INTEGER`
  - `source.opened_at INTEGER`
  - 表 `qa_thread (id, source_id, title, created_at, updated_at)`
  - 表 `qa_message (id, thread_id, role, content, citations, model, created_at)`
  - 表 `note (id, title, body, source_ids, thread_id, created_at, updated_at)`
  - 类型 `SourceStatus`, `DigestItem`, `SourceDigest`

- [ ] **Step 1: 写失败的 schema 测试**

创建 `tests/schema-v2.test.ts`：用 `openDb(':memory:')` 打开库，断言：
- `PRAGMA table_info(source)` 包含 `status`、`digest`、`processed_at`。
- `sqlite_master` 中存在 `qa_thread`、`qa_message`、`note`。
- 新插入的 source 默认 `status = 'raw'`。

Run: `npx vitest run tests/schema-v2.test.ts -v`
Expected: FAIL，缺少列/表。

- [ ] **Step 2: 在 schema.sql 中加列和表**

在 `source` 定义中加上述列；在文件末尾加三张表及索引：

```sql
CREATE TABLE IF NOT EXISTS qa_thread (
    id          TEXT PRIMARY KEY,
    source_id   TEXT REFERENCES source(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS qa_thread_updated_idx ON qa_thread (updated_at DESC);

CREATE TABLE IF NOT EXISTS qa_message (
    id          TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL REFERENCES qa_thread(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('user','assistant')),
    content     TEXT NOT NULL,
    citations   TEXT NOT NULL DEFAULT '[]',
    model       TEXT,
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS qa_message_thread_idx ON qa_message (thread_id, created_at);

CREATE TABLE IF NOT EXISTS note (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL,
    source_ids  TEXT NOT NULL DEFAULT '[]',
    thread_id   TEXT REFERENCES qa_thread(id) ON DELETE SET NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS note_updated_idx ON note (updated_at DESC);
```

- [ ] **Step 3: 在 db.ts 的 migrate() 中给旧库加列**

沿用现有 `add(name, type)` helper，给 `source` 加：
`status TEXT NOT NULL DEFAULT 'raw'`、`status_error TEXT`、`digest TEXT`、`digest_model TEXT`、`digest_version TEXT`、`processed_at INTEGER`、`opened_at INTEGER`。

- [ ] **Step 4: 加 TypeScript 类型**

在 `src/shared/models.ts` 加：

```ts
export type SourceStatus = 'raw' | 'processing' | 'ready' | 'failed'

export interface DigestItem {
  text: string
  claimIds: string[]
}

export interface SourceDigest {
  tldr: string
  learnings: DigestItem[]
  facts: DigestItem[]
  opinions: DigestItem[]
  limitations: string[]
  worthReading: 'summary_only' | 'read_original'
  readingMinutes: number
  suggestedQuestions: string[]
}
```

在 `SourceSummary` 上加可选字段：

```ts
status?: SourceStatus
digest?: SourceDigest | null
```

- [ ] **Step 5: 跑测试**

Run: `npx vitest run tests/schema-v2.test.ts -v`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add db/schema.sql src/core/db/db.ts src/shared/models.ts tests/schema-v2.test.ts
git commit -m "feat: add source status, digest, qa thread and note tables"
```

---

## Task 2: 结构化导读生成与引用校验

**Files:**
- Create: `src/core/pipeline/digest.ts`
- Create: `tests/digest.test.ts`
- Modify: `src/shared/models.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface DigestOptions {
    runtime: AiRuntime
    modelRef: string
    demoMode?: boolean
    generateJson?: typeof generateJson // 测试注入
    onModelChange?: (from: string, to: string, error: unknown) => void
  }
  export function validateDigest(
    sourceClaimIds: Set<string>,
    raw: unknown,
  ): SourceDigest | null
  export async function generateDigest(
    db: Db,
    sourceId: string,
    options: DigestOptions,
  ): Promise<SourceDigest | null>
  ```
- `generateDigest` 成功后写 `source.digest`、`source.digest_model`、`source.digest_version = 'digest@v1'`、`source.processed_at`。

- [ ] **Step 1: 写 validateDigest 的失败测试**

`tests/digest.test.ts`：
- 合法输入保留所有条目。
- `learnings` 里 `claimIds` 含不存在的 id → 该条被丢弃。
- 所有条目都被丢弃 → 返回 `null`。
- `suggestedQuestions` 为空 → 补 3 条通用问题。

Run: `npx vitest run tests/digest.test.ts -v`
Expected: FAIL，模块不存在。

- [ ] **Step 2: 实现 validateDigest**

规则：
- `tldr` 为空 → `null`。
- 每条 `learnings/facts/opinions` 至少 1 个合法 claimId；非法 id 过滤；过滤后为空则丢弃该条。
- `limitations` 保留非空字符串，最多 4 条。
- `worthReading` 只接受 `summary_only | read_original`，否则默认 `summary_only`。
- `readingMinutes` 取正整数，最小 1。
- `suggestedQuestions` 过滤空串；不足 3 条时补：
  - `这篇的核心结论是什么？`
  - `哪些说法有原文依据？`
  - `这篇和我存过的内容有什么冲突？`

- [ ] **Step 3: 实现 generateDigest**

- 取出该 source 的 claims（`id, text, quote, kind, salience`），按 salience 排序，最多 40 条。
- 没有 claim（少于 2 条）时返回 `null`。
- Prompt 要求模型输出：
  ```json
  {
    "tldr": "3–5 句",
    "learnings": [{"text": "...", "claim_ids": ["..."]}],
    "facts": [{"text": "...", "claim_ids": ["..."]}],
    "opinions": [{"text": "...", "claim_ids": ["..."]}],
    "limitations": ["..."],
    "worth_reading": "summary_only|read_original",
    "reading_minutes": 8,
    "suggested_questions": ["..."]
  }
  ```
- 要求：事实/数据必须带 claim id；区分作者观点；信息量不足时直说；不要写「本文」。
- 用 zod 解析，再交给 `validateDigest`。
- 校验失败或模型失败 → 返回 `null`，不写库。

- [ ] **Step 4: 测试生成失败与成功**

用 `options.generateJson` 注入假实现：
- 成功：写入 `source.digest`，`digest_version = 'digest@v1'`。
- 抛错：返回 `null`，`source.digest` 仍为 `null`。

Run: `npx vitest run tests/digest.test.ts -v`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/pipeline/digest.ts src/shared/models.ts tests/digest.test.ts
git commit -m "feat: generate structured citation-bound digest"
```

---

## Task 3: 处理状态与入库流水线

**Files:**
- Modify: `src/core/pipeline/ingest.ts`
- Create: `tests/ingest-status.test.ts`

**Interfaces:**
- Consumes: `generateDigest`
- Produces: `ingestDoc` 开始时把 `source.status` 设为 `processing`；结束时按结果写 `ready/raw/failed`。
- 停止调用 `buildTopicUnitsForSource` 和 `summarizeSource`。

- [ ] **Step 1: 写状态测试**

`tests/ingest-status.test.ts` 使用临时 DB + demoMode：
- demo ingest 成功后：`status = 'raw'`（没有模型，不生成导读）。
- 模型生成导读成功（注入 digest 假函数或在测试中直接走 `generateDigest` 的注入路径）：`status = 'ready'`。
- 解析失败（传入不存在的文件路径 / 空文本）：`status = 'failed'`，`status_error` 非空。

Run: `npx vitest run tests/ingest-status.test.ts -v`
Expected: FAIL。

- [ ] **Step 2: 加状态 helper**

在 `src/core/pipeline/ingest.ts` 内部加：

```ts
function setStatus(db: Db, sourceId: string, status: SourceStatus, error?: string): void {
  db.run(
    'UPDATE source SET status = ?, status_error = ?, processed_at = ? WHERE id = ?',
    status,
    error ?? null,
    status === 'processing' ? null : Date.now(),
    sourceId,
  )
}
```

- [ ] **Step 3: 在 ingestDoc 中接入**

- source 创建后立即 `setStatus(...,'processing')`。
- `ingest` 的 per-doc catch 里：如果 source 已创建，`setStatus(...,'failed', message)`。
- 抽取完成后：
  - `ctx.demoMode` 或没有可用模型 → `setStatus(...,'raw')`。
  - 否则调用 `generateDigest`：成功 → `setStatus(...,'ready')`；失败 → `setStatus(...,'raw', '导读生成失败')`。
- 删除对 `buildTopicUnitsForSource`、`buildUnitsForConcepts`、`summarizeSource` 的调用。
- 保留 `claimsKept` 等 receipt 字段；新增 `digest: boolean`（可选）。

- [ ] **Step 4: 跑状态测试**

Run: `npx vitest run tests/ingest-status.test.ts -v`
Expected: PASS。

- [ ] **Step 5: 跑全量测试**

Run: `npx vitest run`
Expected: 所有测试通过；如果旧测试断言 `units` 或 `summary`，同步改为断言 `digest` 或删除相关断言。

- [ ] **Step 6: Commit**

```bash
git add src/core/pipeline/ingest.ts tests/ingest-status.test.ts
git commit -m "feat: process status machine and digest in ingest"
```

---

## Task 4: 收件箱查询、关键词搜索、相关篇

**Files:**
- Create: `src/core/query/inbox.ts`
- Create: `tests/inbox.test.ts`
- Modify: `src/core/query/read.ts`
- Modify: `src/shared/models.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface InboxItem extends SourceSummary {
    status: SourceStatus
    snippet?: string
    unread: boolean
  }
  export interface RelatedSource {
    id: string
    title: string
    reason: string
    score: number
  }
  export function listInbox(
    db: Db,
    options?: { query?: string; status?: SourceStatus; limit?: number },
  ): InboxItem[]
  export function searchInbox(db: Db, query: string, limit?: number): InboxItem[]
  export function itemDetail(db: Db, id: string): {
    item: InboxItem | null
    claims: ClaimEvidence[]
    passages: Array<{
      id: string
      text: string
      sectionPath: string[]
      page: number | null
      startMs: number | null
    }>
    related: RelatedSource[]
  }
  export function relatedSources(db: Db, sourceId: string, limit?: number): RelatedSource[]
  ```

- [ ] **Step 1: 写失败测试**

`tests/inbox.test.ts`：
- 插入 3 个 source（不同 `fetched_at`、status），`listInbox` 按时间倒序。
- `status: 'ready'` 过滤只返回 ready。
- 中文关键词（两字词）能从 `passage_fts` 搜到，并返回 snippet。
- 两个 source 共享 concept 时，`relatedSources` 返回对方，reason 含共同概念名。
- 删除 source 后相关篇不再返回它。

Run: `npx vitest run tests/inbox.test.ts -v`
Expected: FAIL。

- [ ] **Step 2: 扩展 read.ts 的 source 查询**

在 `SOURCE_SELECT` / `SourceRow` / `mapSource` 中加入 `status`、`status_error`、`digest`、`digest_model`、`processed_at`、`opened_at`，并解析 `digest` JSON。

- [ ] **Step 3: 实现 listInbox / searchInbox**

- 先查 `source`（标题、状态、时间、digest）。
- `query` 非空时走 `passage_fts`：
  ```sql
  SELECT passage_id FROM passage_fts WHERE passage_fts MATCH ? ORDER BY bm25(passage_fts) LIMIT 100
  ```
  再 join passage → source，按 source 去重，取第一条命中 passage 前后 80 字做 snippet。
- FTS 不可用或没有命中时退回 `title LIKE` / `passage.text LIKE`。
- `unread` = `opened_at IS NULL`。

- [ ] **Step 4: 实现 relatedSources**

按共享 concept 数量排序：

```sql
SELECT s.id, s.title, COUNT(DISTINCT m2.concept_id) AS overlap
FROM concept_source cs
...
```

项目里没有 `concept_source`，用现成表：

```sql
SELECT s.id, s.title, COUNT(DISTINCT m2.concept_id) AS overlap
FROM mention m1
JOIN claim c1 ON c1.id = m1.claim_id
JOIN passage p1 ON p1.id = c1.passage_id
JOIN mention m2 ON m2.concept_id = m1.concept_id
JOIN claim c2 ON c2.id = m2.claim_id
JOIN passage p2 ON p2.id = c2.passage_id
JOIN source s ON s.id = p2.source_id
WHERE p1.source_id = ? AND p2.source_id <> ?
GROUP BY s.id
ORDER BY overlap DESC
LIMIT ?
```

Reason 取共享概念名的前 2 个：`共同主题：X、Y`。没有共享概念时，用标题 FTS 的命中数作为弱相关，`reason = '标题相关'`。

- [ ] **Step 5: 实现 itemDetail**

返回 `item`、该 source 的 `loadEvidence` claims、该 source 的 passages（`id, text, section_path, page, start_ms`）、`relatedSources`。同时把 `opened_at` 更新为当前时间（打开即视为已读）。注意：`opened_at` 只用于 UI 未读点，不代表用户读完了原文。

- [ ] **Step 6: 跑测试**

Run: `npx vitest run tests/inbox.test.ts -v`
Expected: PASS。

- [ ] **Step 7: Commit**

```bash
git add src/core/query/inbox.ts src/core/query/read.ts src/shared/models.ts tests/inbox.test.ts
git commit -m "feat: inbox listing, keyword search and related sources"
```

---

## Task 5: 带作用域的问答（本篇 / 相关篇 / 多选）

**Files:**
- Modify: `src/core/query/ask.ts`
- Modify: `src/shared/models.ts`
- Create: `tests/ask-scope.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface AskScope {
    sourceId?: string
    sourceIds?: string[]
    includeRelated?: boolean
  }
  export async function ask(
    question: string,
    ctx: AskContext,
    scope?: AskScope,
  ): Promise<AskResult>
  export async function streamAnswer(
    question: string,
    ctx: AskContext,
    onEvent: (event: StreamEvent) => void,
    scope?: AskScope,
  ): Promise<void>
  ```
- `ClaimEvidence` 增加 `scope?: 'primary' | 'related'`。
- `AskResult` 增加 `scopeSources?: { id: string; title: string; relation: 'primary' | 'related' }[]`。

- [ ] **Step 1: 写作用域测试**

`tests/ask-scope.test.ts`：
- 两个 source，各 2 条 claim；`scope: { sourceId: A }` 只返回 A 的 claim，全部标 `primary`。
- `scope: { sourceId: A, includeRelated: true }` 返回 A + 与 A 共享概念的 B，B 标 `related`。
- `scope: { sourceIds: [A, B] }` 只返回这两个 source 的 claim。
- 空 scope 保持现有全局行为。

Run: `npx vitest run tests/ask-scope.test.ts -v`
Expected: FAIL。

- [ ] **Step 2: 改 retrieve**

`retrieve(db, question, scope?)`：
- `sourceIds` 非空：只在这些 source 的 claim 里排序。
- `sourceId` 非空：先只取该 source 的 claim；`includeRelated` 为 true 时，把 `relatedSources` 的 claim 也加入候选，并记录 relation。
- 没有 scope：保持现有全局检索。
- 返回 `Ranked & { relation: 'primary'|'related' }[]`。

- [ ] **Step 3: 改 ask / streamAnswer**

- 证据按 relation 写入 `ClaimEvidence.scope`。
- Prompt 增加：
  - 「如果引用了其他来源，必须在该句后面标 [related]；本篇标 [primary]。」
  - 「只依据给定的证据；没有证据就说明缺什么。」
- Demo / 无模型路径同样带上 relation。
- 返回 `scopeSources`：按 source 去重，标 relation。

- [ ] **Step 4: 多选对比**

新增 `compare` 入口（可以复用 `ask`）：
```ts
export async function compareSources(
  db: Db,
  ctx: AskContext,
  sourceIds: string[],
): Promise<AskResult>
```
内部用固定问题：
`请对比这些资料：共同点、关键分歧、各自结论、哪篇更值得读。`
scope = `{ sourceIds }`。
少于 2 个 id 时抛错 `至少选择 2 条资料才能对比`。

- [ ] **Step 5: 跑测试**

Run: `npx vitest run tests/ask-scope.test.ts -v`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add src/core/query/ask.ts src/shared/models.ts tests/ask-scope.test.ts
git commit -m "feat: scoped ask with primary/related evidence"
```

---

## Task 6: 问答历史与笔记

**Files:**
- Create: `src/core/query/threads.ts`
- Create: `tests/threads.test.ts`
- Modify: `src/shared/models.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ThreadSummary {
    id: string
    title: string
    sourceId: string | null
    updatedAt: number
    messageCount: number
  }
  export interface ThreadMessage {
    id: string
    role: 'user' | 'assistant'
    content: string
    citations: ClaimEvidence[]
    model: string | null
    createdAt: number
  }
  export function createThread(db: Db, input: { title: string; sourceId?: string }): string
  export function appendMessage(
    db: Db,
    threadId: string,
    input: {
      role: 'user' | 'assistant'
      content: string
      citations?: ClaimEvidence[]
      model?: string
    },
  ): string
  export function listThreads(db: Db, limit?: number): ThreadSummary[]
  export function getThread(db: Db, id: string): { thread: ThreadSummary; messages: ThreadMessage[] } | null
  export function saveNote(
    db: Db,
    input: { title: string; body: string; sourceIds?: string[]; threadId?: string },
  ): string
  export function listNotes(db: Db, limit?: number): NoteSummary[]
  ```
- `NoteSummary`: `{ id, title, body, sourceIds, threadId, updatedAt }`

- [ ] **Step 1: 写失败测试**

`tests/threads.test.ts`：
- 创建 thread → 追加 user/assistant 消息 → 顺序正确。
- `listThreads` 按 `updated_at` 倒序，`messageCount` 正确。
- 保存笔记后 `listNotes` 能读到，`sourceIds` 是数组。
- 删除 source 后 thread 的 `source_id` 变 NULL，消息保留。

Run: `npx vitest run tests/threads.test.ts -v`
Expected: FAIL。

- [ ] **Step 2: 实现 threads.ts**

- `createThread` 写入 `qa_thread`，title 为空时用第一条问题的前 30 字。
- `appendMessage` 写入 `qa_message`，并把 thread `updated_at` 更新。
- `citations` 用 JSON 字符串存储。
- `saveNote` 写入 `note`，`source_ids` 用 JSON 数组。
- `listThreads` 用子查询统计消息数。

- [ ] **Step 3: 笔记参与检索（只作为辅助）**

- 新增 `searchNotes(db, query, limit)`：标题/正文 LIKE 或 FTS。
- 在 `ask` 的上下文中，笔记最多取 2 条，标 `来自你之前的笔记`，且不能作为唯一依据。
- 若答案只引用了笔记、没有任何 claim，返回 `sufficient: false`，并把 missing 写成「这个结论来自你之前的笔记，建议回到原文确认」。

- [ ] **Step 4: 跑测试**

Run: `npx vitest run tests/threads.test.ts -v`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/query/threads.ts src/shared/models.ts tests/threads.test.ts
git commit -m "feat: qa threads and notes"
```

---

## Task 7: IPC 与 preload API

**Files:**
- Modify: `src/shared/protocol.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/main/index.ts`

**Interfaces:**
- Produces `KgApi` 新增：
  ```ts
  inbox(options?: { query?: string; status?: string; limit?: number }): Promise<InboxItem[]>
  searchInbox(query: string): Promise<InboxItem[]>
  itemDetail(id: string): Promise<{ item: InboxItem | null; claims: ClaimEvidence[]; related: RelatedSource[] }>
  askInScope(question: string, scope?: AskScope): Promise<number>
  compareSources(sourceIds: string[]): Promise<number>
  threads(): Promise<ThreadSummary[]>
  thread(id: string): Promise<{ thread: ThreadSummary; messages: ThreadMessage[] } | null>
  saveNote(input: { title: string; body: string; sourceIds?: string[]; threadId?: string }): Promise<string>
  notes(): Promise<NoteSummary[]>
  ```
- `IPC` 增加对应常量。
- `ingest` / `retrySource` 保持不变（队列已实现）。

- [ ] **Step 1: 更新 protocol.ts**

加类型与方法签名；`KgApi.ask` 保留，新增 `askInScope`。

- [ ] **Step 2: 更新 preload**

逐个映射 `ipcRenderer.invoke`，`onAskEvent` 保持。

- [ ] **Step 3: 更新 main/index.ts**

- 注册 `IPC.inbox`、`IPC.searchInbox`、`IPC.itemDetail`、`IPC.compareSources`、`IPC.threads`、`IPC.thread`、`IPC.saveNote`、`IPC.notes`。
- `askInScope` 复用现有流式逻辑，传入 scope。
- 旧的 `knowledgeTree` / `unitDetail` / `relations` handler 先保留，Task 12 再删。

- [ ] **Step 4: 类型检查**

Run: `npm run typecheck`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add src/shared/protocol.ts src/preload/index.ts src/main/index.ts
git commit -m "feat: inbox, scoped ask, threads and notes IPC"
```

---

## Task 8: 首页收件箱

**Files:**
- Modify: `src/renderer/App.tsx`
- Create: `src/renderer/components/InboxView.tsx`
- Modify: `src/renderer/styles.css`
- Modify: `src/main/index.ts`（UI smoke 选择器）

**Interfaces:**
- `InboxView` props：`{ onOpenItem(id: string): void; onOpenSettings(): void; onAsk(question: string, scope?: AskScope): void; refreshKey: number }`

- [ ] **Step 1: 写 UI smoke 断言（先失败）**

在 `--ui-smoke` 里增加：
- `.inbox-composer` 存在。
- `.inbox-search` 存在。
- `.inbox-row` 数量 > 0。
- 勾选两条 `.inbox-check` 后 `.compare-bar` 出现。

Run: `npm run ui-smoke`
Expected: FAIL，找不到选择器。

- [ ] **Step 2: 改 App 导航（过渡状态）**

- 默认 tab 改为 `inbox`，新增 `收件箱` 导航项。
- 暂时保留旧的 `提问` / `知识` 导航项和组件，直到 Task 10/11 替换；否则 Task 8 会引用尚不存在的组件。
- `onOpenItem` 用一个 `view` 状态渲染 `ItemView`（Task 9 创建前先用占位）。
- Task 10 把 `提问` 换成 `问答`、把 `知识` 换成 `笔记`；Task 11 删除旧组件。

- [ ] **Step 3: 实现 InboxView 顶部**

- 大输入框：粘贴 URL / 长文本；Enter 存入。
- 两个模式按钮：`存下` / `问问`。
- 文件按钮：`选择文件` / `选择文件夹` / `从剪贴板`。
- 搜索框：`input` 事件 300ms 防抖，调用 `searchInbox`；空查询恢复 `inbox()`。
- 状态筛选：`全部 / 仅原文 / 处理中 / 已消化 / 失败`。

- [ ] **Step 4: 实现列表**

- 每行：勾选框、标题、来源、状态、时间、一句话摘要（digest.tldr 第一句）。
- 未读点：`opened_at` 为空时显示圆点。
- 失败行显示错误和「重试」。
- 点击行打开 ItemView；勾选不打开。

- [ ] **Step 5: 多选对比栏**

- 选中 ≥2 时显示 `已选 N 条 [对比] [取消]`。
- 点对比调用 `window.kg.compareSources(ids)`，跳转答案页。

- [ ] **Step 6: 跑 UI smoke**

Run: `npm run build && npm run ui-smoke`
Expected: PASS。

- [ ] **Step 7: 重启应用**

Run: `npm run app:restart`
Expected: 窗口显示新首页。

- [ ] **Step 8: Commit**

```bash
git add src/renderer/App.tsx src/renderer/components/InboxView.tsx src/renderer/styles.css src/main/index.ts
git commit -m "feat: inbox home with capture, search and multi-select"
```

---

## Task 9: 单篇页

**Files:**
- Create: `src/renderer/components/ItemView.tsx`
- Modify: `src/renderer/App.tsx`
- Modify: `src/renderer/styles.css`
- Modify: `src/main/index.ts`（UI smoke）

**Interfaces:**
- `ItemView` props：`{ sourceId: string; onBack(): void; onAsk(question: string, scope: AskScope): void }`
- 数据：`window.kg.itemDetail(sourceId)`。

- [ ] **Step 1: 写 UI smoke 断言（先失败）**

先在 `runUiSmoke` 的种子数据里，把第一条 source 改成 `status = 'ready'` 并写入一份固定的 `digest` JSON（tldr、learnings、facts、suggestedQuestions 各 1–2 条），否则 demo 数据没有导读，无法验证单篇页。

打开第一条 `.inbox-row` 后：
- `.digest-tldr` 存在且非空。
- `.digest-learning` 数量 ≥ 1。
- `.suggested-question` 数量 ≥ 1。
- 点 `.suggested-question` 触发 `onAsk`（可 mock 为答案页出现）。

Run: `npm run ui-smoke`
Expected: FAIL。

- [ ] **Step 2: 实现结构**

按顺序渲染：
1. 标题、来源、保存时间、原文时长、状态
2. `讲了什么` — `digest.tldr`
3. `值得学习` — `learnings`，每条带引用角标
4. `可复用的事实 / 数据` — `facts`
5. `作者的观点（不是事实）` — `opinions`
6. `局限` — `limitations`
7. `值不值得读原文` — `worthReading` 徽章
8. `你可能想问` — `suggestedQuestions` 按钮
9. `就这一篇继续问` — 输入框 + 提交
10. `相关` — `related` 列表
11. `原文` — 折叠区，使用 `itemDetail.passages` 显示段落文本与高亮

- [ ] **Step 3: 引用角标**

- 点击 claim 角标 → `EvidenceDrawer` 打开该 claim。
- 每条 learning/fact/opinion 的 claimIds 去重后编号。
- 没有 claimIds 的条目理论上不会出现（Task 2 已过滤）；若出现，不渲染。

- [ ] **Step 4: 状态处理**

- `status = processing`：显示处理中提示，原文区仍可展开。
- `status = raw`：显示「还没生成导读」+ 重试按钮。
- `status = failed`：显示错误 + 重试。
- 原文区始终可用。

- [ ] **Step 5: 跑 UI smoke**

Run: `npm run ui-smoke`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add src/renderer/components/ItemView.tsx src/renderer/App.tsx src/renderer/styles.css src/main/index.ts
git commit -m "feat: item digest page with citations and suggested questions"
```

---

## Task 10: 答案页与问答历史

**Files:**
- Create: `src/renderer/components/AnswerView.tsx`
- Create: `src/renderer/components/ThreadsView.tsx`
- Create: `src/renderer/components/NotesView.tsx`
- Modify: `src/renderer/App.tsx`
- Modify: `src/renderer/styles.css`
- Modify: `src/main/index.ts`（UI smoke）

**Interfaces:**
- `AnswerView` props：`{ question: string; scope?: AskScope; onBack(): void; onFollowUp(question: string, scope?: AskScope): void }`
- 订阅 `window.kg.onAskEvent`，按 `seq` 过滤。

- [ ] **Step 1: 写 UI smoke 断言（先失败）**

- 首页点「问问」输入问题后，`.answer-body` 出现。
- `.answer-evidence` 至少 1 条。
- 证据带 `[本篇]` 或 `[相关]` 标签。
- `.save-note` 按钮存在。

Run: `npm run ui-smoke`
Expected: FAIL。

- [ ] **Step 2: 实现答案页**

- 顶部：问题、作用域开关（单篇问答时显示「只看这一篇」）。
- 正文：流式渲染 Markdown 文本（纯文本 + 段落即可，不引入新依赖）。
- 依据：按来源分组，显示 `[本篇]` / `[相关]`、引用、来源标题。
- 冲突：如果同一主题出现相反说法，用 `.conflict-box` 并列。
- 底部：`保存为笔记`、`继续追问` 输入框、3 个建议追问。

- [ ] **Step 3: 保存为笔记**

- 点击调用 `window.kg.saveNote({ title, body, sourceIds, threadId })`。
- 保存后按钮变「已保存」，可在笔记页看到。

- [ ] **Step 4: 实现 ThreadsView / NotesView**

- ThreadsView：历史问答列表，点击打开只读答案页，可继续追问。
- NotesView：笔记列表，点击展开正文与引用。
- 导航「问答」「笔记」指向这两个页面。

- [ ] **Step 5: 跑 UI smoke**

Run: `npm run ui-smoke`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add src/renderer/components/AnswerView.tsx src/renderer/components/ThreadsView.tsx src/renderer/components/NotesView.tsx src/renderer/App.tsx src/renderer/styles.css src/main/index.ts
git commit -m "feat: answer page, qa history and notes"
```

---

## Task 11: 删除旧界面与旧管线

**Files:**
- Delete: `src/renderer/components/FeedView.tsx`
- Delete: `src/renderer/components/AskView.tsx`
- Delete: `src/renderer/components/KnowledgeView.tsx`
- Modify: `src/renderer/App.tsx`
- Modify: `src/main/index.ts`
- Modify: `src/shared/protocol.ts`
- Modify: `src/preload/index.ts`
- Delete/Stop: `src/core/pipeline/topics.ts`, `src/core/pipeline/units.ts`（如果不再被引用）
- Delete/Stop: `src/core/query/tree.ts`（如果不再被引用）

- [ ] **Step 1: 删除导航与路由**

App.tsx 只保留 `收件箱 / 问答 / 笔记 / 设置`；移除 `feed/ask/knowledge` 组件引用。

- [ ] **Step 2: 删除 IPC 与 preload**

移除 `knowledgeTree`、`unitDetail`、`relations`、`coverage`、`claims`（如果新界面不再使用）。
保留删除资源、重试、后台任务、设置。

- [ ] **Step 3: 删除旧管线**

- `ingest.ts` 不再引用 `topics.ts` / `units.ts` / `summarize.ts`。
- `delete-resource.ts` 删除对 `rebuildTopicUnits`、`buildUnitsForConcepts` 的调用。
- 如果 `backfill.ts` 只服务旧导读，改为 `upgradeLegacySources`（Task 12）或删除。

- [ ] **Step 4: 清理死代码**

Run: `npx tsc -p tsconfig.node.json --noUnusedLocals`（如项目未开启，用 `grep` 确认无引用后删除）。
Expected: 无未使用导入。

- [ ] **Step 5: 跑全量验证**

Run: `npx vitest run && npm run typecheck && npm run build && npm run ui-smoke`
Expected: 全部 PASS。

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "refactor: remove legacy knowledge tree UI and topic pipeline"
```

---

## Task 12: 旧数据升级

**Files:**
- Modify: `src/main/index.ts`
- Modify: `src/main/settings.ts`
- Modify: `src/shared/protocol.ts`
- Create: `src/core/pipeline/legacy-upgrade.ts`
- Create: `tests/legacy-upgrade.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function listLegacySources(db: Db): Array<{ id: string; title: string | null }>
  export async function upgradeLegacySource(
    db: Db,
    sourceId: string,
    options: { runtime: AiRuntime; modelRef: string },
  ): Promise<{ ok: boolean }>
  ```

- [ ] **Step 1: 写测试**

`tests/legacy-upgrade.test.ts`：
- 插入一个 `digest IS NULL` 的 source。
- `listLegacySources` 返回它。
- 升级成功后 `status = 'ready'`，`digest` 非空。
- 重复调用不重复写入（幂等）。

Run: `npx vitest run tests/legacy-upgrade.test.ts -v`
Expected: FAIL。

- [ ] **Step 2: 实现升级**

- 读取该 source 的 claims；调用 `generateDigest`。
- 成功 → `status = 'ready'`；失败 → `status = 'raw'`，`status_error = '导读生成失败'`。
- 不重新抽取 claims（旧 claim 已保留）；只补导读。
- 如果旧 source 没有 claim，先重跑 ingest（复用 `retrySource` 逻辑）。

- [ ] **Step 3: 启动时升级**

- 在 main 的 `whenReady` 后：`const legacy = listLegacySources(db)`；如果非空，向队列加入升级任务（复用现有 job 队列）。
- settings 增加 `legacyUpgradedAt: number | null`（同时更新 `PublicSettings` 类型），升级完成后写入；避免每次启动重复扫描。
- 在后台任务面板显示「升级旧数据（N）」。

- [ ] **Step 4: 跑测试 + 手动验证**

Run: `npx vitest run tests/legacy-upgrade.test.ts -v`
Expected: PASS。

启动应用，确认 3 条旧数据变成 `ready`，原文仍在。

- [ ] **Step 5: Commit**

```bash
git add src/core/pipeline/legacy-upgrade.ts src/main/index.ts src/main/settings.ts tests/legacy-upgrade.test.ts
git commit -m "feat: upgrade legacy sources to structured digest"
```

---

## Task 13: 全局快捷键采集

**Files:**
- Modify: `src/main/index.ts`
- Modify: `src/shared/protocol.ts`（如设置里需要开关）
- Modify: `src/main/settings.ts`

**Interfaces:**
- 快捷键：`CommandOrControl+Shift+K`
- 行为：读取剪贴板 → 如果是 http(s) URL → 入队 ingest；否则系统通知「剪贴板里没有链接」。

- [ ] **Step 1: 注册快捷键**

在 `whenReady` 后：

```ts
globalShortcut.register('CommandOrControl+Shift+K', () => {
  const value = clipboard.readText().trim()
  if (!/^https?:\/\//i.test(value)) {
    new Notification({ title: '没有找到链接', body: '剪贴板里不是网页链接' }).show()
    return
  }
  enqueueIngest({ kind: 'url', url: value })
  new Notification({ title: '已存入收件箱', body: value }).show()
})
```

- [ ] **Step 2: 退出时注销**

`app.on('will-quit', () => globalShortcut.unregisterAll())`。

- [ ] **Step 3: 设置页显示快捷键**

在设置里加一行只读提示：`⌘⇧K 存入剪贴板链接`。不做自定义快捷键（第一版）。

- [ ] **Step 4: 手动验证**

复制一个网页链接 → 按快捷键 → 收件箱出现新条目；复制普通文字 → 按快捷键 → 通知提示没有链接。

- [ ] **Step 5: Commit**

```bash
git add src/main/index.ts src/main/settings.ts src/shared/protocol.ts
git commit -m "feat: global shortcut to capture clipboard URL"
```

---

## Task 14: 平台适配优先级

**Files:**
- Modify: `src/core/ingest/*`（现有适配器）
- Create/Modify: `tests/fixtures/*`
- Create: `tests/adapters.test.ts`

**Interfaces:**
- 不改变 `IngestInput`；只补平台解析和测试。

- [ ] **Step 1: 微信公众号 / 普通网页**

- 用 `renderPage` 抓取 HTML 后，确保 Readability/cheerio 保留：
  - 标题
  - 正文段落
  - 图片（至少保留 URL）
  - 代码块（保留为文本）
- 用本地 fixture HTML 写测试，断言 passage 数 > 0、标题正确、代码块内容存在。

- [ ] **Step 2: PDF / 本地文件 / 截图**

- PDF：现有 `unpdf`，测试一个两页 fixture，断言两页都被切分。
- 截图：图片默认 OCR 关闭；如果用户存截图，需要能提取文字。第一版在设置里增加「图片 OCR」开关，默认关闭；关闭时只保存图片并在收件箱提示「未提取文字」。
- 测试：图片 ingest 不报错；OCR 开启时（mock）产生 passage。

- [ ] **Step 3: B站 / YouTube**

- 优先抓字幕；抓不到时走 ASR（现有 `asr` 配置）。
- 测试：用本地 fixture 字幕文件验证解析；视频 URL 在无字幕时进入 ASR 分支（mock ASR）。
- 失败时 `status = 'failed'`，错误写清「没有字幕，也未配置语音转写」。

- [ ] **Step 4: 跑测试**

Run: `npx vitest run tests/adapters.test.ts -v`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add src/core/ingest tests/adapters.test.ts tests/fixtures
git commit -m "feat: adapter coverage for wechat, pdf, screenshots and video"
```

---

## Self-Review

- **Spec coverage:** 收件箱、单篇导读、单篇问答、跨篇问答、多选对比、关键词搜索、预生成问题、问答历史/笔记、旧数据升级、快捷键采集、平台优先级均有任务覆盖。
- **Status machine:** Task 1/3/12 覆盖 `raw/processing/ready/failed` 与部分成功规则。
- **Trust:** Task 2/5/6 覆盖引用校验、推断、冲突并列、笔记不作为唯一依据。
- **Removal:** Task 11 覆盖旧界面与旧管线清理。
- **Tests:** 每个核心模块有单元测试；UI 有 smoke。
- **Open item:** Task 14 的截图 OCR 默认值需要实现时确认；当前决定是默认关闭，关闭时明确提示未提取文字。

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-11-08-second-brain-redesign.md`.

Two execution approaches:

- **Subagent-driven** — a fresh subagent implements each task and a fresh reviewer checks it before the next one starts, then a whole-branch review at the end. Most thorough; costs a fresh context per task and per review.
- **Native** — I implement every task myself in this session, then one fresh reviewer checks the whole branch. Cheapest and fastest; no independent review until the end. Runs well with a mid-tier session model, since the plan carries the design.

For this plan I recommend **Native**, because the tasks are tightly coupled through the same few files (`ingest.ts`, `ask.ts`, `main/index.ts`, `App.tsx`) and a fresh subagent per task would spend most of its context re-learning those interfaces.
