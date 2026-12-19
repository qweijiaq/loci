-- ============================================================
-- 个人知识图谱 · SQLite Schema
--
-- 目标运行环境：Electron 主进程 / utilityProcess，Node 22+
-- 驱动：better-sqlite3
--
-- 设计原则：
--   1. append-only：抽取产物只追加，用 superseded_by 做版本链
--   2. 全链路溯源：edge → claim → quote → passage → source
--   3. 分层存储 + 视图裁剪：全量入库，显著度只影响默认视图
--   4. 体系即资源：system 可固化为 synthesis source，递归进入流水线
--      同时必须防止自我佐证膨胀（见 source_ancestor / corroboration）
--
-- 类型约定：
--   · 时间统一 INTEGER（Unix 毫秒），排序与比较都直接可用
--   · 布尔统一 INTEGER（0/1），带 CHECK 约束
--   · 数组统一 TEXT（JSON），例如 section_path = '["第三章","3.2"]'
--   · 向量统一 BLOB（Float32Array 的小端字节），ANN 索引见 schema-vec.sql
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
-- 允许触发器操作 FTS5 虚拟表（部分 SQLite 构建默认关闭）
PRAGMA trusted_schema = ON;

-- ------------------------------------------------------------
-- 1. 资源层
-- ------------------------------------------------------------

CREATE TABLE source (
    id                TEXT PRIMARY KEY,                      -- ULID
    uri               TEXT NOT NULL,
    kind              TEXT NOT NULL,                         -- web|pdf|epub|video|audio|note|repo|rss|email
    title             TEXT,
    title_zh          TEXT,                                  -- 外文标题的中文展示名
    author            TEXT,
    published_at      INTEGER,
    fetched_at        INTEGER NOT NULL,
    content_hash      TEXT NOT NULL,                         -- sha256(规范化文本)
    raw_path          TEXT NOT NULL,                         -- 本地文件路径或对象存储 key
    lang              TEXT,
    trust             REAL NOT NULL DEFAULT 0.6,
    quality           TEXT NOT NULL DEFAULT 'ok',            -- ok|low_quality|unresolved
    duration_ms       INTEGER,                              -- 音视频总时长（其他类型为 NULL）
    summary           TEXT,                                  -- 资源级 AI 摘要
    summary_zh        TEXT,                                  -- 外文摘要的中文展示
    translated_at     INTEGER,                               -- 中文释义补全时间
    translate_model   TEXT,
    translate_attempts INTEGER NOT NULL DEFAULT 0,
    translate_error   TEXT,
    takeaways         TEXT,                                  -- JSON 数组：值得学习的要点
    summary_model     TEXT,                                  -- 生成摘要用的模型
    is_synthesis      INTEGER NOT NULL DEFAULT 0,            -- 由体系固化而来（非原始资源）
    derivation_depth  INTEGER NOT NULL DEFAULT 0,            -- 0=原始资源, 1=一轮总结, ...
    meta              TEXT NOT NULL DEFAULT '{}',
    status            TEXT NOT NULL DEFAULT 'raw',           -- raw|processing|ready|failed
    status_error      TEXT,                                  -- 最近一次处理失败原因
    digest            TEXT,                                  -- JSON：结构化导读（SourceDigest）
    digest_model      TEXT,                                  -- 生成导读用的模型
    digest_version    TEXT,                                  -- 导读 prompt/schema 版本
    report            TEXT,                                  -- JSON：中文精读报告（主交付物）
    report_model      TEXT,
    report_version    TEXT,
    report_generated_at INTEGER,
    report_error      TEXT,
    transcript_clean  TEXT,                                  -- 音视频：模型整理的连贯转写（修碎片/错字/专名）
    transcript_clean_at INTEGER,
    body_override     TEXT,                                  -- 用户手改后的正文（所有类型通用，优先于转写/片段）
    body_edited_at    INTEGER,                               -- 正文最后一次手改时间；非空表示正文已被用户编辑
    digest_edited_at  INTEGER,                               -- 导读最后一次手改时间；非空表示导读被用户编辑
    report_edited_at  INTEGER,                               -- 精读报告最后一次手改时间
    processed_at      INTEGER,                               -- 最近一次处理结束时间
    opened_at         INTEGER,                               -- 最近一次打开时间（未读点用）
    removed_at        INTEGER,                               -- 软删除时间；超过保留期才物理清退
    created_at        INTEGER NOT NULL,
    CHECK (is_synthesis IN (0,1)),
    CHECK (quality IN ('ok','low_quality','unresolved')),
    CHECK (derivation_depth >= 0)
);
CREATE INDEX source_hash_idx ON source (content_hash);
CREATE INDEX source_kind_idx ON source (kind, fetched_at DESC);
CREATE UNIQUE INDEX source_uri_hash_uniq ON source (uri, content_hash);


