import { mkdtemp, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acquireFileLock, withFileLock } from './file-lock.js'

describe('file-lock', () => {
  it('串行化并发临界区并自动释放锁文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'askx-lock-'))
    const lockPath = join(dir, 'test.lock')
    const order: string[] = []

    const first = withFileLock(lockPath, async () => {
      order.push('first:start')
      await new Promise((resolve) => setTimeout(resolve, 60))
      order.push('first:end')
      return 1
    })

    await new Promise((resolve) => setTimeout(resolve, 15))
    const second = withFileLock(lockPath, async () => {
      order.push('second:start')
      order.push('second:end')
      return 2
    }, { retryMs: 10, retries: 40 })

    expect(await Promise.all([first, second])).toEqual([1, 2])
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end'])
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('清理超过 maxAgeMs 的陈旧锁文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'askx-lock-stale-'))
    const lockPath = join(dir, 'stale.lock')
    await writeFile(lockPath, '99999\n2020-01-01T00:00:00.000Z\n', 'utf8')
    const staleDate = new Date(Date.now() - 10_000)
    await utimes(lockPath, staleDate, staleDate)

    const release = await acquireFileLock(lockPath, { maxAgeMs: 1_000, retryMs: 10, retries: 5 })
    await release()
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('在锁持续被占用时按预期超时失败', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'askx-lock-timeout-'))
    const lockPath = join(dir, 'busy.lock')
    const release = await acquireFileLock(lockPath)

    try {
      await expect(
        acquireFileLock(lockPath, { maxAgeMs: 60_000, retryMs: 10, retries: 3, timeoutMessage: 'custom timeout' }),
      ).rejects.toThrow('custom timeout')
    } finally {
      await release()
    }
  })
})
