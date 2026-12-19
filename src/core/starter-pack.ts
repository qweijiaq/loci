import type { Db } from './db/db.js'
import type { ReportDoc, SourceDigest } from '../shared/models.js'

export interface StarterPackResult {
  added: number
  total: number
  firstSourceId: string
}

interface StarterSourceSpec {
  id: string
  uri: string
  title: string
  author: string
  summary: string
  passages: Array<{ id: string; text: string }>
  claims: Array<{
    id: string
    passageId: string
    quote: string
    text: string
    kind: 'fact' | 'opinion' | 'procedure' | 'causal' | 'definition'
    concepts: Array<{ id: string; surface: string; role: 'subject' | 'object' }>
  }>
  digest: SourceDigest
  report: ReportDoc
}

const STARTER_CONCEPTS = [
  {
    id: 'starter_concept_standards',
    name: '判断标准',
    type: 'method',
    description: '把隐含的质量标尺写成明确可核对的规则，让团队或个人在做取舍时有共同依据。',
  },
  {
    id: 'starter_concept_reading',
    name: '深度阅读',
    type: 'method',
    description: '从被动浏览转为带着问题拆解结构、核对出处并沉淀为可用笔记的阅读方式。',
  },
] as const

const STARTER_SOURCES: StarterSourceSpec[] = [
  {
    id: 'starter_team_standards',
    uri: 'starter://team-judgment-standards',
    title: '团队扩张时，怎样帮新人掌握判断标准',
    author: '忆所示例 · 组织协作',
    summary: '把「什么算做对了」和做决定的理由写下来，比单纯罗列操作步骤更能帮新人建立独立判断。',
    passages: [
      {
        id: 'starter_p_ts_1',
        text: '很多团队带新人时习惯先发一份三十页的操作手册，里面写满每一步该点哪里、填什么。但真正到了需要取舍的边界情况，新人依然不知道该怎么选，只能反复来问资深同事。',
      },
      {
        id: 'starter_p_ts_2',
        text: '更有效的方法是先说清楚「什么算做对了」——用正反两个真实案例标出及格线和好作品的差别，再请新人在提交方案时顺手写下两句话，说明自己为什么这样选、放弃了什么备选。',
      },
      {
        id: 'starter_p_ts_3',
        text: '当判断标准和取舍理由被显性化之后，讨论的焦点就不再是「谁说了算」，而是围绕共同的判断标准核对事实和前提。长期下来，团队沉淀下来的不是僵化的流程，而是可复用的决策依据。',
      },
    ],
    claims: [
      {
        id: 'starter_c_ts_1',
        passageId: 'starter_p_ts_1',
        quote: '真正到了需要取舍的边界情况，新人依然不知道该怎么选',
        text: '仅靠操作步骤清单无法解决边界情况下的判断问题',
        kind: 'opinion',
        concepts: [{ id: 'starter_concept_standards', surface: '判断', role: 'object' }],
      },
      {
        id: 'starter_c_ts_2',
        passageId: 'starter_p_ts_2',
        quote: '用正反两个真实案例标出及格线和好作品的差别',
        text: '用正反案例显性定义「什么算做对了」，比抽象说教更有效',
        kind: 'procedure',
        concepts: [{ id: 'starter_concept_standards', surface: '判断标准', role: 'subject' }],
      },
      {
        id: 'starter_c_ts_3',
        passageId: 'starter_p_ts_3',
        quote: '围绕共同的判断标准核对事实和前提',
        text: '显性化判断标准与取舍理由能让团队讨论聚焦到事实与前提本身',
        kind: 'opinion',
        concepts: [{ id: 'starter_concept_standards', surface: '判断标准', role: 'subject' }],
      },
    ],
    digest: {
      tldr: '带新人时，先用正反案例说清「什么算做对了」，并要求写下取舍理由，比只给步骤清单更能培养判断力。',
      learnings: [
        { text: '标准比步骤更重要：边界场景只能靠判断标准而非死板流程来做决定。', claimIds: ['starter_c_ts_1'] },
        { text: '用真实正反案例划定及格线，让新人直观看到好与普通的差距。', claimIds: ['starter_c_ts_2'] },
        { text: '让新人附带两句取舍理由，方便导师直接针对推理前提给反馈。', claimIds: ['starter_c_ts_3'] },
      ],
      facts: [],
      opinions: [
        { text: '显性化的判断标准是团队可持续复用的核心资产。', claimIds: ['starter_c_ts_3'] },
      ],
      limitations: ['示例文章侧重知识型与协作型岗位，强合规流水线场景仍需刚性步骤。'],
      worthReading: 'read_original',
      readingMinutes: 2,
      suggestedQuestions: [
        '这篇如何帮助团队把隐性经验沉淀成判断标准？',
        '文中提到的「正反案例」和深度阅读方法有什么相通之处？',
      ],
    },
    report: {
      title: '团队扩张时，怎样帮新人掌握判断标准',
      dek: '把好坏标准和取舍理由放到台面上，新人才能真正独立做决定。',
      sections: [
        {
          title: '为什么操作手册教不会判断力',
          paragraphs: [
            '许多团队习惯把经验写成事无巨细的操作手册，但现实工作里真正消耗精力的往往是手册没写到的灰色地带。当新人不知道背后的判断标准时，只能每一步都回头请示。',
          ],
        },
        {
          title: '把标准和理由一起摊在桌面上',
          paragraphs: [
            '作者建议在布置任务时先给出一个「做对了」和一个「差一点」的真实案例，再让新人在交付时顺手写下放弃了哪条路、为什么选当前方案。讨论随后可以直奔前提和依据，而不必停留在个人偏好之争。',
          ],
        },
      ],
      closing: ['与其反复修改别人的成品，不如先对齐彼此心中的及格线。'],
      uncertain: [],
      coverage: { missingEntities: [], missingViewpoints: [] },
    },
  },
  {
    id: 'starter_deep_reading',
    uri: 'starter://deep-reading-and-citations',
    title: '为什么读完很多文章，写的时候却想不起来',
    author: '忆所示例 · 阅读方法',
    summary: '只做高亮和摘要容易停留在「感觉懂了」；把观点拆回原段出处并留下一句自己的判断，才能真正用起来。',
    passages: [
      {
        id: 'starter_p_dr_1',
        text: '大多数人的阅读流于「收藏—略读—点赞—遗忘」：看到金句就划下来，但两周后再翻笔记，脱离了当时的上下文，根本记不起作者是在什么前提下说出这句话的。',
      },
      {
        id: 'starter_p_dr_2',
        text: '真正有用的深度阅读，至少多走两步：第一是把文章里的核心判断和支撑它的事实分开；第二是保留每条摘要回到原文段落的锚点，一旦写东西时拿不准，一秒就能回看上下文。',
      },
      {
        id: 'starter_p_dr_3',
        text: '读完最后再强迫自己留下一句自己的判断——哪怕只是「我怀疑这条在小团队不成立」——也会迫使大脑完成一次从输入到输出的转换，与过去的判断标准形成对比。',
      },
    ],
    claims: [
      {
        id: 'starter_c_dr_1',
        passageId: 'starter_p_dr_1',
        quote: '脱离了当时的上下文，根本记不起作者是在什么前提下说出这句话的',
        text: '脱离原文上下文的孤立摘录在两周后会大幅丧失可用性',
        kind: 'opinion',
        concepts: [{ id: 'starter_concept_reading', surface: '深度阅读', role: 'subject' }],
      },
      {
        id: 'starter_c_dr_2',
        passageId: 'starter_p_dr_2',
        quote: '保留每条摘要回到原文段落的锚点，一旦写东西时拿不准，一秒就能回看上下文',
        text: '将摘要锚定回原文段落，能保证写作核对时快速还原上下文与前提',
        kind: 'procedure',
        concepts: [{ id: 'starter_concept_reading', surface: '深度阅读', role: 'subject' }],
      },
      {
        id: 'starter_c_dr_3',
        passageId: 'starter_p_dr_3',
        quote: '读完最后再强迫自己留下一句自己的判断',
        text: '读后留下一句个人判断能把被动输入转为可检索的主动思考',
        kind: 'procedure',
        concepts: [
          { id: 'starter_concept_reading', surface: '深度阅读', role: 'subject' },
          { id: 'starter_concept_standards', surface: '判断标准', role: 'object' },
        ],
      },
    ],
    digest: {
      tldr: '想让读过的内容在写作时派上用场，需要把事实与观点分开、保留回到原文段落的出处，并在读完后留下一句自己的判断。',
      learnings: [
        { text: '脱离上下文的孤立金句很难在后续写作中放心引用。', claimIds: ['starter_c_dr_1'] },
        { text: '给每条要点保留原段锚点，写作核对时可以立刻回看上下文。', claimIds: ['starter_c_dr_2'] },
        { text: '读完留下一句自己的判断，能把阅读真正连入长期思考脉络。', claimIds: ['starter_c_dr_3'] },
      ],
      facts: [],
      opinions: [],
      limitations: [],
      worthReading: 'read_original',
      readingMinutes: 2,
      suggestedQuestions: [
        '为什么脱离上下文的金句在写作时用不上？',
        '深度阅读和团队对齐判断标准之间有什么共同点？',
      ],
    },
    report: {
      title: '为什么读完很多文章，写的时候却想不起来',
      dek: '孤立摘录只带来「当时看懂了」的错觉，带出处和个人判断的阅读才能进入写作。',
      sections: [
        {
          title: '金句收藏的陷阱',
          paragraphs: [
            '许多收藏夹里存满金句，但真要落笔论证时却不敢用，因为已经忘了作者针对的是大公司还是初创团队、是短期应急还是长期策略。',
          ],
        },
        {
          title: '让每条笔记都能回到原文',
          paragraphs: [
            '把摘要拆成「作者说了什么」和「出处在哪一段」，再在篇尾写下自己当下的同意或质疑，就能让过去的阅读在几周后仍然可靠可用。',
          ],
        },
      ],
      closing: ['好笔记不是原文的缩影，而是你和作者对话后留下的坐标。'],
      uncertain: [],
      coverage: { missingEntities: [], missingViewpoints: [] },
    },
  },
  {
    id: 'starter_product_tradeoffs',
    uri: 'starter://product-tradeoffs-and-focus',
    title: '好工具为什么总在做减法：主干道与旁支的取舍',
    author: '忆所示例 · 产品设计',
    summary: '功能越多不等于越好用；先让最高频的主干流程零阻力，再把进阶能力折叠起来，才不会把新用户挡在门外。',
    passages: [
      {
        id: 'starter_p_pt_1',
        text: '早期产品最容易犯的错，是把所有可能用到的配置项、视图开关和专业名词全摆在第一屏。开发者觉得「功能很全」，第一次打开的用户却不知道该先点哪一个。',
      },
      {
        id: 'starter_p_pt_2',
        text: '成熟的取舍方式是先确立一条判断标准：新用户在最初五分钟内只需要走通最核心的主干道。至于微调参数、高阶路由与冷门入口，全部先收进「进阶」里，等真正需要时再展开。',
      },
    ],
    claims: [
      {
        id: 'starter_c_pt_1',
        passageId: 'starter_p_pt_1',
        quote: '把所有可能用到的配置项、视图开关和专业名词全摆在第一屏',
        text: '首屏堆砌过多进阶选项和术语会显著提高新用户的理解门槛',
        kind: 'opinion',
        concepts: [{ id: 'starter_concept_reading', surface: '用户主干体验', role: 'object' }],
      },
      {
        id: 'starter_c_pt_2',
        passageId: 'starter_p_pt_2',
        quote: '新用户在最初五分钟内只需要走通最核心的主干道',
        text: '以「首日五分钟走通主干道」作为产品取舍的判断标准，并将进阶项渐进披露',
        kind: 'procedure',
        concepts: [{ id: 'starter_concept_standards', surface: '判断标准', role: 'subject' }],
      },
    ],
    digest: {
      tldr: '产品设计要分清主干道和旁支：首屏只服务最初 5 分钟的核心闭环，进阶能力按需展开。',
      learnings: [
        { text: '首屏堆砌专业名词与全量参数会把新手挡在门外。', claimIds: ['starter_c_pt_1'] },
        { text: '用「前 5 分钟能否顺滑跑通主流程」作为取舍标尺，把进阶能力收进折叠区。', claimIds: ['starter_c_pt_2'] },
      ],
      facts: [],
      opinions: [],
      limitations: [],
      worthReading: 'read_original',
      readingMinutes: 1,
      suggestedQuestions: [
        '这篇文章和「团队判断标准」都强调了什么样的取舍逻辑？',
      ],
    },
    report: {
      title: '好工具为什么总在做减法：主干道与旁支的取舍',
      dek: '先把主干道磨到零阻力，再让高阶能力在需要时出现。',
      sections: [
        {
          title: '首屏的认知负荷陷阱',
          paragraphs: [
            '当第一屏同时出现太多名词、开关和并列入口时，用户还没感受到产品价值就已经消耗了耐心。',
          ],
        },
        {
          title: '用五分钟体验当标尺',
          paragraphs: [
            '把核心动作直接放在最顺手的位置，把少数高阶配置收拢到折叠区，既不削弱专业深度，也能让新人一眼看懂。',
          ],
        },
      ],
      closing: ['好的克制不是砍掉能力，而是决定它们什么时候出现。'],
      uncertain: [],
      coverage: { missingEntities: [], missingViewpoints: [] },
    },
  },
]

