import { boundedView, HEIGHT, MAX_SCALE, MIN_SCALE, ORIGIN, WIDTH, zoomAt, type GraphView } from '../graph-motion.js'
import { Icon } from './Icon.js'
import { graphLabels } from '../graph-labels.js'
import { topicPath } from '../paths.js'
import { Select } from './controls.js'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { ConceptDetail, TopicGraph } from '../../shared/models.js'

interface Point {
  x: number
  y: number
}

function localPoint(svg: SVGSVGElement, point: { clientX: number; clientY: number }) {
  const matrix = svg.getScreenCTM()
  if (!matrix) return null
  return new DOMPoint(point.clientX, point.clientY).matrixTransform(matrix.inverse())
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
  onSelect, onOpenItem,
}: {
  graph: TopicGraph
  onOpenItem: (id: string, passage?: string) => void
  onSelect: (conceptId: string) => void
}) {
  const positions = useMemo(() => layout(graph), [graph])
  const [pin, setPin] = useState('')
  const [end, setEnd] = useState('')
  const [detail, setDetail] = useState<ConceptDetail>()
  const [error, setError] = useState('')
  const [routeState, setRouteState] = useState('')
  const [shared, setShared] = useState<Array<{ pair: string; id: string; title: string }>>([])
  const route = useMemo(() => topicPath(graph, pin, end), [graph, pin, end])
  useEffect(() => {
    setShared([])
    setRouteState('')
    if (route.length < 2) return
    let live = true
    setRouteState('正在读取路径依据…')
    void Promise.all(route.map(id => window.kg.conceptDetail(id))).then(nodes => {
      if (!live) return
      const evidence = nodes.slice(1).flatMap((right, i) => {
        const left = nodes[i]
        if (!left || !right) return []
        const ids = new Set(left.sources.map(s => s.id))
        const pair = left.concept.name + ' ↔ ' + right.concept.name
        return right.sources.filter(s => ids.has(s.id)).map(s => ({
          pair, id:s.id, title:s.titleZh || s.title || s.uri,
        }))
      })
      setShared(evidence)
      setRouteState(evidence.length ? '' : '暂未找到共同的原文')
    }).catch(() => { if (live) setRouteState('无法读取路径依据，请重新选择') })
    return () => { live = false }
  }, [route])
  const [hover, setHoveredId] = useState<string | null>(null)
  const hoveredId = hover || pin
  const [width, setWidth] = useState(WIDTH)
  useEffect(() => {
    setDetail(undefined)
    setError('')
    if (!pin) return
    let active = true
    void window.kg.conceptDetail(pin).then(value => {
      if (active && value) setDetail(value)
      else if (active) setError('暂无详情')
    }).catch(() => { if (active) setError('无法载入主题') })
    return () => { active = false }
  }, [pin])
  const [view, setView] = useState(ORIGIN)
  const [animate, setAnimate] = useState(false)
  const dragRef = useRef<{ id: number; point: Point; initial: GraphView } | null>(null)

  function zoomBy(factor: number) {
    setAnimate(true)
    setView(current => zoomAt(current, factor))
  }
  function select(id: string) {
    setAnimate(true)
    setPin(id)
    setEnd('')
    const p = positions.get(id)
    if (p) setView(boundedView({ k: 1.25, x: WIDTH/2 - p.x * 1.25, y: HEIGHT/2 - p.y * 1.25 }))
  }
  const svg = useRef<SVGSVGElement>(null)
  const { radii, labels, unit } = useMemo(() =>
    graphLabels(graph.nodes, positions, width, view.k, [pin, end, ...route, hover ?? '']),
    [graph.nodes, positions, width, view.k, pin, end, route, hover])
  useLayoutEffect(() => {
    const el = svg.current
    if (!el) return
    const resize = () => { if (el.clientWidth > 0) setWidth(el.clientWidth) }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [graph])
  useEffect(() => {
    if (!positions.has(pin)) { setPin(''); setEnd('') }
    else if (!positions.has(end)) setEnd('')
  }, [positions, pin, end])

  function clearSelection() {
    setPin('')
    setEnd('')
    setHoveredId(null)
    svg.current?.focus({ preventScroll:true })
  }

  function chooseNode(id: string) {
    if (pin === id) { clearSelection(); return }
    if (!pin || end) {
      setPin(id)
      setEnd('')
    } else setEnd(id)
  }

  function endDrag(cancel: boolean) {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (svg.current?.hasPointerCapture(drag.id)) svg.current.releasePointerCapture(drag.id)
    if (cancel) setView(drag.initial)
  }
  useEffect(() => {
    const el = svg.current
    if (!el) return
    function wheel(e: WheelEvent) {
      if (!el || dragRef.current || !e.deltaY) return
      const point = localPoint(el, e)
      if (!point) return
      if (!e.ctrlKey && !e.metaKey && (view.k === MIN_SCALE && e.deltaY > 0 || view.k === MAX_SCALE && e.deltaY < 0)) return
      e.preventDefault()
      const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
        e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? el.clientHeight : 1
      const delta = Math.max(-240, Math.min(240, e.deltaY * unit))
      setAnimate(false)
      setView(current => zoomAt(current, Math.exp(-delta * (e.ctrlKey ? .012 : .002)), point))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [graph, view.k])

  const neighbors = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const edge of graph.edges) {
      if (!map.has(edge.source)) map.set(edge.source, new Set())
      if (!map.has(edge.target)) map.set(edge.target, new Set())
      map.get(edge.source)!.add(edge.target)
      map.get(edge.target)!.add(edge.source)
    }
    return map
  }, [graph.edges])

  if (graph.nodes.length < 2) {
    return (
      <div className="panel topic-loading">
        主题还不够多，存几篇资料后再来看关系图。
      </div>
    )
  }

  const activeNeighbors = hoveredId ? neighbors.get(hoveredId) : null

  return (
    <div className="panel topic-graph-card">
      <div className="topic-graph-head">
        <div>
          <div className="topic-graph-title">主题关系图</div>
          <div className="hint">
            节点越大，依据越多。选一个主题查看原文，再选一个查看路径。
          </div>
          <div className="topic-graph-legend">
            {graph.nodes.some(node => node.tier === 'core') && <span><i className="lg-dot core" />核心主题</span>}
            {graph.nodes.some(node => node.tier !== 'core') && <span><i className="lg-dot" />关联主题</span>}
            {graph.edges.length > 0 && <span><i className="lg-line" />同篇出现</span>}
          </div>
        </div>
        <div className="topic-graph-controls">
          <button className="btn btn-small btn-ghost" disabled={view.k >= MAX_SCALE} onClick={() => zoomBy(1.2)} aria-label="放大">＋</button>
          <button className="btn btn-small btn-ghost" disabled={view.k <= MIN_SCALE} onClick={() => zoomBy(1 / 1.2)} aria-label="缩小">－</button>
          <button className="btn btn-small" onClick={() => { setAnimate(true); setPin(''); setEnd(''); setView(ORIGIN) }}>重置</button>
          <span className="hint tabular">
            {Math.round(view.k * 100)}% · {graph.nodes.length} 个主题 · {graph.edges.length} 条关系
          </span>
        </div>
      </div>
      <div className="atlas">
      <div className="topic-graph-stage">
        <svg
          className={hoveredId ? 'topic-graph has-hover' : 'topic-graph'}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          ref={svg}
          role="group"
          aria-label="主题关系图，用方向键平移，加减键缩放，Home 复位"
          tabIndex={0}
          data-animate={animate}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape' && dragRef.current) { endDrag(true); return }
            if (event.key === 'Escape' && pin) { event.stopPropagation(); clearSelection(); return }
            const shift = (event.shiftKey ? 90 : 32) * WIDTH / width
            const delta: Record<string, Point> = {
              ArrowLeft: { x: shift, y: 0 }, ArrowRight: { x: -shift, y: 0 },
              ArrowUp: { x: 0, y: shift }, ArrowDown: { x: 0, y: -shift },
            }
            const d = delta[event.key]
            if (d) {
              setAnimate(false)
              setView(v => boundedView({ ...v, x: v.x + d.x, y: v.y + d.y }))
            } else if (event.key === 'Home') { setAnimate(true); setView(ORIGIN) }
            else if (event.key === '+' || event.key === '=') zoomBy(1.2)
            else if (event.key === '-') zoomBy(1 / 1.2)
            else return
            event.preventDefault()
          }}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || dragRef.current ||
              (event.target as Element).closest('.topic-graph-node')) return
            const point = localPoint(event.currentTarget, event)
            if (!point) return
            event.preventDefault()
            event.currentTarget.focus({ preventScroll: true })
            event.currentTarget.setPointerCapture(event.pointerId)
            setAnimate(false)
            dragRef.current = { id: event.pointerId, point, initial: view }
          }}
          onPointerMove={event => {
            const drag = dragRef.current
            if (!drag || drag.id !== event.pointerId) return
            const point = localPoint(event.currentTarget, event)
            if (!point) return
            setView(boundedView({
              k: drag.initial.k,
              x: drag.initial.x + point.x - drag.point.x,
              y: drag.initial.y + point.y - drag.point.y,
            }))
          }}
          onPointerUp={e => { if (dragRef.current?.id === e.pointerId) endDrag(false) }}
          onPointerCancel={e => { if (dragRef.current?.id === e.pointerId) endDrag(true) }}
          onLostPointerCapture={e => { if (dragRef.current?.id === e.pointerId) endDrag(true) }}
        >
          <g transform={`translate(${view.x}, ${view.y}) scale(${view.k})`}>
          <g className="topic-graph-edges">
            {graph.edges.map((edge) => {
              const a = positions.get(edge.source)
              const b = positions.get(edge.target)
              if (!a || !b) return null
              const linked = route.length
                ? route.includes(edge.source) && route.includes(edge.target) &&
                  Math.abs(route.indexOf(edge.source) - route.indexOf(edge.target)) === 1
                : hoveredId === edge.source || hoveredId === edge.target
              const dimmed = Boolean(hoveredId) && !linked
              return (
                <line
                  key={`${edge.source}-${edge.target}`}
                  className={linked ? 'active' : dimmed ? 'dimmed' : ''}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  strokeWidth={
                    linked
                      ? Math.min(3.4, 1.1 + edge.weight * 0.45)
                      : Math.min(2.8, 0.7 + edge.weight * 0.32)
                  }
                  opacity={
                    linked
                      ? 0.72
                      : dimmed
                        ? 0.06
                        : Math.min(0.45, 0.14 + edge.weight * 0.07)
                  }
                />
              )
            })}
          </g>
          <g className="topic-graph-nodes">
            {graph.nodes.map((node) => {
              const point = positions.get(node.conceptId)
              if (!point) return null
              const radius = radii.get(node.conceptId)!
              const label = labels.get(node.conceptId)
              const isHovered = hoveredId === node.conceptId || node.conceptId === pin || node.conceptId === end
              const isNeighbor = route.length ? route.includes(node.conceptId) : Boolean(activeNeighbors?.has(node.conceptId))
              const isDimmed = Boolean(hoveredId) && !isHovered && !isNeighbor
              const className = [
                'topic-graph-node',
                node.tier === 'core' ? 'core' : '',
                isHovered ? 'hovered' : '',
                isNeighbor ? 'neighbor' : '',
                isDimmed ? 'dimmed' : '',
              ]
                .filter(Boolean)
                .join(' ')
              return (
                <g
                  className={className}
                  key={node.conceptId}
                  transform={`translate(${point.x}, ${point.y})`}
                  role="button"
                  tabIndex={0}
                  onMouseEnter={() => setHoveredId(node.conceptId)}
                  onMouseLeave={() => setHoveredId((current) => (current === node.conceptId ? null : current))}
                  onFocus={event => {
                    setHoveredId(node.conceptId)
                    if (!event.currentTarget.matches(':focus-visible')) return
                    const x = point.x * view.k + view.x, y = point.y * view.k + view.y
                    if (x < 30 || x > WIDTH - 30 || y < 30 || y > HEIGHT - 60) {
                      setAnimate(false)
                      setView(v => boundedView({ ...v, x:WIDTH/2-point.x*v.k, y:HEIGHT/2-point.y*v.k }))
                    }
                  }}
                  onBlur={() => setHoveredId((current) => (current === node.conceptId ? null : current))}
                  data-tip={`${node.name} · ${node.sourceCount} 篇 · ${node.claimCount} 条依据`}
                  aria-label={node.name}
                  aria-pressed={node.conceptId === pin || node.conceptId === end}
                  onClick={() => chooseNode(node.conceptId)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      chooseNode(node.conceptId)
                    }
                  }}
                >
                  <circle className="topic-graph-hit" r={Math.max(radius, 17 * unit)} fill="transparent" />
                  {isHovered && <circle className="topic-graph-halo" r={radius + 5 * unit} />}
                  <circle className="topic-graph-dot" r={radius} />
                  {label && <text x={label.x} y={label.y} fontSize={label.size} textAnchor="middle">
                    {label.text}
                    {label.metaSize > 0 && <tspan className="topic-graph-count" x={label.x}
                      dy={label.metaSize * 1.65} fontSize={label.metaSize}>{node.sourceCount} 篇资料</tspan>}
                  </text>}
                </g>
              )
            })}
          </g>
          </g>
        </svg>
      </div>
      {pin && <aside className="atlas-info">
        <div className="atlas-heading">
          <strong>{graph.nodes.find(n => n.conceptId === pin)?.name}</strong>
          <button className="btn btn-small btn-ghost" aria-label="关闭主题详情" onClick={clearSelection}><Icon name="close" size={16} /></button>
        </div>
        <button className="btn btn-small" onClick={() => onSelect(pin)}>查看主题与缺口</button>
        <Select placeholder="查找关联路径" value={end} onChange={v => {
          setEnd(v); setAnimate(true); setView(ORIGIN)
        }} options={[{ value:'', label:'查找关联路径' }, ...graph.nodes.filter(n => n.conceptId !== pin)
          .map(n => ({ value:n.conceptId,label:n.name }))]} />
        {end && <div className="route" role="status">
          {route.length ? route.map(id => graph.nodes.find(n => n.conceptId === id)?.name).join(' → ') : '当前图谱中没有连通路径'}
        </div>}
        {routeState && <div className="hint" role="status">{routeState}</div>}
        {shared.map(row => <button key={row.pair + row.id} className="peek-text" onClick={() => onOpenItem(row.id)}>
          <div className="hint">{row.pair}</div>{row.title} ↗
        </button>)}
        {error || (!detail ? '正在读取…' : <>
          <div className="hint">{detail.sources.length} 篇资料 · {detail.claims.length} 条依据</div>
          {detail.claims.slice(0, 5).map(c => <button className="peek-text" key={c.claimId}
            onClick={() => onOpenItem(c.sourceId,c.passageId)}>
            {c.quote || c.text}<div className="hint">{c.sourceTitle || c.sourceUri} ↗</div></button>)}
          <strong>相关主题</strong>
          {detail.related.filter(n => neighbors.get(pin)?.has(n.conceptId)).map(n =>
            <button className="peek-text" key={n.conceptId} onClick={() => select(n.conceptId)}>
              {n.name} · {n.sharedSources} 篇共现</button>)}
        </>)}
      </aside>}
      </div>
    </div>
  )
}
