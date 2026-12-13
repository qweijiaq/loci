import { expect, it } from 'vitest'
import { topicPath } from '../src/renderer/paths.js'

it('uses the shortest co-occurrence path and never invents a connection', () => {
  const graph = { nodes: [], edges: ['ab', 'bc', 'cd', 'ea', 'ed', 'fg'].map(pair => ({
    source: pair[0]!, target: pair[1]!, weight: 1,
  })) }
  expect(topicPath(graph, 'a', 'd')).toEqual(['a', 'e', 'd'])
  expect(topicPath(graph, 'd', 'a')).toEqual(['d', 'e', 'a'])
  expect(topicPath(graph, 'a', 'g')).toEqual([])
})