-- ------------------------------------------------------------
-- 2. 片段层
-- ------------------------------------------------------------

CREATE TABLE passage (
    id            TEXT PRIMARY KEY,
    source_id     TEXT NOT NULL REFERENCES source(id),
    seq           INTEGER NOT NULL,
    text          TEXT NOT NULL,
    search_text   TEXT NOT NULL DEFAULT '',                  -- tokenize(text).join(' ')，供 FTS 使用
    char_start    INTEGER NOT NULL,
    char_end      INTEGER NOT NULL,
    start_ms      INTEGER,                                   -- 音视频片段的起始毫秒（文字资源为 NULL）
    end_ms        INTEGER,                                   -- 音视频片段的结束毫秒
    page          INTEGER,                                   -- PDF 页码 / 幻灯片序号
    modality      TEXT NOT NULL DEFAULT 'text',              -- text|image|table|formula|frame|code|subtitle
    asset_path    TEXT,                                      -- 抽出的图片/视频帧，落盘供回溯
    asset_desc    TEXT,                                      -- 视觉模型对该图的结构化描述
    section_path  TEXT NOT NULL DEFAULT '[]',                -- JSON array
    token_count   INTEGER,
    embedding     BLOB,
    created_at    INTEGER NOT NULL,
    CHECK (modality IN ('text','image','table','formula','frame','code','subtitle'))
);
CREATE INDEX passage_source_idx ON passage (source_id, seq);

-- 全文检索（FTS5）见 db/schema-fts.sql：
-- 只有运行环境支持 FTS5 时才加载；不支持时检索退回 LIKE。



-- ------------------------------------------------------------
-- 3. 抽取运行记录（重跑 / 版本对比 / 成本核算）
-- ------------------------------------------------------------

CREATE TABLE extraction_run (
    id              TEXT PRIMARY KEY,
    source_id       TEXT NOT NULL REFERENCES source(id),
    stage           TEXT NOT NULL,                           -- normalize|segment|extract|canonicalize|link|fuse
    provider        TEXT NOT NULL,                           -- anthropic|openai|deepseek|...
    model           TEXT NOT NULL,
    prompt_version  TEXT NOT NULL,
    code_version    TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'running',         -- running|ok|failed|partial
    error           TEXT,
    cost_usd        REAL,
    tokens_in       INTEGER,
    tokens_out      INTEGER,
    started_at      INTEGER NOT NULL,
    finished_at     INTEGER,
    CHECK (status IN ('running','ok','failed','partial'))
);
CREATE INDEX extraction_run_source_idx ON extraction_run (source_id, stage, started_at DESC);


-- ------------------------------------------------------------
-- 4. 断言层（知识点）
-- ------------------------------------------------------------

CREATE TABLE claim (
    id                TEXT PRIMARY KEY,
    passage_id        TEXT NOT NULL REFERENCES passage(id),
    run_id            TEXT NOT NULL REFERENCES extraction_run(id),

    quote             TEXT NOT NULL,                         -- ★ 原文逐字子串，代码层已校验
    quote_start       INTEGER NOT NULL,                      -- 相对 passage.text 的偏移
    quote_end         INTEGER NOT NULL,

    text              TEXT NOT NULL,                         -- 去上下文化后的规范化陈述
    search_text       TEXT NOT NULL DEFAULT '',              -- tokenize(text).join(' ')，供 FTS 使用
    kind              TEXT NOT NULL,
    confidence        REAL NOT NULL DEFAULT 0.5,
    salience          REAL NOT NULL DEFAULT 0.5,
    derivation_depth  INTEGER NOT NULL DEFAULT 0,
    lang              TEXT,
    embedding         BLOB,

    evidence          TEXT,                                  -- JSON：合并后的全部原文依据
    embedding_model   TEXT,                                  -- 生成向量的模型
    embedding_at      INTEGER,                               -- 向量生成时间
    fingerprint       TEXT NOT NULL,                         -- sha1(规范化 text)
    superseded_by     TEXT REFERENCES claim(id),
    created_at        INTEGER NOT NULL,

    CHECK (kind IN ('fact','definition','procedure','causal','opinion','quantity','event'))
);
CREATE INDEX claim_passage_idx     ON claim (passage_id);
CREATE INDEX claim_fingerprint_idx ON claim (fingerprint);
CREATE INDEX claim_live_idx        ON claim (id) WHERE superseded_by IS NULL;

