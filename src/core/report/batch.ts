export interface ReportCounts {
  completed: number
  failed: number
  total: number
}

/** 每份内容按写入结果而非请求返回计数。失败不阻止后续资料。 */
export async function runReportBatch(
  rows: { id: string }[],
  concurrency: number,
  generate: (id: string) => Promise<boolean>,
  onProgress: (counts: ReportCounts) => void,
): Promise<ReportCounts> {
  const counts = { total: rows.length, completed: 0, failed: 0 }
  let cursor = 0
  onProgress({ ...counts })
  const worker = async () => {
    while (cursor < rows.length) {
      const row = rows[cursor++]!
      try {
        if (await generate(row.id)) counts.completed++
        else counts.failed++
      } catch {
        counts.failed++
      }
      onProgress({ ...counts })
    }
  }
  const workers = Math.min(rows.length, Math.max(1, Math.floor(concurrency) || 1))
  await Promise.all(Array.from({ length: workers }, worker))
  return counts
}
