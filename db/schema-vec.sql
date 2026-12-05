-- ============================================================
-- 向量索引（可选，需要 sqlite-vec 扩展）
--
-- 不加载扩展时系统仍可运行：退回对 claim.embedding / concept.embedding
-- 的 BLOB 做精确余弦计算（< 2 万条完全够用，> 5 万条会明显变慢）。
--
-- 加载方式（主进程启动时）：
--   const db = new DatabaseSync(dbPath)
--   db.enableLoadExtension(true)
--   db.loadExtension(sqliteVec.getLoadablePath())
--   db.enableLoadExtension(false)
--
-- 维度必须与 embedding 模型一致。默认 BGE-small-zh-v1.5 = 512。
-- 若改用云端 embedding（1536 / 1024 维），需同步修改并重建索引。
-- ============================================================

CREATE VIRTUAL TABLE vec_claim USING vec0(
    claim_id  TEXT PRIMARY KEY,
    embedding FLOAT[512] DISTANCE_METRIC=cosine
);

CREATE VIRTUAL TABLE vec_concept USING vec0(
    concept_id TEXT PRIMARY KEY,
    embedding  FLOAT[512] DISTANCE_METRIC=cosine
);

CREATE VIRTUAL TABLE vec_passage USING vec0(
    passage_id TEXT PRIMARY KEY,
    embedding  FLOAT[512] DISTANCE_METRIC=cosine
);

-- 写入：INSERT OR REPLACE INTO vec_claim(claim_id, embedding) VALUES (?, ?)
-- 查询：SELECT claim_id, distance FROM vec_claim
--       WHERE embedding MATCH ? AND k = 40
--       ORDER BY distance;