-- 全文检索（FTS5）见 db/schema-fts.sql



-- ------------------------------------------------------------
-- 5. 概念层
-- ------------------------------------------------------------

CREATE TABLE concept (
    id              TEXT PRIMARY KEY,
    canonical_name  TEXT NOT NULL,
    type            TEXT,                                    -- person|org|theory|method|artifact|metric|event|term
    description     TEXT,
    embedding       BLOB,
    tier            TEXT NOT NULL DEFAULT 'peripheral',      -- core|peripheral（只影响默认视图）
    salience        REAL NOT NULL DEFAULT 0.5,
    mastery         REAL NOT NULL DEFAULT 0.0,
    pinned          INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL DEFAULT 'active',          -- active|merged|archived
    merged_into     TEXT REFERENCES concept(id),
    created_at      INTEGER NOT NULL,
    CHECK (tier IN ('core','peripheral')),
    CHECK (status IN ('active','merged','archived')),
    CHECK (pinned IN (0,1))
);
CREATE INDEX concept_active_idx ON concept (id) WHERE status = 'active';
CREATE INDEX concept_name_idx   ON concept (canonical_name);

-- 别名：不做全局唯一（必须支持多义词）
CREATE TABLE concept_alias (
    id          TEXT PRIMARY KEY,
    concept_id  TEXT NOT NULL REFERENCES concept(id) ON DELETE CASCADE,
    alias       TEXT NOT NULL,
    lang        TEXT,
    origin      TEXT NOT NULL DEFAULT 'llm',                 -- manual|llm|import
    confidence  REAL NOT NULL DEFAULT 1.0,
    created_at  INTEGER NOT NULL
);
CREATE INDEX concept_alias_lookup_idx  ON concept_alias (lower(alias));
CREATE INDEX concept_alias_concept_idx ON concept_alias (concept_id);

-- 提及：抽取的原始输出。concept_id 为空 = 未达准入阈值
CREATE TABLE mention (
    id          TEXT PRIMARY KEY,
    claim_id    TEXT NOT NULL REFERENCES claim(id) ON DELETE CASCADE,
    surface     TEXT NOT NULL,
    concept_id  TEXT REFERENCES concept(id),
    type        TEXT,
    role        TEXT,                                        -- subject|object|context
    confidence  REAL NOT NULL DEFAULT 0.5,
    created_at  INTEGER NOT NULL
);
CREATE INDEX mention_claim_idx      ON mention (claim_id);
CREATE INDEX mention_concept_idx    ON mention (concept_id);
CREATE INDEX mention_unresolved_idx ON mention (id) WHERE concept_id IS NULL;

CREATE VIEW claim_concept AS
    SELECT claim_id, concept_id, role, MIN(confidence) AS confidence
    FROM mention
    WHERE concept_id IS NOT NULL
    GROUP BY claim_id, concept_id, role;

-- 知识槽位覆盖度（派生表，可随时重算）
CREATE TABLE concept_coverage (
    concept_id    TEXT NOT NULL REFERENCES concept(id) ON DELETE CASCADE,
    slot          TEXT NOT NULL,
    filled        INTEGER NOT NULL DEFAULT 0,
    claim_count   INTEGER NOT NULL DEFAULT 0,
    source_count  INTEGER NOT NULL DEFAULT 0,
    updated_at    INTEGER NOT NULL,
    PRIMARY KEY (concept_id, slot),
    CHECK (slot IN ('definition','mechanism','procedure','evidence','case','controversy')),
    CHECK (filled IN (0,1))
);

-- 合并审计日志
CREATE TABLE merge_log (
    id             TEXT PRIMARY KEY,
    action         TEXT NOT NULL,                            -- merge|split|alias_add|promote
    from_concept   TEXT REFERENCES concept(id),
    into_concept   TEXT REFERENCES concept(id),
    reason         TEXT,
    actor          TEXT NOT NULL DEFAULT 'system',
    created_at     INTEGER NOT NULL
);
CREATE INDEX merge_log_target_idx ON merge_log (into_concept, created_at DESC);


-- ------------------------------------------------------------
-- 6. 关系层
-- ------------------------------------------------------------

