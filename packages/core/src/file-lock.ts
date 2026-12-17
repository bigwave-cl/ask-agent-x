import { randomUUID } from 'node:crypto'
import { mkdir, open, stat, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 文件锁默认超时阈值（毫秒）。 */
const DEFAULT_LOCK_MAX_AGE_MS = 30_000
/** 文件锁重试间隔（毫秒）。 */
const DEFAULT_LOCK_RETRY_MS = 40
/** 文件锁默认最大重试次数。 */
const DEFAULT_LOCK_RETRIES = 75

/** 跨包共享文件锁配置。 */
export interface FileLockOptions {
  /** 认定锁文件已过期可清理的毫秒数。 */
  maxAgeMs?: number
  /** 锁被占用时的轮询等待毫秒数。 */
  retryMs?: number
  /** 最大获取尝试次数。 */
  retries?: number
  /** 获取超时时抛出的错误提示。 */
  timeoutMessage?: string
}

/**
 * 获取独占文件锁，并在陈旧锁超过过期阈值时自动清理。
 * @param lockPath 锁文件绝对路径。
 * @param options 锁超时与重试参数。
 * @returns 释放文件锁的异步函数。
 */
export async function acquireFileLock(lockPath: string, options: FileLockOptions = {}): Promise<() => Promise<void>> {
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_LOCK_MAX_AGE_MS
  const retryMs = options.retryMs ?? DEFAULT_LOCK_RETRY_MS
  const retries = options.retries ?? DEFAULT_LOCK_RETRIES
  const timeoutMessage = options.timeoutMessage ?? `等待文件锁超时：${lockPath}`
  const token = `${process.pid}-${randomUUID()}`

  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 })

  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const handle = await open(lockPath, 'wx', 0o600)
      await handle.writeFile(`${token}\n${new Date().toISOString()}\n`)
      await handle.close()
      return async () => {
        try {
          await unlink(lockPath)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      try {
        const lockStat = await stat(lockPath)
        if (Date.now() - lockStat.mtimeMs > maxAgeMs) {
          await unlink(lockPath)
          continue
        }
      } catch (lockError) {
        if ((lockError as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw lockError
      }
      await new Promise((resolve) => setTimeout(resolve, retryMs))
    }
  }
  throw new Error(timeoutMessage)
}

/**
 * 在独占文件锁保护下执行临界区任务，无论成功或失败均自动释放锁。
 * @param lockPath 锁文件绝对路径。
 * @param task 需要在锁保护内执行的异步任务。
 * @param options 锁超时与重试参数。
 * @returns 临界区任务返回值。
 */
export async function withFileLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const release = await acquireFileLock(lockPath, options)
  try {
    return await task()
  } finally {
    await release()
  }
}
