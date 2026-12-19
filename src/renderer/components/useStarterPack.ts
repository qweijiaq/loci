import { useLayoutEffect, useRef, useState } from 'react'
import { readError } from '../lib.js'

export function useStarterPack(load?: () => Promise<void>, onSuccess?: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const button = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    if (error && !busy) button.current?.focus()
  }, [error, busy])

  async function start() {
    if (!load || busy) return
    setBusy(true)
    setError('')
    try {
      await load()
    } catch (err) {
      const reason = readError(err instanceof Error ? err.message : err).replace(/^Error: /, '')
      setError('示例加载失败，请重试。' + reason)
      return
    } finally {
      setBusy(false)
    }
    onSuccess?.()
  }

  return { button, busy, error, start }
}