CREATE TABLE edge (
    id              TEXT PRIMARY KEY,
    src_concept_id  TEXT NOT NULL REFERENCES concept(id),
    dst_concept_id  TEXT NOT NULL REFERENCES concept(id),
    rel             TEXT NOT NULL,
    claim_id        TEXT NOT NULL REFERENCES claim(id),      -- ★ 证据
    confidence      REAL NOT NULL DEFAULT 0.5,
    status          TEXT NOT NULL DEFAULT 'active',          -- active|pending|rejected|disputed
    verified_by     TEXT,
    created_at      INTEGER NOT NULL,

    CHECK (rel IN (
        'is_a','part_of','causes','enables','prerequisite_of',
        'instance_of','similar_to','contradicts','measured_by','authored_by')),
    CHECK (src_concept_id <> dst_concept_id),
    CHECK (status IN ('active','pending','rejected','disputed'))
);
CREATE UNIQUE INDEX edge_evidence_uniq ON edge (src_concept_id, dst_concept_id, rel, claim_id);
CREATE INDEX edge_src_idx    ON edge (src_concept_id) WHERE status = 'active';
CREATE INDEX edge_dst_idx    ON edge (dst_concept_id) WHERE status = 'active';
CREATE INDEX edge_active_idx ON edge (rel, created_at DESC) WHERE status = 'active';


-- 佐证：同一条 claim 被多个来源支持 → 提升置信度
-- ★ 独立性判定：若两个 source 在 source_ancestor 上互为祖先/后代，
--   它们只能算 1 份独立证据（防止"总结再总结"造成的自我佐证膨胀）
CREATE TABLE corroboration (
    claim_id     TEXT NOT NULL REFERENCES claim(id) ON DELETE CASCADE,
    source_id    TEXT NOT NULL REFERENCES source(id),
    passage_id   TEXT REFERENCES passage(id),
    added_at     INTEGER NOT NULL,
    PRIMARY KEY (claim_id, source_id)
);
CREATE INDEX corroboration_source_idx ON corroboration (source_id);


-- 冲突：永不覆盖，两条都留，交给人裁决
CREATE TABLE contradiction (
    id           TEXT PRIMARY KEY,
    claim_a      TEXT NOT NULL REFERENCES claim(id),
    claim_b      TEXT NOT NULL REFERENCES claim(id),
    concept_id   TEXT REFERENCES concept(id),
    reason       TEXT,
    confidence   REAL NOT NULL DEFAULT 0.5,
    status       TEXT NOT NULL DEFAULT 'open',               -- open|resolved_a|resolved_b|both_valid|ignored
    resolved_by  TEXT,
    resolved_at  INTEGER,
    created_at   INTEGER NOT NULL,
    CHECK (claim_a < claim_b),
    CHECK (status IN ('open','resolved_a','resolved_b','both_valid','ignored'))
);
CREATE UNIQUE INDEX contradiction_uniq ON contradiction (claim_a, claim_b);
CREATE INDEX contradiction_open_idx ON contradiction (created_at DESC) WHERE status = 'open';


-- ------------------------------------------------------------
-- 6.5 体系层（system）
--
-- 体系是一等实体：可多对多归属、可嵌套、可固化为资源再摄入。
-- 它不是分类树 —— 同一批资源可以按不同视角组织成多个体系。
-- ------------------------------------------------------------

CREATE TABLE system (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    scope               TEXT,
    kind                TEXT NOT NULL DEFAULT 'topic',       -- topic|method|period|person|question|meta
    perspective         TEXT,                                -- 按时间 / 按方法 / 按问题…
    origin              TEXT NOT NULL DEFAULT 'ai',          -- ai|user|import
    level               INTEGER NOT NULL DEFAULT 1,
    confidence          REAL NOT NULL DEFAULT 0.5,
    synthesis_source_id TEXT REFERENCES source(id),
    status              TEXT NOT NULL DEFAULT 'draft',       -- draft|active|archived
    created_at          INTEGER NOT NULL,
    CHECK (kind IN ('topic','method','period','person','question','meta')),
    CHECK (status IN ('draft','active','archived'))
);

-- 多对多成员：member_id 是多态引用，无法用外键约束，需在应用层保证完整性
CREATE TABLE system_member (
    system_id   TEXT NOT NULL REFERENCES system(id) ON DELETE CASCADE,
    member_type TEXT NOT NULL,                               -- source|claim|concept|system
    member_id   TEXT NOT NULL,
    weight      REAL NOT NULL DEFAULT 1.0,
    added_by    TEXT NOT NULL DEFAULT 'ai',
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (system_id, member_type, member_id),
    CHECK (member_type IN ('source','claim','concept','system'))
);
CREATE INDEX system_member_ref_idx ON system_member (member_type, member_id);

CREATE VIEW v_system_compose AS
    SELECT system_id AS parent_system, member_id AS child_system, weight
    FROM system_member
    WHERE member_type = 'system';

