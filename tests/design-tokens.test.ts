import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/renderer/styles.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const componentDir = 'src/renderer/components'
const tsx = readdirSync(componentDir)
  .filter((name) => name.endsWith('.tsx'))
  .map((name) => readFileSync(join(componentDir, name), 'utf8'))
  .join('\n')

describe('设计 token 收敛', () => {
  it('字号一律走 token', () => {
    expect(css.match(/font-size:\s*[\d.]+px/g) ?? []).toEqual([])
  })

  it('组件里不写裸字号', () => {
    expect(tsx.match(/fontSize:\s*[\d.]+(?!\w)/g) ?? []).toEqual([])
  })

  it('层级一律走 token', () => {
    expect(css.match(/z-index:\s*\d+/g) ?? []).toEqual([])
  })

  it('间距走 token，1-3px 的发丝值除外', () => {
    const declarations =
      css.match(/(?:gap|padding|margin)(?:-(?:top|right|bottom|left))?:\s*[^;{}]+/g) ?? []
    const offenders = declarations
      .flatMap((declaration) => declaration.match(/\d+(?:\.\d+)?px/g) ?? [])
      .map((value) => Number.parseFloat(value))
      .filter((value) => value > 3)
    expect(offenders).toEqual([])
  })

  it('负值用 calc 而不是非法的前缀减号', () => {
    expect(css).not.toMatch(/-\s*var\(/)
  })

  it('token 本身齐备', () => {
    for (const token of [
      '--text-2xs',
      '--text-xs',
      '--text-sm',
      '--text-base',
      '--text-md',
      '--text-lg',
      '--text-xl',
      '--text-2xl',
      '--space-1',
      '--space-1h',
      '--space-2',
      '--space-3',
      '--space-4',
      '--space-5',
      '--space-6',
      '--space-8',
      '--space-12',
      '--radius-2xs',
      '--z-base',
      '--z-raised',
      '--z-float',
      '--z-sticky',
      '--z-drawer',
      '--z-popover',
      '--z-overlay',
      '--z-overlay-2',
      '--z-top',
    ]) {
      expect(css).toContain(`${token}:`)
    }
  })

  it('最小字号不低于 11.5px', () => {
    const sizes = [...css.matchAll(/--text-[\w-]+:\s*([\d.]+)px/g)].map((m) =>
      Number.parseFloat(m[1]!),
    )
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(11.5)
  })
})
