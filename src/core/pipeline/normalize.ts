/**
 * 模型返回的 JSON 不一定严格符合 schema。
 * 这一层做「字段别名 + 类型纠正」，把常见偏差拉回正轨，
 * 再由 zod 做最终校验。
 *
 * 原则：只纠正形状，不编造内容。没有 quote 的断言会在校验阶段被丢掉。
 */

const KIND_ALIASES: Record<string, string> = {
  fact: 'fact',
  facts: 'fact',
  事实: 'fact',
  陈述: 'fact',
  definition: 'definition',
  define: 'definition',
  定义: 'definition',
  解释: 'definition',
  procedure: 'procedure',
  process: 'procedure',
  method: 'procedure',
  step: 'procedure',
  steps: 'procedure',
  流程: 'procedure',
  步骤: 'procedure',
  方法: 'procedure',
  causal: 'causal',
  cause: 'causal',
  causation: 'causal',
  因果: 'causal',
  原因: 'causal',
  导致: 'causal',
  opinion: 'opinion',
  view: 'opinion',
  claim: 'opinion',
  观点: 'opinion',
  看法: 'opinion',
  评价: 'opinion',
  quantity: 'quantity',
  number: 'quantity',
  metric: 'quantity',
  data: 'quantity',
  数量: 'quantity',
  数据: 'quantity',
  指标: 'quantity',
  event: 'event',
  事件: 'event',
}

const REL_ALIASES: Record<string, string> = {
  is_a: 'is_a',
  isa: 'is_a',
  subtype_of: 'is_a',
  instance_of: 'instance_of',
  part_of: 'part_of',
  belongs_to: 'part_of',
  causes: 'causes',
  cause: 'causes',
  leads_to: 'causes',
  enables: 'enables',
  prerequisite_of: 'prerequisite_of',
  requires: 'prerequisite_of',
  depends_on: 'prerequisite_of',
  similar_to: 'similar_to',
  contradicts: 'contradicts',
  conflicts_with: 'contradicts',
  measured_by: 'measured_by',
  authored_by: 'authored_by',
  属于: 'is_a',
  是一种: 'is_a',
  组成: 'part_of',
  包含: 'part_of',
  导致: 'causes',
  引起: 'causes',
  使能: 'enables',
  前提: 'prerequisite_of',
  依赖: 'prerequisite_of',
  相似: 'similar_to',
  矛盾: 'contradicts',
  冲突: 'contradicts',
}

function pickString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function coerceKind(raw: unknown, text: string): string {
  if (typeof raw === 'string') {
    const mapped = KIND_ALIASES[raw.trim().toLowerCase()]
    if (mapped) return mapped
  }
  // 没有可用类型时按内容推断，避免整条丢失
  if (/因为|所以|导致|由于|因此|because|therefore|causes?/i.test(text)) return 'causal'
  if (/定义|是指|指的是|means|refers to/i.test(text)) return 'definition'
  if (/首先|然后|步骤|流程|first,|then,|step \d/i.test(text)) return 'procedure'
  if (/认为|我觉得|或许|可能|arguably|in my view/i.test(text)) return 'opinion'
  return 'fact'
}

function coerceConcept(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    const name = value.trim()
    return name ? { name, type: 'term', role: 'context' } : null
  }
  const record = asRecord(value)
  const name = pickString(record, ['name', 'concept', 'label', 'term', 'entity', '名称', '概念'])
  if (!name) return null
  const roleRaw = pickString(record, ['role', '位置'])
  const role =
    roleRaw === 'subject' || roleRaw === 'object' || roleRaw === 'context'
      ? roleRaw
      : roleRaw === '主语'
        ? 'subject'
        : roleRaw === '宾语' || roleRaw === '对象'
          ? 'object'
          : 'context'
  return {
    name,
    type: pickString(record, ['type', 'category', '类型']) ?? 'term',
    role,
  }
}

function coerceRelation(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value) && value.length === 3) {
    const [src, rel, dst] = value
    if (typeof src === 'string' && typeof dst === 'string' && typeof rel === 'string') {
      const mapped = REL_ALIASES[rel.trim().toLowerCase()] ?? rel.trim()
      return { src, rel: mapped, dst }
    }
  }
  const record = asRecord(value)
  const src = pickString(record, ['src', 'source', 'from', 'subject', '主体'])
  const dst = pickString(record, ['dst', 'target', 'to', 'object', '客体'])
  const relRaw = pickString(record, ['rel', 'relation', 'type', 'predicate', '关系'])
  if (!src || !dst || !relRaw) return null
  const rel = REL_ALIASES[relRaw.trim().toLowerCase()] ?? relRaw.trim()
  return { src, rel, dst }
}

export function coerceClaim(value: unknown): Record<string, unknown> {
  const record = asRecord(value)
  const quote = pickString(record, [
    'quote',
    'evidence',
    'excerpt',
    'source_text',
    'original',
    '原文',
    '引用',
  ])
  const text =
    pickString(record, [
      'text',
      'claim',
      'statement',
      'content',
      'assertion',
      'fact',
      '内容',
      '陈述',
      '断言',
    ]) ?? quote

  const conceptsRaw = record.concepts ?? record.entities ?? record.terms ?? record['概念']
  const concepts = Array.isArray(conceptsRaw)
    ? conceptsRaw.map(coerceConcept).filter((item): item is Record<string, unknown> => item !== null)
    : []

  const relationsRaw = record.relations ?? record.relationships ?? record['关系']
  const relations = Array.isArray(relationsRaw)
    ? relationsRaw
        .map(coerceRelation)
        .filter((item): item is Record<string, unknown> => item !== null)
    : []

  const confidenceRaw = record.confidence ?? record.score ?? record['置信度']
  const confidence =
    typeof confidenceRaw === 'number'
      ? confidenceRaw
      : typeof confidenceRaw === 'string'
        ? Number.parseFloat(confidenceRaw)
        : 0.7

  const salienceRaw = record.salience ?? record.significance ?? record['显著度']
  const salience =
    typeof salienceRaw === 'number'
      ? salienceRaw
      : typeof salienceRaw === 'string'
        ? Number.parseFloat(salienceRaw)
        : 0.5

  return {
    quote: quote ?? '',
    text: text ?? '',
    kind: coerceKind(record.kind ?? record.type ?? record.category ?? record['类型'], text ?? ''),
    confidence: Number.isFinite(confidence) ? confidence : 0.7,
    salience: Number.isFinite(salience) ? salience : 0.5,
    concepts,
    relations,
  }
}

/** 顶层可能是 {claims} / {data} / 裸数组，统一成 {claims: []}。 */
export function coerceExtraction(raw: unknown): { claims: unknown[] } {
  const asClaims = (list: unknown[]) => ({ claims: list.map(coerceClaim) })
  if (Array.isArray(raw)) return asClaims(raw)
  const record = asRecord(raw)
  for (const key of ['claims', 'data', 'knowledge', 'items', '结果', '知识点']) {
    const value = record[key]
    if (Array.isArray(value)) return asClaims(value)
  }
  return { claims: [] }
}
