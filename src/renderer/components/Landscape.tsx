// Layered paper silhouettes. The fixed seed keeps the horizon still on re-render.
function ridge(heights: number[], seed: number) {
  let path = 'M0 320'
  function segment(x: number, y: number, end: number, height: number) {
    if (end - x <= 1) {
      path += `L${end} ${height.toFixed(1)}`
      return
    }
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const mid = (x + end) / 2
    const next = (height + y) / 2 + (seed / 4294967296 - .5) * Math.pow(end - x, .74)
    segment(x, y, mid, next)
    segment(mid, next, end, height)
  }
  heights.slice(1).forEach((y, i) => segment(i * 64, heights[i]!, (i + 1) * 64, y))
  return path + 'V320Z'
}

const hills = [
  [164, 130, 155, 106, 121, 74, 112, 95, 68],
  [163, 184, 162, 152, 170, 120, 147, 109, 130],
  [235, 202, 193, 217, 185, 169, 134, 162, 122],
  [276, 250, 210, 245, 238, 204, 196, 160, 142],
  [320, 312, 294, 278, 266, 255, 212, 218, 175],
].map((h, i) => ridge(h, i + 41))

export function Landscape() {
  return (
    <div className="landscape" aria-hidden="true">
      <svg viewBox="0 0 512 320" preserveAspectRatio="none">
        {hills.map((d, i) => <path key={i} d={d} fill="currentColor" opacity={[.09,.14,.23,.38,.72][i]} />)}
      </svg>
    </div>
  )
}
