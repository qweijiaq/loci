import type { Db } from './db/db.js'
import type { IngestInput } from '../shared/protocol.js'
export type SavedTask = {
  id: string
  label: string
  input: IngestInput
  attempts: number
  error?: string
}
export function validateCapture(input: IngestInput) {
  const filled = (value: unknown) => typeof value === 'string' && !!value.trim()
  switch (input?.kind) {
    case 'url':
      if (filled(input.url) && /^https?:\/\//i.test(input.url.trim()) && URL.canParse(input.url)) return
      throw new Error('请提供完整的网页链接')
    case 'text':
      if (filled(input.text)) return
      throw new Error('请先输入要保存的文字')
    case 'file':
    case 'folder':
      if (filled(input.path)) return
      break
    case 'paths':
      if (Array.isArray(input.paths) && input.paths.length && input.paths.every(filled)) return
      break
  }
  throw new Error('没有可导入的文件，请重新选择')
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
    .map(({ payload, error, ...row }) => {
      try {
        const input = JSON.parse(payload)
        validateCapture(input)
        return { ...row, input, error: error ?? undefined }
      } catch {
        // Isolate the bad row without rewriting the original payload or blocking other jobs.
        return { ...row, input: { kind: 'paths' as const, paths: [] },
          error: '任务记录无法读取，请移除此任务并重新导入原件' }
      }
    })
}
export function failureKind(message: string) {
  if (/B 站视频页面请求被拒绝|HTTP\s*412\b|接口码 -(412|352)\b/i.test(message)) return '平台拒绝请求'
  if (/ENOSPC|disk full|磁盘空间/i.test(message)) return '磁盘空间不足，请清理空间后重试'
  if (/ENOTDIR|缺少 ffmpeg|ffmpeg 处理失败/i.test(message)) return '音视频解码失败，请检查文件或重新安装应用'
  if (/ERR_BLOCKED_BY_CLIENT|媒体下载失败.*403/i.test(message)) return '下载被拦截，请重新复制分享链接或导入本地文件'
  if (/429|quota|额度|限流/i.test(message)) return '额度或限流'
  if (/转写.*(401|403)|API key|模型连接/i.test(message)) return '请检查模型与服务配置'
  if (/401|403|登录|权限|forbidden/i.test(message)) return '需要授权'
  if (/ENOENT|文件不存在|找不到文件|no such file/i.test(message)) return '文件不可用'
  if (/timeout|timed out|超时|network|网络|ECONN|ENOTFOUND|ERR_(INTERNET_DISCONNECTED|CONNECTION|TIMED_OUT|NAME_NOT_RESOLVED)|fetch failed|\b50[234]\b/i.test(message))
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
