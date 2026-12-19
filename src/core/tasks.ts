import type { Db } from './db/db.js'
import type { IngestInput } from '../shared/protocol.js'
export type SavedTask = {
  id: string
  label: string
  input: IngestInput
  attempts: number
  error?: string
}
export function storeTask(db: Db, task: Pick<SavedTask, 'id' | 'label' | 'input'>) {
  db.run(
    'INSERT INTO capture_task(id,label,payload) VALUES(?,?,?)',
    task.id,
    task.label,
    JSON.stringify(task.input),
  )
}
export function readTasks(db: Db): SavedTask[] {
  return db
    .all<{
      id: string
      label: string
      payload: string
      attempts: number
      error: string | null
    }>('SELECT id,label,payload,attempts,error FROM capture_task ORDER BY rowid')
    .map(({ payload, error, ...row }) => ({
      ...row,
      input: JSON.parse(payload),
      error: error ?? undefined,
    }))
}
export function failureKind(message: string) {
  if (/429|quota|额度|限流/i.test(message)) return '额度或限流'
  if (/401|403|登录|权限|forbidden/i.test(message)) return '需要授权'
  if (/ENOENT|文件不存在|找不到文件|no such file/i.test(message)) return '文件不可用'
  if (/timeout|timed out|超时|network|网络|ECONN|fetch failed|\b50[234]\b/i.test(message))
    return '网络异常'
  return '处理失败'
}
export function failTask(db: Db, id: string, message: string, attempts: number) {
  const retry = attempts < 2 && failureKind(message) === '网络异常'
  db.run(
    'UPDATE capture_task SET state=?,attempts=?,error=? WHERE id=?',
    retry ? 'queued' : 'failed',
    attempts + 1,
    retry ? null : message,
    id,
  )
  return retry
}