-- ★ 写入前必须用递归 CTE 检查，禁止成环：
-- WITH RECURSIVE chain(id) AS (
--     SELECT :child
--     UNION
--     SELECT m.member_id FROM system_member m
--     JOIN chain c ON m.system_id = c.id
--     WHERE m.member_type = 'system'
-- )
-- SELECT EXISTS (SELECT 1 FROM chain WHERE id = :parent);   -- 1 = 会成环，拒绝


-- 传递闭包：每个 synthesis 的全部祖先原始资源
CREATE TABLE source_ancestor (
    source_id          TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
    ancestor_source_id TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
    depth              INTEGER NOT NULL,
    PRIMARY KEY (source_id, ancestor_source_id)
);
CREATE INDEX source_ancestor_anc_idx ON source_ancestor (ancestor_source_id);


-- ------------------------------------------------------------
-- 7. 个人化层
-- ------------------------------------------------------------

CREATE TABLE review_item (
    id          TEXT PRIMARY KEY,
    kind        TEXT NOT NULL,                               -- concept_merge|contradiction|edge_low_conf|concept_promote
    ref_id      TEXT NOT NULL,
    payload     TEXT NOT NULL DEFAULT '{}',
    priority    REAL NOT NULL DEFAULT 0.5,
    status      TEXT NOT NULL DEFAULT 'open',                -- open|accepted|rejected
    created_at  INTEGER NOT NULL,
    resolved_at INTEGER,
    CHECK (status IN ('open','accepted','rejected'))
);
CREATE INDEX review_open_idx ON review_item (priority DESC, created_at) WHERE status = 'open';

CREATE TABLE open_question (
    id                TEXT PRIMARY KEY,
    text              TEXT NOT NULL,
    concept_ids       TEXT NOT NULL DEFAULT '[]',            -- JSON array
    missing_hint      TEXT,
    suggested_sources TEXT,
    hit_count         INTEGER NOT NULL DEFAULT 1,
    status            TEXT NOT NULL DEFAULT 'open',          -- open|answered|dismissed
    embedding         BLOB,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL,
    CHECK (status IN ('open','answered','dismissed'))
);
CREATE INDEX open_question_status_idx ON open_question (status, hit_count DESC);

CREATE TABLE review_card (
    id            TEXT PRIMARY KEY,
    concept_id    TEXT REFERENCES concept(id),
    claim_id      TEXT REFERENCES claim(id),
    due_at        INTEGER NOT NULL,
    interval_days REAL NOT NULL DEFAULT 1,
    ease          REAL NOT NULL DEFAULT 2.5,
    lapses        INTEGER NOT NULL DEFAULT 0,
    last_seen_at  INTEGER,
    created_at    INTEGER NOT NULL,
    CHECK (concept_id IS NOT NULL OR claim_id IS NOT NULL)
);
CREATE INDEX review_due_idx ON review_card (due_at);


-- ------------------------------------------------------------
-- 8. 任务队列
-- ------------------------------------------------------------

CREATE TABLE job (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    kind         TEXT NOT NULL,                              -- resolve|normalize|segment|extract|link|fuse|verify_edge|systemize
    payload      TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'queued',             -- queued|running|done|failed|dead
    attempts     INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    run_after    INTEGER NOT NULL,
    locked_by    TEXT,
    locked_at    INTEGER,
    last_error   TEXT,
    created_at   INTEGER NOT NULL,
    CHECK (status IN ('queued','running','done','failed','dead'))
);
CREATE INDEX job_claim_idx ON job (kind, run_after) WHERE status = 'queued';

-- 取任务（单进程写入时天然串行；多 worker 时用 BEGIN IMMEDIATE）


-- ------------------------------------------------------------
-- 9. LLM 调用缓存
-- ------------------------------------------------------------

CREATE TABLE llm_cache (
    cache_key     TEXT PRIMARY KEY,                          -- sha256(provider|model|prompt_version|input_hash)
    provider      TEXT NOT NULL,
    model         TEXT NOT NULL,
    response      TEXT NOT NULL,
    tokens_in     INTEGER,
    tokens_out    INTEGER,
    created_at    INTEGER NOT NULL
);


-- ------------------------------------------------------------
-- 10. 常用视图
-- ------------------------------------------------------------

