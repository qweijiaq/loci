import { describe, expect, it } from 'vitest'
import { boundedView, WIDTH, HEIGHT, ORIGIN, MAX_SCALE, MIN_SCALE, zoomAt } from '../src/renderer/graph-motion.js'
import { graphLabels } from '../src/renderer/graph-labels.js'
import type { TopicGraphNode } from '../src/shared/models.js'

describe('graph positioning', () => {
  it('keeps the same world point under an off-center pointer at every step', () => {
    const anchor = {x:310,y:192}
    let state = ORIGIN
    for (const factor of [1.5,1.25,6,.54,1.1,.82]) {
      state = zoomAt(state, factor, anchor)
      expect(state.k).toBeLessThanOrEqual(MAX_SCALE)
      expect((anchor.x-state.x)/state.k).toBeCloseTo(anchor.x)
      expect((anchor.y-state.y)/state.k).toBeCloseTo(anchor.y)
    }
  })
  it('has reciprocal zoom steps, consistent limits and no movement beyond a limit', () => {
    const inView = zoomAt(ORIGIN,1.2)
    const initial = zoomAt(inView,1/1.2)
    expect(initial.x).toBeCloseTo(0)
    expect(initial.y).toBeCloseTo(0)
    expect(initial.k).toBe(1)
    const small = zoomAt(ORIGIN,.001)
    expect(small.k).toBe(MIN_SCALE)
    expect(zoomAt(small,.75)).toBe(small)
    const large = zoomAt(ORIGIN,9)
    expect(large.k).toBe(MAX_SCALE)
    expect(zoomAt(large,2)).toBe(large)
    for (const invalid of [0,NaN,-2,Infinity]) expect(zoomAt(ORIGIN,invalid)).toBe(ORIGIN)
  })
  it('keeps the canvas in reach after an extreme drag', () => {
    for (const k of [MIN_SCALE,1,MAX_SCALE]) {
      const left = boundedView({k,x:-1e6,y:-1e6})
      const right = boundedView({k,x:1e6,y:1e6})
      expect(left.x+WIDTH*k).toBeGreaterThanOrEqual(WIDTH*.19)
      expect(left.y+HEIGHT*k).toBeGreaterThanOrEqual(HEIGHT*.19)
      expect(right.x).toBeLessThanOrEqual(WIDTH*.81)
      expect(right.y).toBeLessThanOrEqual(HEIGHT*.81)
    }
  })
  it('keeps physical label sizes readable and reveals a hidden node on focus', () => {
    const nodes:TopicGraphNode[] = Array.from({length:8},(_,i)=>({
      name:'相邻的主题'+i,conceptId:String(i),type:null,tier:i===0?'core':'peripheral',
      sourceCount:3,claimCount:10,coverage:2,
    }))
    const positions = new Map(nodes.map(node=>[node.conceptId,{ x:500, y:310 }]))
    for (const width of [310,564,895,1200]) {
      const result = graphLabels(nodes,positions,width,1,[])
      expect(result.labels.size).toBe(2)
      expect(result.labels.has('0')).toBe(true)
      expect(result.labels.get('0')!.size/result.unit).toBeGreaterThanOrEqual(12)
      expect(result.labels.has('7')).toBe(false)
      expect(graphLabels(nodes,positions,width,1,['7']).labels.has('7')).toBe(true)
    }
  })
})
