export const DISCOVERY_CATEGORIES = [
  { id: 'tech', label: '技术深度' },
  { id: 'ai', label: 'AI / Agent' },
  { id: 'systems', label: '系统设计' },
  { id: 'product', label: '产品与商业' },
  { id: 'growth', label: '个人成长' },
  { id: 'health', label: '健康' },
  { id: 'science', label: '科学' },
  { id: 'humanities', label: '人文长文' },
] as const

export type DiscoveryCategory = (typeof DISCOVERY_CATEGORIES)[number]['id']

export function isDiscoveryCategory(value: string): value is DiscoveryCategory {
  return DISCOVERY_CATEGORIES.some((item) => item.id === value)
}