CREATE VIEW v_claim_provenance AS
SELECT c.id            AS claim_id,
       c.text          AS claim_text,
       c.kind,
       c.confidence,
       c.quote,
       p.id            AS passage_id,
       p.text          AS passage_text,
       p.char_start,
       p.char_end,
       p.section_path,
       s.id            AS source_id,
       s.uri,
       s.title,
       s.author,
       s.fetched_at,
       s.content_hash,
       s.trust,
       (SELECT COUNT(DISTINCT cb.source_id) FROM corroboration cb WHERE cb.claim_id = c.id) AS corroboration_count
FROM claim c
JOIN passage p ON p.id = c.passage_id
JOIN source  s ON s.id = p.source_id
WHERE c.superseded_by IS NULL;

-- 体系一览
CREATE VIEW v_system_overview AS
SELECT s.id,
       s.title,
       s.kind,
       s.perspective,
       s.level,
       s.status,
       COUNT(m.member_id) FILTER (WHERE m.member_type = 'source')  AS source_count,
       COUNT(m.member_id) FILTER (WHERE m.member_type = 'concept') AS concept_count,
       COUNT(m.member_id) FILTER (WHERE m.member_type = 'claim')   AS claim_count,
       COUNT(m.member_id) FILTER (WHERE m.member_type = 'system')  AS child_system_count
FROM system s
LEFT JOIN system_member m ON m.system_id = s.id
GROUP BY s.id;

-- 概念覆盖度一览（产品上直接渲染成进度条）
CREATE VIEW v_concept_coverage AS
SELECT c.id,
       c.canonical_name,
       c.tier,
       COUNT(cv.slot) FILTER (WHERE cv.filled = 1) AS filled_slots,
       COUNT(cv.slot)                              AS total_slots,
       ROUND(COUNT(cv.slot) FILTER (WHERE cv.filled = 1) * 1.0 / 6, 2) AS coverage,
       GROUP_CONCAT(cv.slot, ',') FILTER (WHERE cv.filled = 1) AS filled
FROM concept c
LEFT JOIN concept_coverage cv ON cv.concept_id = c.id
WHERE c.status = 'active'
GROUP BY c.id, c.canonical_name, c.tier;

-- 一条带证据的边
CREATE VIEW v_edge_evidence AS
SELECT e.id            AS edge_id,
       e.rel,
       cs.canonical_name AS src_name,
       cd.canonical_name AS dst_name,
       e.confidence,
       e.status,
       c.quote,
       s.uri,
       s.title
FROM edge e
JOIN concept cs ON cs.id = e.src_concept_id
JOIN concept cd ON cd.id = e.dst_concept_id
JOIN claim   c  ON c.id  = e.claim_id
JOIN passage p  ON p.id  = c.passage_id
JOIN source  s  ON s.id  = p.source_id;

