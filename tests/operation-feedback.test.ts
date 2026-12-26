import { describe, expect, it } from 'vitest'
import { IPC, IPC_EVENTS } from '../src/shared/protocol.js'
import { describeOperation, methods, workMethods, failureHint, outcome, type Activity } from '../src/shared/operations.js'
import { queueProgress, updateHistory, jobActivity, unresolved } from '../src/renderer/activity-model.js'
import { runReportBatch, type ReportCounts } from '../src/core/report/batch.js'

describe('operation feedback', () => {
  const event = (channel: string, result: unknown) => outcome(describeOperation(channel, []), result)

  it('classifies every IPC invocation and workspace action with a meaningful label', () => {
    const events = new Set<string>([...IPC_EVENTS, 'work'])
    const calls = Object.entries(IPC).filter(([key])=>!events.has(key))
    expect(Object.keys(methods).sort()).toEqual(calls.map(([key])=>key).sort())
    for (const [key,channel] of calls) {
      const op = describeOperation(channel, [])
      expect(op.key).toBe(key)
      expect(op.title.trim()).toBeTruthy()
    }
    for (const key of Object.keys(workMethods)) {
      const op = describeOperation(IPC.work, [key, {action:'retryAll'}])
      expect(op.key).toBe(key)
      expect(op.title.trim()).toBeTruthy()
    }
  })

  it('keeps local writing fallbacks distinct from a completed generation', () => {
    for (const channel of [IPC.draftArticle, IPC.outlineArticle, IPC.auditArticle])
      expect(event(channel, { fallback: true }).phase).toBe('partial')
    expect(event(IPC.suggestHeadings, []).phase).toBe('skipped')
    expect(event(IPC.suggestTransitions, [{}]).detail).toBe('收到 1 条建议')
  })

  it('keeps false, canceled, partial and deferred responses distinct', () => {
    expect(event(IPC.saveFeedback,false).phase).toBe('failed')
    expect(event(IPC.backupLibrary,{ok:false,message:'已取消'}).phase).toBe('cancelled')
    expect(event(IPC.cancelAsk,false).phase).toBe('skipped')
    expect(event(IPC.backfillReports,{started:false,completed:0,failed:0}).phase).toBe('skipped')
    expect(event(IPC.backfillReports,{started:true,completed:2,failed:1}).phase).toBe('partial')
    expect(event(IPC.backfillReports,{started:true,completed:0,failed:3}).phase).toBe('failed')
    expect(event(IPC.regenerateDigest,{ok:true,extractive:true}).phase).toBe('partial')
    expect(event(IPC.translateNow,{attempted:2,processed:1,failed:0}).phase).toBe('partial')
    expect(event(IPC.translateNow,{attempted:2,processed:0,failed:0}).phase).toBe('failed')
    expect(event(IPC.translateNow,{attempted:2,processed:2,failed:3}).phase).toBe('done')
    expect(event(IPC.saveSettings,{captureWarning:'unavailable'}).phase).toBe('partial')
    expect(event(IPC.ingest,{jobId:'test'}).detail).toBe('请求已受理')
    expect(outcome(describeOperation(IPC.work,['tasks',{action:'retryAll'}]),{affected:3,skipped:2}).phase).toBe('partial')
  })

  it('never places URLs, file names, excerpts or credentials into activity history', () => {
    const sensitive = 'PRIVATE_TOKEN /home/name/PRIVATE_FILE.txt https://example.org/PRIVATE_URL'
    for (const prefix of ['ENOENT ', '401 ', 'ECONN ', 'ENOSPC ', '']) {
      const error = new Error(prefix+sensitive)
      expect(failureHint(error)).not.toContain('PRIVATE')
      expect(JSON.stringify(outcome(describeOperation(IPC.saveNote,[sensitive]), {ok:false,message:error.message}))).not.toContain('PRIVATE')
    }
    const activity = jobActivity({ id:'z',label:sensitive,status:'failed',persistent:true,error:sensitive,
      saved:1, duplicates:1, failed:1 })
    expect(queueProgress({ stage: 'extract', done: 2, total: 8, message: sensitive })).toBe('正在提取要点 2 / 8')
    expect(activity.phase).toBe('partial')
    expect(JSON.stringify(activity)).not.toContain('PRIVATE')
  })

  it('settles a failed autosave only after the matching document succeeds', () => {
    const error: Activity = { id:'error', time:1, title:'保存草稿', operation:'putDraft', target:1, phase:'failed' }
    const other: Activity = { ...error, id:'other', target:2, time:2 }
    const ok: Activity = { ...other, id:'ok', time:3, phase:'done', quiet:true }
    let history = updateHistory([error], other)
    expect(history).toHaveLength(2)
    history = updateHistory(history, ok)
    expect(unresolved(history, 0)).toBe(error)
    history = updateHistory(history, { ...ok, target:1, id:'retry', time:4 })
    expect(unresolved(history, 0)).toBeUndefined()
    expect(history.filter(entry => entry.phase === 'failed')).toHaveLength(2)
    expect(updateHistory(history, { ...ok, target:1, id:'repeat', time:5 })).toBe(history)
  })

  it('never revives a terminal activity and keeps active jobs when compacting history', () => {
    const make = (id:string,phase:Activity['phase'],time=1):Activity => ({id,phase,title:'任务' + id,time})
    const done = [make('one','done')]
    expect(updateHistory(done,make('one','running'))).toBe(done)
    const active = make('active','running')
    let history = [active]
    for (let n=0;n<54;n++) history=updateHistory(history,make(String(n),'done',n+3))
    expect(history).toHaveLength(33)
    expect(history).toContain(active)
    const quiet = updateHistory(history,{...active,phase:'done',quiet:true})
    expect(quiet).not.toContain(active)
    expect(quiet).toHaveLength(32)
  })

  it('reports real completion, limits concurrent generation and continues through errors', async () => {
    const calls:string[]=[]
    const progress:ReportCounts[]=[]
    let running=0, peak=0
    const result = await runReportBatch(['one','two','three','four','five'].map(id=>({id})),2,async id=>{
      calls.push(id)
      running++
      peak=Math.max(peak,running)
      await Promise.resolve()
      running--
      if(id==='two') throw new Error('unavailable')
      return id!=='three'
    },p=>progress.push(p))
    expect(peak).toBe(2)
    expect(calls).toEqual(['one','two','three','four','five'])
    expect(progress.map(p=>p.completed+p.failed)).toEqual([0,1,2,3,4,5])
    expect(result).toEqual({total:5,completed:3,failed:2})
  })
})
