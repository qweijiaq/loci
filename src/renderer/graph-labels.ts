import type { TopicGraphNode } from '../shared/models.js'
import { HEIGHT, WIDTH } from './graph-motion.js'

interface Point { x: number; y: number }
interface Box { left: number; right: number; top: number; bottom: number }
interface Label { text: string; x: number; y: number; size: number; metaSize: number }
const overlaps = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

function shortName(name: string, max: number) {
  const letters = Array.from(name)
  return letters.length <= max ? name : letters.slice(0, max - 1).join('') + '…'
}

// 图谱坐标跟随缩放，字号和点按范围需要按实际屏幕像素计算。
export function graphLabels(
  nodes: TopicGraphNode[], positions: Map<string, Point>, width: number, zoom: number, focus: string[],
) {
  const sparse = nodes.length <= 4
  const unit = WIDTH / Math.max(1, width * zoom)
  const size = (sparse ? 16 : 13) * Math.max(.96, Math.min(1.24, Math.sqrt(zoom))) * unit
  const metaSize = sparse ? Math.max(12 * unit, size * .76) : 0
  const radii = new Map<string, number>()
  const labels = new Map<string, Label>()
  const boxes: Box[] = []
  for (const node of nodes) {
    const p = positions.get(node.conceptId)
    if (!p) continue
    const radius = (5 + Math.min(10, Math.sqrt(node.claimCount + 1) * 1.9)) * unit * Math.sqrt(zoom)
    radii.set(node.conceptId, radius)
    boxes.push({ left:p.x-radius, top:p.y-radius, right:p.x+radius, bottom:p.y+radius })
  }
  const priority = (node: TopicGraphNode) => (node.tier === 'core' ? 10000 : 0) + Math.min(node.claimCount,9999)
  const max = Math.max(5, Math.min(14, Math.floor(WIDTH / size * .38)))
  for (const node of [...nodes].sort((a,b) => priority(b)-priority(a))) {
    const p = positions.get(node.conceptId)
    if (!p) continue
    const radius = radii.get(node.conceptId)!
    const text = shortName(node.name, max)
    // 预留中英混排的字宽和行间距，按优先级避开邻近节点和已经排好的题签。
    const units = Array.from(text).reduce((sum, c) => sum + (/[a-z0-9]/.test(c) ? .62 : 1), 0)
    const half = Math.max(size * units, metaSize * 6) / 2 + 5 * unit
    const x = Math.max(half, Math.min(WIDTH - half, p.x))
    const height = size * 1.35 + metaSize * 1.6
    const gap = radius + 7 * unit
    const candidates = [p.y + gap, p.y - gap - height].map(top =>
      ({ left:x-half, right:x+half, top, bottom:top+height }))
    const box = candidates.find(b => b.top >= 0 && b.bottom <= HEIGHT && !boxes.some(other => overlaps(b,other)))
      ?? (focus.includes(node.conceptId) ? candidates[0] : undefined)
    if (!box) continue
    boxes.push(box)
    labels.set(node.conceptId, { text, x:x-p.x, y:box.top+size-p.y, size, metaSize })
  }
  return { labels, radii, unit }
}
