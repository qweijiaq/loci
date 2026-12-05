import { describe, expect, it } from 'vitest'

import {
  cosine,
  fromBlob,
  normalize,
  pickEmbeddingProvider,
  toBlob,
} from '../src/core/ai/embeddings.js'
import { openDb } from '../src/core/db/db.js'
import { retrieve } from '../src/core/query/ask.js'

function seedClaim(db: ReturnType<typeof openDb>): void {
  const now = Date.now()
  db.run(
    `INSERT INTO source (id, uri, kind, title, fetched_at, content_hash, raw_path, created_at)
     VALUES ('s1','paste://embedding','text','向量资料',?, 'h-embedding', '/tmp/embedding', ?)`,
    now,
    now,
  )
  db.run(
    `INSERT INTO extraction_run (id, source_id, stage, provider, model, prompt_version, code_version, started_at)
     VALUES ('r1','s1','extract','mock','mock','extract@v2','local',?)`,
    now,
  )
  db.run(
    `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
     VALUES ('p1','s1',0,'和问题字面完全无关的一段话。','无关 一段话',0,14,?)`,
    now,
  )
  db.run(
    `INSERT INTO claim (id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
       kind, confidence, salience, derivation_depth, fingerprint, embedding, embedding_model, embedding_at, created_at)
     VALUES ('c1','p1','r1','和问题字面完全无关的一段话。',0,14,'和问题字面完全无关的一段话。','无关 一段话',
       'fact',0.9,0.9,0,'fp-embed',?,'test:embedding',?,?)`,
    toBlob(new Float32Array([1, 0, 0])),
    now,
    now,
  )

}

describe('embeddings', () => {
  it('normalizes and computes cosine similarity', () => {
    const a = normalize(new Float32Array([3, 4]))
    expect(a[0]).toBeCloseTo(0.6)
    expect(a[1]).toBeCloseTo(0.8)
    expect(cosine(a, a)).toBeCloseTo(1)
    expect(cosine(a, new Float32Array([0, 1]))).toBeCloseTo(0.8)
  })

  it('round-trips vectors through blobs', () => {
    const vector = new Float32Array([0.1, 0.2, 0.3])
    const restored = fromBlob(toBlob(vector))
    expect(Array.from(restored)).toEqual(Array.from(vector))
  })

  it('picks an Alibaba embedding provider', () => {
    const provider = pickEmbeddingProvider({
      connections: [
        {
          name: 'my-api',
          provider: 'alibaba',
          apiKey: 'sk-test',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        },
      ],
    })
    expect(provider?.modelRef).toBe('my-api:text-embedding-v3')
  })

  it('uses vector similarity when the question has no lexical overlap', () => {
    const db = openDb(':memory:')
    seedClaim(db)

    const ranked = retrieve(
      db,
      '一个完全没有出现过的问法',
      { sourceIds: ['s1'] },
      new Float32Array([1, 0, 0]),
    )
    expect(ranked[0]?.claimId).toBe('c1')
    db.close()
  })
})