-- ------------------------------------------------------------
-- 6.6 主题层 + 知识单元层（阅读单位）
--
-- claim 是证据。
-- topic 是"一章"：把一组讲同一件事的 claim 聚在一起。
-- knowledge_unit 是 topic 下的一段完整说明（3–6 句），每句映射到 claim。
--
-- 只按实体概念（Codex / 表单组件）分单元会退化成名词词典，
-- 所以阅读单位必须落在主题上；概念仍保留，用于索引和关系。
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS topic (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    salience      REAL NOT NULL DEFAULT 0.5,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS topic_name_idx ON topic (name);

CREATE TABLE IF NOT EXISTS topic_claim (
    topic_id   TEXT NOT NULL REFERENCES topic(id) ON DELETE CASCADE,
    claim_id   TEXT NOT NULL REFERENCES claim(id) ON DELETE CASCADE,
    PRIMARY KEY (topic_id, claim_id)
);
CREATE INDEX IF NOT EXISTS topic_claim_claim_idx ON topic_claim (claim_id);

CREATE TABLE IF NOT EXISTS knowledge_unit (
    id            TEXT PRIMARY KEY,
    topic_id      TEXT REFERENCES topic(id) ON DELETE CASCADE,
    concept_id    TEXT REFERENCES concept(id),
    title         TEXT NOT NULL,
    body          TEXT NOT NULL,
    sentences     TEXT NOT NULL DEFAULT '[]',     -- JSON: [{text, claimIds, inferred}]
    epistemic     TEXT NOT NULL DEFAULT 'assertion', -- fact|assertion|opinion|inference
    kind          TEXT NOT NULL DEFAULT 'definition',
    salience      REAL NOT NULL DEFAULT 0.6,
    source_count  INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    CHECK (epistemic IN ('fact','assertion','opinion','inference')),
    CHECK (topic_id IS NOT NULL OR concept_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS unit_concept_idx ON knowledge_unit (concept_id, salience DESC);
CREATE INDEX IF NOT EXISTS unit_topic_idx ON knowledge_unit (topic_id, salience DESC);

CREATE TABLE IF NOT EXISTS knowledge_unit_claim (
    unit_id   TEXT NOT NULL REFERENCES knowledge_unit(id) ON DELETE CASCADE,
    claim_id  TEXT NOT NULL REFERENCES claim(id) ON DELETE CASCADE,
    PRIMARY KEY (unit_id, claim_id)
);
CREATE INDEX IF NOT EXISTS unit_claim_claim_idx ON knowledge_unit_claim (claim_id);


-- ------------------------------------------------------------
-- 11. 问答历史与笔记层（生成内容，永不进入证据层）
-- ------------------------------------------------------------

-- 一次问答会话。source_id 为空表示跨篇问答。
CREATE TABLE IF NOT EXISTS qa_thread (
    id          TEXT PRIMARY KEY,
    source_id   TEXT REFERENCES source(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS qa_thread_updated_idx ON qa_thread (updated_at DESC);

-- 会话中的单条消息。citations 是 JSON 数组（ClaimEvidence）。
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

-- 用户显式保存的笔记。source_ids 是 JSON 数组，thread_id 为来源会话。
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


-- ------------------------------------------------------------
-- 12. 自动发现（AI 主动找资料，生成内容不混入证据层）
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS discovery_run (
    id              TEXT PRIMARY KEY,
    trigger         TEXT NOT NULL,                  -- scheduled|manual
    seed_key        TEXT NOT NULL DEFAULT '',
    seed_question   TEXT NOT NULL DEFAULT '',
    seed_reason     TEXT NOT NULL DEFAULT '',
    queries         TEXT NOT NULL DEFAULT '[]',
    candidate_count INTEGER NOT NULL DEFAULT 0,
    ingested_count  INTEGER NOT NULL DEFAULT 0,
    failed_count    INTEGER NOT NULL DEFAULT 0,
    elapsed_ms      INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS discovery_run_created_idx ON discovery_run (created_at DESC);

CREATE TABLE IF NOT EXISTS discovery_candidate (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL REFERENCES discovery_run(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    title_zh    TEXT,
    url         TEXT NOT NULL,
    source      TEXT NOT NULL DEFAULT '',
    summary     TEXT NOT NULL DEFAULT '',
    summary_zh  TEXT,
    score       REAL NOT NULL DEFAULT 0,
    reason      TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'candidate',  -- candidate|ingested|failed
    ignored     INTEGER NOT NULL DEFAULT 0,         -- 用户手动忽略，不再出现在候选池
    source_id   TEXT REFERENCES source(id) ON DELETE SET NULL,
    created_at  INTEGER NOT NULL,
    CHECK (status IN ('candidate','ingested','failed')),
    CHECK (ignored IN (0,1))
);
CREATE INDEX IF NOT EXISTS discovery_candidate_status_idx
    ON discovery_candidate (status, created_at DESC);
CREATE INDEX IF NOT EXISTS discovery_candidate_run_idx
    ON discovery_candidate (run_id, created_at DESC);

-- 原文段落的中文译文（展示层，不进入证据层）
CREATE TABLE IF NOT EXISTS passage_translation (
    passage_id  TEXT PRIMARY KEY REFERENCES passage(id) ON DELETE CASCADE,
    text        TEXT NOT NULL,
    model       TEXT,
    created_at  INTEGER NOT NULL
);

-- 单篇阅读位置（展示层，不做阅读打卡）
CREATE TABLE IF NOT EXISTS reading_state (
    source_id   TEXT PRIMARY KEY REFERENCES source(id) ON DELETE CASCADE,
    passage_id  TEXT REFERENCES passage(id) ON DELETE SET NULL,
    mode        TEXT NOT NULL DEFAULT 'original',
    updated_at  INTEGER NOT NULL,
    CHECK (mode IN ('original','zh','bilingual'))
);

-- 常用查询索引（自动发现 / 翻译补全 / 阅读位置）
CREATE INDEX IF NOT EXISTS discovery_candidate_pool_idx
    ON discovery_candidate (ignored, status, created_at DESC);
CREATE INDEX IF NOT EXISTS discovery_candidate_url_idx
    ON discovery_candidate (url);
CREATE INDEX IF NOT EXISTS reading_state_updated_idx
    ON reading_state (updated_at DESC);
CREATE INDEX IF NOT EXISTS source_untranslated_idx
    ON source (translated_at) WHERE translated_at IS NULL;

-- 轻量反馈：有用 / 没用。用于后续发现排序，不做打卡。
CREATE TABLE IF NOT EXISTS feedback (    id          TEXT PRIMARY KEY,
    target_type TEXT NOT NULL CHECK (target_type IN ('source','thread','candidate')),
    target_id   TEXT NOT NULL,
    value       INTEGER NOT NULL CHECK (value IN (-1,1)),
    note        TEXT,
    created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS feedback_target_uniq ON feedback (target_type, target_id);

-- 个人判断层（生成内容，永不进入证据层）
-- 每条判断挂在一份资料上；修改即新建版本并把旧版 superseded_by 指向新版。
CREATE TABLE IF NOT EXISTS judgment (
    id            TEXT PRIMARY KEY,
    source_id     TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
    text          TEXT NOT NULL,
    written_at    INTEGER NOT NULL,
    cleared_at    INTEGER,
    superseded_by TEXT REFERENCES judgment(id)
);
CREATE INDEX IF NOT EXISTS judgment_source_idx ON judgment (source_id, written_at DESC);

-- 发散层：系统基于多源证据形成的自主命题与文章
-- evidence 是 claim 引用数组；promote 后的文章以 is_synthesis=1 入库，
-- 可被搜索、但不会作为其他问题的证据（防自我佐证，derivation_depth=1）。
CREATE TABLE IF NOT EXISTS thesis (
    id           TEXT PRIMARY KEY,
    kind         TEXT NOT NULL,                    -- tension | converge | gap
    statement    TEXT NOT NULL,
    statement_fp TEXT NOT NULL,
    evidence     TEXT NOT NULL DEFAULT '[]',       -- JSON: [{claimId, sourceId, sourceTitle, quote, stance}]
    article      TEXT,
    status       TEXT NOT NULL DEFAULT 'candidate',-- candidate | written | approved | rejected
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    CHECK (kind IN ('tension','converge','gap')),
    CHECK (status IN ('candidate','written','approved','rejected'))
);
CREATE INDEX IF NOT EXISTS thesis_status_idx ON thesis (status, updated_at DESC);

-- Local workspace state is part of the library backup.
CREATE TABLE IF NOT EXISTS capture_task (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0, error TEXT
);
CREATE TABLE IF NOT EXISTS workspace_pref (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS writing_draft (
  key TEXT PRIMARY KEY, payload TEXT NOT NULL, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS revision (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL, payload TEXT NOT NULL, saved INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS revision_target ON revision(kind,target,id DESC);
CREATE TRIGGER IF NOT EXISTS note_history BEFORE UPDATE OF title,body ON note
WHEN old.title <> new.title OR old.body <> new.body
BEGIN
  INSERT INTO revision(kind,target,payload,saved)
  VALUES('note',old.id,json_object('title',old.title,'body',old.body,'sourceIds',json(old.source_ids)),old.updated_at);
  DELETE FROM revision WHERE kind='note' AND target=old.id AND id NOT IN
    (SELECT id FROM revision WHERE kind='note' AND target=old.id ORDER BY id DESC LIMIT 30);
END;
CREATE TRIGGER IF NOT EXISTS note_history_delete AFTER DELETE ON note BEGIN
  DELETE FROM revision WHERE kind='note' AND target=old.id;
END;
CREATE TABLE IF NOT EXISTS quote_anchor (
  note_id TEXT REFERENCES note(id) ON DELETE CASCADE, source_id TEXT NOT NULL,
  quote TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(note_id, source_id, quote)
);
CREATE TABLE IF NOT EXISTS reflection (
  source_id TEXT PRIMARY KEY REFERENCES source(id) ON DELETE CASCADE,
  due INTEGER NOT NULL, level INTEGER NOT NULL DEFAULT 0, confidence INTEGER NOT NULL DEFAULT 2,
  support TEXT NOT NULL DEFAULT '', opposition TEXT NOT NULL DEFAULT '', reviewed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dossier (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, goal TEXT NOT NULL, conclusion TEXT NOT NULL,
  disputes TEXT NOT NULL, questions TEXT NOT NULL, ids TEXT NOT NULL, updated INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS model_meter (
  id INTEGER PRIMARY KEY, stamp INTEGER NOT NULL, model TEXT NOT NULL, task TEXT NOT NULL,
  source_id TEXT, input INTEGER, output INTEGER, hit INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS meter_stamp ON model_meter(stamp);
CREATE TABLE IF NOT EXISTS reflection_link (
  owner_id TEXT NOT NULL REFERENCES reflection(source_id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('support','opposition')),
  PRIMARY KEY (owner_id,source_id)
);
