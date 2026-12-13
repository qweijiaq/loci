import { useId } from 'react'

// Fixed seed keeps the ridgelines identical across renders and window sizes.
function ridge(heights: number[], seed: number, trees = 0) {
  const random = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  let path = 'M0 200'
  let noise = 0
  const step = 720 / (heights.length - 1)
  for (let x = 0; x < 720; x++) {
    const i = Math.floor(x / step)
    noise = noise * 0.95 + (random() - 0.5) * 3
    const y = Math.round(heights[i]! + (heights[i + 1]! - heights[i]!) * (x / step - i) + noise)
    path += `L${x} ${y}`
    if (trees && random() < 0.4) {
      const h = Math.round(trees * random() ** 3 * x / 720)
      path += `l1 -${h} 1 ${h}`
    }
  }
  return path + 'V200Z'
}

const hills = [
  ridge([120, 86, 93, 61, 83, 76, 98, 77, 54, 65, 41, 59, 29], 82),
  ridge([120, 98, 115, 89, 112, 101, 119, 105, 95, 76, 84, 60, 68], 541),
  ridge([128, 117, 99, 110, 98, 121, 130, 138, 119, 105, 101, 79, 61], 32, 8),
  ridge([158, 166, 172, 163, 170, 164, 172, 159, 158, 139, 127, 116, 85], 721, 23),
  ridge([230, 230, 230, 230, 230, 221, 215, 211, 205, 186, 172, 152, 128], 811, 44),
]

export function Landscape() {
  const id = useId()
  return (
    <div className="landscape" aria-hidden="true">
      <svg viewBox="0 0 720 200" preserveAspectRatio="none">
        <defs>
          <linearGradient id={id} x2="0" y2="1">
            <stop stopColor="currentColor" />
            <stop offset="1" stopColor="currentColor" stopOpacity=".12" />
          </linearGradient>
          <filter id={id + 'grain'}>
            <feTurbulence baseFrequency=".68" numOctaves="3" stitchTiles="stitch" />
          </filter>
        </defs>
        <path d="M299 53q5 0 8 4 2-5 8-7m-40 15q4 0 6 3 2-4 6-5m30 8q4 0 6 3 1-4 5-5"
          stroke="currentColor" strokeWidth="1.4" fill="none" />
        {hills.map((d, i) => (
          <path key={i} d={d} fill={i < 3 ? `url(#${id})` : 'currentColor'}
            opacity={[.26, .4, .64, .56, .9][i]} />
        ))}
        <rect width="100%" height="100%" filter={`url(#${id}grain)`} opacity=".17" />
      </svg>
    </div>
  )
}
