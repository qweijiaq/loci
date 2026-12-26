import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { IPC, IPC_EVENTS } from '../src/shared/protocol.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const mainSource = ['src/main/index.ts', 'src/main/ipc.ts', 'src/main/runtime.ts']
  .map((file) => readFileSync(path.join(here, '..', file), 'utf8'))
  .join('\n')

/** 每个 invoke 通道都必须在主进程通过恢复保护注册；事件推送通道除外。 */
describe('IPC channel registration', () => {
  const registered = new Set(
    [...mainSource.matchAll(/\bhandle\(\s*IPC\.(\w+)/g)].map((m) => m[1]),
  )

  it('all handlers use the shared restore guard', () => {
    expect(mainSource).not.toMatch(/ipcMain\.handle\(\s*IPC\./)
    expect(mainSource).toContain('ipcMain.handle(channel,')
  })

  it('registers a handler for every non-event IPC channel', () => {
    const missing = Object.keys(IPC)
      .filter((key) => !IPC_EVENTS.includes(key as (typeof IPC_EVENTS)[number]))
      .filter((key) => !registered.has(key))
    expect(missing).toEqual([])
  })

  it('every declared event channel is actually sent', () => {
    const sent = new Set(
      [...mainSource.matchAll(/\.send\(\s*IPC\.(\w+)/g)].map((m) => m[1]),
    )
    const neverSent = IPC_EVENTS.filter((key) => !sent.has(key))
    expect(neverSent).toEqual([])
  })
})
