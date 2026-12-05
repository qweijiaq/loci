import { useMemo } from 'react'

import type { TopicGraph } from '../../shared/models.js'

interface Point {
  x: number
  y: number
}

const WIDTH = 1000
const HEIGHT = 620

function graphLabel(name: string): string {
  return name.length > 12 ? `${name.slice(0, 12)}…` : name
}

function layout(graph: TopicGraph): Map<string, Point> {
  const positions = new Map<string, Point>()
  const nodes = graph.nodes
  if (nodes.length === 0) return positions
  const cx = WIDTH / 2
  const cy = HEIGHT / 2
  const radius = Math.min(WIDTH, HEIGHT) * 0.34
  nodes.forEach((node, index) => {
    const angle = (Math.PI * 2 * index) / Math.max(1, nodes.length)
    positions.set(node.conceptId, {
      x: cx + Math.cos(angle) * radius + (index % 2 === 0 ? 12 : -12),
      y: cy + Math.sin(angle) * radius + (index % 3 === 0 ? 8 : -8),
    })
  })

  for (let iteration = 0; iteration < 180; iteration++) {
    const forces = new Map<string, Point>()
    for (const node of nodes) {
      const point = positions.get(node.conceptId) ?? { x: cx, y: cy }
      forces.set(node.conceptId, { x: (cx - point.x) * 0.0025, y: (cy - point.y) * 0.0025 })
    }

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = positions.get(nodes[i]!.conceptId)
        const b = positions.get(nodes[j]!.conceptId)
        if (!a || !b) continue
        let dx = a.x - b.x
        let dy = a.y - b.y
        let dist = Math.hypot(dx, dy)
        if (dist < 1) {
          dx = Math.random() - 0.5
          dy = Math.random() - 0.5
          dist = 1
        }
        const force = Math.min(7, 5200 / (dist * dist))
        const fx = (dx / dist) * force
        const fy = (dy / dist) * force
        const fa = forces.get(nodes[i]!.conceptId)!
        const fb = forces.get(nodes[j]!.conceptId)!
        fa.x += fx
        fa.y += fy
        fb.x -= fx
        fb.y -= fy
      }
    }

    for (const edge of graph.edges) {
      const a = positions.get(edge.source)
      const b = positions.get(edge.target)
      if (!a || !b) continue
      const dx = b.x - a.x
      const dy = b.y - a.y
      const dist = Math.max(1, Math.hypot(dx, dy))
      const ideal = 150
      const force = (dist - ideal) * 0.006 * Math.min(3, Math.max(1, edge.weight))
      const fx = (dx / dist) * force
      const fy = (dy / dist) * force
      const fa = forces.get(edge.source)!
      const fb = forces.get(edge.target)!
      fa.x += fx
      fa.y += fy
      fb.x -= fx
      fb.y -= fy
    }

    for (const node of nodes) {
      const point = positions.get(node.conceptId)!
      const force = forces.get(node.conceptId)!
      point.x = Math.max(55, Math.min(WIDTH - 55, point.x + force.x))
      point.y = Math.max(42, Math.min(HEIGHT - 42, point.y + force.y))
    }
  }

  // 把布局铺满画布，避免所有节点挤在中间。
  const xs = [...positions.values()].map((point) => point.x)
  const ys = [...positions.values()].map((point) => point.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const scale = Math.min(
    2.6,
    (WIDTH - 180) / spanX,
    (HEIGHT - 150) / spanY,
  )
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2
  for (const point of positions.values()) {
    point.x = WIDTH / 2 + (point.x - midX) * scale
    point.y = HEIGHT / 2 + (point.y - midY) * scale
  }
  return positions
}

export function TopicGraphView({
  graph,
  onSelect,
}: {
  graph: TopicGraph
  onSelect: (conceptId: string) => void
}) {
  const positions = useMemo(() => layout(graph), [graph])

  if (graph.nodes.length < 2) {
    return (
      <div className="panel topic-loading">
        主题还不够多，存几篇资料后再来看关系图。
      </div>
    )
  }

  return (
    <div className="panel topic-graph-card">
      <div className="topic-graph-head">
        <div>
          <div className="topic-graph-title">主题关系图</div>
          <div className="hint">
            节点大小 = 依据数，连线 = 共同出现在同一篇资料里。点节点查看详情。
          </div>
        </div>
        <span className="hint">
          {graph.nodes.length} 个主题 · {graph.edges.length} 条关系
        </span>
      </div>
      <svg
        className="topic-graph"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label="主题关系图"
      >
        <g className="topic-graph-edges">
          {graph.edges.map((edge) => {
            const a = positions.get(edge.source)
            const b = positions.get(edge.target)
            if (!a || !b) return null
            return (
              <line
                key={`${edge.source}-${edge.target}`}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                strokeWidth={Math.min(3, 0.6 + edge.weight * 0.35)}
                opacity={Math.min(0.55, 0.12 + edge.weight * 0.08)}
              />
            )
          })}
        </g>
        <g className="topic-graph-nodes">
          {graph.nodes.map((node) => {
            const point = positions.get(node.conceptId)
            if (!point) return null
            const radius = 8 + Math.min(13, Math.sqrt(node.claimCount + 1) * 2.2)
            return (
              <g
                className={node.tier === 'core' ? 'topic-graph-node core' : 'topic-graph-node'}
                key={node.conceptId}
                transform={`translate(${point.x}, ${point.y})`}
                role="button"
                tabIndex={0}
                onClick={() => onSelect(node.conceptId)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') onSelect(node.conceptId)
                }}
              >
                <title>{`${node.name} · ${node.sourceCount} 篇 · ${node.claimCount} 条依据`}</title>
                <circle r={radius} />
                <text y={radius + 12} textAnchor="middle">
                  {graphLabel(node.name)}
                </text>
              </g>
            )
          })}
        </g>
      </svg>
    </div>
  )
}
