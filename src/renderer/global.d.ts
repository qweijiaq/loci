import type { KgApi } from '../shared/protocol.js'

declare global {
  interface Window {
    kg: KgApi
  }
}

export {}
