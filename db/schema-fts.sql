-- ============================================================
-- 全文检索（FTS5）
--
-- 只在运行环境支持 FTS5 时加载。Electron 内置的 SQLite 支持；
-- 某些 Node 构建不支持，此时检索退回 LIKE。
--
-- 分词策略：应用层预切分 CJK 二元组 + 拉丁词，写入 search_text。
-- FTS 只负责索引，不用 trigram（它匹配不了两字中文词）。
-- ============================================================

PRAGMA trusted_schema = ON;

CREATE VIRTUAL TABLE IF NOT EXISTS passage_fts USING fts5(
    passage_id UNINDEXED,
    search_text,
    tokenize = 'unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS claim_fts USING fts5(
    claim_id UNINDEXED,
    search_text,
    tokenize = 'unicode61'
);

-- 触发器：保持 FTS 与主表同步
DROP TRIGGER IF EXISTS passage_ai;
DROP TRIGGER IF EXISTS passage_ad;
DROP TRIGGER IF EXISTS passage_au;
DROP TRIGGER IF EXISTS claim_ai;
DROP TRIGGER IF EXISTS claim_ad;
DROP TRIGGER IF EXISTS claim_au;

CREATE TRIGGER passage_ai AFTER INSERT ON passage BEGIN
    INSERT INTO passage_fts(passage_id, search_text) VALUES (new.id, new.search_text);
END;

CREATE TRIGGER passage_ad AFTER DELETE ON passage BEGIN
    DELETE FROM passage_fts WHERE passage_id = old.id;
END;

CREATE TRIGGER passage_au AFTER UPDATE OF search_text ON passage BEGIN
    DELETE FROM passage_fts WHERE passage_id = old.id;
    INSERT INTO passage_fts(passage_id, search_text) VALUES (new.id, new.search_text);
END;

CREATE TRIGGER claim_ai AFTER INSERT ON claim BEGIN
    INSERT INTO claim_fts(claim_id, search_text) VALUES (new.id, new.search_text);
END;

CREATE TRIGGER claim_ad AFTER DELETE ON claim BEGIN
    DELETE FROM claim_fts WHERE claim_id = old.id;
END;

CREATE TRIGGER claim_au AFTER UPDATE OF search_text ON claim BEGIN
    DELETE FROM claim_fts WHERE claim_id = old.id;
    INSERT INTO claim_fts(claim_id, search_text) VALUES (new.id, new.search_text);
END;