export function loadStarterPack(db: Db): StarterPackResult {
  const now = Date.now()
  let added = 0

  db.tx(() => {
    for (const concept of STARTER_CONCEPTS) {
      const existing = db.get<{ id: string }>('SELECT id FROM concept WHERE id = ?', concept.id)
      if (!existing) {
        db.run(
          `INSERT INTO concept (id, canonical_name, type, description, tier, salience, mastery, pinned, status, created_at)
           VALUES (?, ?, ?, ?, 'core', 0.85, 0.4, 0, 'active', ?)`,
          concept.id,
          concept.name,
          concept.type,
          concept.description,
          now,
        )
      }
    }

    for (let i = 0; i < STARTER_SOURCES.length; i += 1) {
      const src = STARTER_SOURCES[i]!
      const existing = db.get<{ id: string; removed_at: number | null }>(
        'SELECT id, removed_at FROM source WHERE id = ?',
        src.id,
      )
      if (existing) {
        if (existing.removed_at !== null) {
          db.run('UPDATE source SET removed_at = NULL WHERE id = ?', src.id)
          added += 1
        }
        continue
      }

      const fetchedAt = now - (STARTER_SOURCES.length - i) * 3_600_000
      const fullText = src.passages.map((p) => p.text).join('\n\n')
      db.run(
        `INSERT INTO source (
           id, uri, kind, title, author, summary, fetched_at, content_hash, raw_path,
           status, quality, digest, report, report_generated_at, created_at
         ) VALUES (?, ?, 'text', ?, ?, ?, ?, ?, ?, 'ready', 'ok', ?, ?, ?, ?)`,
        src.id,
        src.uri,
        src.title,
        src.author,
        src.summary,
        fetchedAt,
        `starter-hash-${src.id}`,
        src.uri,
        JSON.stringify(src.digest),
        JSON.stringify(src.report),
        fetchedAt,
        fetchedAt,
      )

      const runId = `starter_run_${src.id}`
      db.run(
        `INSERT OR IGNORE INTO extraction_run (
           id, source_id, stage, provider, model, prompt_version, code_version, status, started_at, finished_at
         ) VALUES (?, ?, 'extract', 'starter', 'starter-pack', 'starter@v1', 'local', 'ok', ?, ?)`,
        runId,
        src.id,
        fetchedAt,
        fetchedAt,
      )

      let cursor = 0
      const passageOffsets = new Map<string, number>()
      for (let seq = 0; seq < src.passages.length; seq += 1) {
        const p = src.passages[seq]!
        const start = cursor
        const end = start + p.text.length
        passageOffsets.set(p.id, start)
        cursor = end + 2
        db.run(
          `INSERT INTO passage (id, source_id, seq, text, search_text, char_start, char_end, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          p.id,
          src.id,
          seq,
          p.text,
          p.text,
          start,
          end,
          fetchedAt,
        )
        if (db.ftsAvailable) {
          try {
            db.run('INSERT INTO passage_fts (passage_id, text) VALUES (?, ?)', p.id, p.text)
          } catch {
            /* ignore duplicate */
          }
        }
      }

      if (db.ftsAvailable) {
        try {
          db.run(
            'INSERT INTO source_fts (source_id, title, summary, raw_text) VALUES (?, ?, ?, ?)',
            src.id,
            src.title,
            src.summary,
            fullText,
          )
        } catch {
          /* ignore */
        }
      }

      for (const claim of src.claims) {
        const pText = src.passages.find((p) => p.id === claim.passageId)?.text ?? ''
        const qStart = Math.max(0, pText.indexOf(claim.quote))
        const qEnd = qStart + claim.quote.length
        db.run(
          `INSERT INTO claim (
             id, passage_id, run_id, quote, quote_start, quote_end, text, search_text,
             kind, confidence, salience, derivation_depth, fingerprint, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.92, 0.85, 0, ?, ?)`,
          claim.id,
          claim.passageId,
          runId,
          claim.quote,
          qStart,
          qEnd,
          claim.text,
          claim.text,
          claim.kind,
          `starter-fp-${claim.id}`,
          fetchedAt,
        )
        if (db.ftsAvailable) {
          try {
            db.run('INSERT INTO claim_fts (claim_id, text, quote) VALUES (?, ?, ?)', claim.id, claim.text, claim.quote)
          } catch {
            /* ignore */
          }
        }
        for (let mIdx = 0; mIdx < claim.concepts.length; mIdx += 1) {
          const c = claim.concepts[mIdx]!
          db.run(
            `INSERT INTO mention (id, claim_id, surface, concept_id, type, role, confidence, created_at)
             VALUES (?, ?, ?, ?, 'method', ?, 0.95, ?)`,
            `starter_m_${claim.id}_${mIdx}`,
            claim.id,
            c.surface,
            c.id,
            c.role,
            fetchedAt,
          )
        }
      }

      added += 1
    }

    const existingNote = db.get<{ id: string }>('SELECT id FROM note WHERE id = ?', 'starter_note_1')
    if (!existingNote) {
      db.run(
        `INSERT INTO note (id, title, body, source_ids, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        'starter_note_1',
        '示例笔记：标准与出处比孤立金句更重要',
        '把「什么算做对了」写下来，并且给每条结论留好原文段落的出处。这样不管是带新人还是自己写作，都能直接回到前提核对。',
        JSON.stringify(['starter_team_standards', 'starter_deep_reading']),
        now,
        now,
      )
    }
  })

  return {
    added,
    total: STARTER_SOURCES.length,
    firstSourceId: STARTER_SOURCES[0]!.id,
  }
}
