import type { InboxOptions } from './models.js'
export type Price = { input: number; output: number }
export type Budget = { monthly: number; prices: Record<string, Price> }
export type Dossier = {
  id: string
  title: string
  goal: string
  conclusion: string
  disputes: string
  questions: string
  ids: string[]
  updated: number
  archived: number
}
export type Reflection = {
  sourceId: string
  text: string
  support: string
  opposition: string
  confidence: number
  links: Record<string, 'support' | 'opposition'>
  due: number
  reviewed: number
  level: number
  title: string
  written: number
}
export type Anchor = {
  quote: string
  passage: string
  block: number
  offset: number
  before: string
  after: string
  noteId: string
  sourceId: string
}
export type Version = { id: number; saved: number; payload: string }
export type Usage = {
  model: string
  calls: number
  hits: number
  input: number
  output: number
  missing: number
}
export type Desk = {
  dossiers: Dossier[]
  reviews: Reflection[]
  drafts: { key: string; title: string; updated: number; sources: string[] }[]
  today: Usage[]
  month: Usage[]
  reports: (Usage & { title: string; sourceId: string })[]
  budget: Budget
}
export type TaskAction = 'pause' | 'resume' | 'retry' | 'cancel' | 'retryAll' | 'cancelPending'
export interface RepairReport {
  status: 'healthy' | 'repaired' | 'blocked'
  broken: number
  archivedClaims: number
  upgraded?: boolean
  indexes: number
  backup?: string
  error?: string
}

export interface Work {
  desk: [null, Desk]
  agenda: [null, Pick<Desk, 'month' | 'budget'> & { count: number }]
  pin: [string, void]
  links: [
    string[],
    { sources: { id: string; title: string; stamp: number }[]; notes: { id: string; title: string }[] },
  ]
  suggest: [string, { id: string; title: string }[]]
  review: [{ row: Reflection; action: 'save' | 'again' | 'remember' | 'later' | 'archive' }, void]
  dossier: [Dossier, string]
  versions: [{ kind: 'draft' | 'note' | 'project' | 'review'; key: string }, Version[]]
  draft: [{ key: string }, string | null]
  putDraft: [{ key: string; value: string | null; migrate?: boolean; checkpoint?: boolean }, void]
  anchor: [Anchor, void]
  anchors: [string, Anchor[]]
  price: [Budget, void]
  repairStatus: [null, RepairReport | null]
  revealRepair: [null, void]
  diagnostics: [null, string[]]
  health: [null, { integrity: string; missing: number; broken: number; drafts: number; tasks: number }]
  tasks: [{ action: TaskAction; id?: string }, { affected: number; skipped: number }]
  search: [InboxOptions, { items: import('./models.js').InboxItem[]; total: number }]
  importNotes: [{ name: string; body: string }[], number]
  previewBackup: [
    null,
    {
      sources: number
      rawFiles: number
      createdAt: number
      drafts: number
      notes: number
      needsRepair?: boolean
      token: string
    } | null,
  ]
}
export type WorkApi = <K extends keyof Work>(action: K, input: Work[K][0]) => Promise<Work[K][1]>
