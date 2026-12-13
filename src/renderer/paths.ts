import type { TopicGraph } from '../shared/models.js'

export function topicPath(graph: TopicGraph, start: string, end: string) {
  if (!start || !end) return []
  const queue = [[start]]
  const seen = new Set([start])
  for (const path of queue) {
    const id = path.at(-1)
    if (id === end) return path
    for (const { source, target } of graph.edges) {
      const next = source === id ? target : target === id ? source : null
      if (!next || seen.has(next)) continue
      seen.add(next)
      queue.push([...path, next])
    }
  }
  return []
}
