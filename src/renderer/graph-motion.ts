export interface GraphView {
  x: number
  y: number
  k: number
}

export const WIDTH = 1000
export const HEIGHT = 620
export const MIN_SCALE = 0.4
export const MAX_SCALE = 3
export const ORIGIN: GraphView = { x: 0, y: 0, k: 1 }
export const CENTER = { x: WIDTH / 2, y: HEIGHT / 2 }

// 平移到边缘仍保留一部分内容，避免拖出视窗后失去参照。
export function boundedView(view: GraphView): GraphView {
  const axis = (offset: number, length: number) => {
    const margin = Math.min(0.24, view.k / 2) * length
    return Math.max(margin - length * view.k, Math.min(length - margin, offset))
  }
  return { x: axis(view.x, WIDTH), y: axis(view.y, HEIGHT), k: view.k }
}

export function zoomAt(view: GraphView, factor: number, anchor = CENTER): GraphView {
  if (!Number.isFinite(factor) || factor <= 0) return view
  const k = Math.max(MIN_SCALE, Math.min(MAX_SCALE, view.k * factor))
  if (view.k === k) return view
  return boundedView({
    k,
    x: anchor.x - (anchor.x - view.x) * k / view.k,
    y: anchor.y - (anchor.y - view.y) * k / view.k,
  })
}
