import { useEffect, useRef, useState } from 'react'
import type { ReportDoc, SourceDigest } from '../../shared/models.js'

interface Values {
  body: string
  digest: SourceDigest
  report: ReportDoc
}
export type EditMode = keyof Values
type Snapshot = { value: Values[EditMode]; revision: number | null }
const key = (id: string, mode: EditMode) => `kg.edit.source.${id}.${mode}`
// 大文件可能超过 sessionStorage 配额，当前窗口内仍保留内存副本。
const pending = new Map<string, Snapshot>()

function read(name: string): Snapshot | undefined {
  const local = pending.get(name)
  if (local) return local
  try {
    const cached = JSON.parse(sessionStorage.getItem(name) ?? 'null')
    return cached && typeof cached === 'object' && 'value' in cached ? cached : undefined
  } catch { return undefined }
}

function flush(name: string) {
  const draft = pending.get(name)
  if (!draft) return
  try {
    sessionStorage.setItem(name, JSON.stringify(draft))
    pending.delete(name)
  } catch { /* 大文件留在内存 */ }
}

// Include in-memory edits too when a long document exceeds the session storage quota.
export function pendingLibraryEdits() {
  const edits: Record<string, string> = {}
  for (const name of Object.keys(sessionStorage)) {
    if (/^kg\.edit\.(?:source|note)\./.test(name)) edits[name] = sessionStorage.getItem(name)!
  }
  for (const name of Object.keys(localStorage)) {
    if (name.startsWith('kg.writeDraft:')) edits[name] = localStorage.getItem(name)!
  }
  for (const [name, edit] of pending) edits[name] = JSON.stringify(edit)
  return edits
}

export function retireLibraryEdits(edits: Record<string, string>) {
  for (const name of Object.keys(edits)) {
    pending.delete(name)
    const storage = name.startsWith('kg.writeDraft:') ? localStorage : sessionStorage
    storage.removeItem(name)
  }
  sessionStorage.removeItem('kg.topicSelected')
}

export function useSourceEdits(id: string) {
  const [available, setAvailable] = useState(() => new Set(
    (['body','digest','report'] as const).filter(mode => !!read(key(id, mode))),
  ))
  const start = useRef<{ name: string; revision: number | null } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    const save = () => {
      window.clearTimeout(timer.current)
      if (start.current) flush(start.current.name)
    }
    window.addEventListener('pagehide', save)
    return () => { window.removeEventListener('pagehide', save); save() }
  }, [id])

  function open<T extends EditMode>(mode: T, value: Values[T], revision?: number | null) {
    if (start.current) flush(start.current.name)
    const name = key(id, mode)
    const stored = read(name)
    start.current = { name, revision: revision ?? null }
    const candidate = stored?.value
    const usable = mode === 'body' ? typeof candidate === 'string'
      : candidate && typeof candidate === 'object' && (mode === 'digest'
          ? 'learnings' in candidate && Array.isArray(candidate.learnings)
          : 'sections' in candidate && Array.isArray(candidate.sections))
    return {
      value: usable ? candidate as Values[T] : value,
      restored: Boolean(usable),
      changed: !!stored && stored.revision !== (revision ?? null),
    }
  }

  function remember<T extends EditMode>(mode: T, value: Values[T]) {
    const name = key(id, mode)
    const revision = start.current?.revision ?? null
    pending.set(name, { value, revision })
    if (!available.has(mode)) setAvailable(prev => new Set(prev).add(mode))
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => flush(name), 280)
  }

  function discard(mode: EditMode) {
    const name = key(id, mode)
    window.clearTimeout(timer.current)
    pending.delete(name)
    try { sessionStorage.removeItem(name) } catch { /* 本窗口存储不可用 */ }
    setAvailable(prev => {
      const next = new Set(prev)
      next.delete(mode)
      return next
    })
  }

  return { available, remember, open, discard }
}
