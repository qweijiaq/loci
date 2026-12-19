// 主进程共享可变单例：db 在备份恢复时会被重新绑定，故使用活绑定 + rebindDb。
import { openDb, type Db } from '../core/db/db.js'
import { dbPath } from '../core/util/paths.js'

export let db: Db = undefined as unknown as Db

/** 必须在 loadDotEnv 之后、任何其他模块使用前调用一次。 */
export function initDb(): void {
  db = openDb(dbPath(), { deferUpgrade: true })
}

export function rebindDb(next: Db): void {
  db = next
}
