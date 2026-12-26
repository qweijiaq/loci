import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Work } from '../../shared/desk.js'
import { fullDateTime, middleEllipsis, readError } from '../lib.js'
import { pendingLibraryEdits, retireLibraryEdits } from './useSourceEdits.js'
import { useModalFocus } from './useModalFocus.js'

interface Props {
  info: NonNullable<Work['previewBackup'][1]>
  edits: Record<string, string>
  lock: (value: boolean) => void
  close: () => void
}

export function RestoreDialog({ info, edits, lock, close }: Props) {
  const [busy, setBusy] = useState(false)
  const [success, setSuccess] = useState<{ count: number; archive?: string } | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const started = useRef(false)
  const modal = useModalFocus(true, '[data-cancel]')
  const count = Object.keys(edits).length

  useLayoutEffect(() => {
    lock(true)
    return () => lock(false)
  }, [lock])
  useLayoutEffect(() => {
    if (busy) modal.current?.focus()
    else if (success || error) modal.current?.querySelector<HTMLButtonElement>('[data-return]')?.focus()
  }, [busy, success, error])

  async function restore() {
    if (started.current) return
    started.current = true
    setBusy(true)
    try {
      const current = pendingLibraryEdits()
      if (Object.keys(current).length !== count || Object.keys(current).some(k => current[k] !== edits[k])) {
        throw new Error('本机草稿刚刚发生变化。请返回重新预览，确认要保留的改动。')
      }
      const result = await window.kg.restoreLibrary(info.token, edits)
      if (!result.ok || !result.manifest) throw new Error('资料库未恢复，请重新预览后再试。')
      setSuccess({ count: result.manifest.sources, archive: result.draftArchive })
      retireLibraryEdits(edits)
    } catch (reason) {
      setError(readError(reason))
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div className="palette-backdrop restore-layer" ref={modal} tabIndex={-1}
      role="dialog" aria-modal="true" aria-labelledby="restore-title" aria-describedby="restore-detail"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.key !== 'Escape') return
        event.stopPropagation()
        if (!started.current || (error && !success)) close()
      }}>
      <section className="restore-dialog">
        <h2 id="restore-title">{success ? '资料库已恢复' : error ? '未能恢复资料库' : busy ? '正在恢复资料库' : '恢复这份备份？'}</h2>
        <div id="restore-detail" role="status">
          {success ? <>
            <p>已恢复 {success.count} 篇资料。原资料库和原件的副本保留在本机。</p>
            {success.archive && <>
              <p>{count} 份未提交的改动已另存到旧库备份旁。</p>
              <div className="restore-path" data-tip={success.archive}>{error ? success.archive : middleEllipsis(success.archive, 48)}</div>
            </>}
          </> : busy ? <p>正在检查备份并切换到恢复后的资料库，请保持窗口打开。</p>
            : !error && <>
              <p>{fullDateTime(info.createdAt)} 创建</p>
              <dl>
                <div><dt>资料</dt><dd>{info.sources} 篇</dd></div>
                <div><dt>原文件</dt><dd>{info.rawFiles} 个</dd></div>
                <div><dt>笔记</dt><dd>{info.notes ?? '—'} 条</dd></div>
                <div><dt>草稿</dt><dd>{info.drafts ?? '—'} 篇</dd></div>
              </dl>
              <p>将替换当前资料库。旧库和原件会保留在本机。</p>
              {count > 0 && <p>{count} 份未提交的改动将另存到旧库备份旁。</p>}
              {info.needsRepair && <p>备份中有异常记录。将先备份，在副本上修复，复检通过后再替换。</p>}
            </>}
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        {!busy && <footer>
          {success ? <>
            {success.archive && <button className="btn" onClick={() => {
              void navigator.clipboard.writeText(success.archive!).then(() => setCopied(true))
                .catch(() => setError('复制失败，可直接选中上方路径复制。'))
            }}>{copied ? '路径已复制' : '复制改动文件路径'}</button>}
            <button className="btn btn-primary" data-return onClick={() => window.location.reload()}>进入资料库</button>
          </> : error ? <button className="btn" data-return onClick={close}>返回设置</button> : <>
            <button className="btn btn-ghost" data-cancel onClick={close}>取消</button>
            <button className="btn btn-primary" onClick={() => void restore()}>确认恢复</button>
          </>}
        </footer>}
      </section>
    </div>, document.body,
  )
}
