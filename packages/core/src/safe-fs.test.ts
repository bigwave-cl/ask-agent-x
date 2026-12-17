import { lstat, mkdir, mkdtemp, readFile, readlink, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const exdevState = vi.hoisted(() => ({ forceExdev: false, failRemoveSource: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: vi.fn(async (...args: Parameters<typeof actual.rename>) => {
      if (exdevState.forceExdev && !String(args[0]).includes('.askx-move-')) {
        const error = new Error('cross-device link not permitted') as NodeJS.ErrnoException
        error.code = 'EXDEV'
        throw error
      }
      return actual.rename(...args)
    }),
    rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
      if (exdevState.failRemoveSource && !String(args[0]).includes('.askx-move-') && !String(args[0]).includes('target')) {
        throw new Error('source remove denied')
      }
      return actual.rm(...args)
    }),
  }
})

import { safeMovePath } from './safe-fs.js'

describe('safeMovePath', () => {
  beforeEach(() => {
    exdevState.forceExdev = false
    exdevState.failRemoveSource = false
  })

  it('同卷直接原子移动目录与文件', async () => {
    const root = await mkdtemp(join(tmpdir(), 'askx-safe-move-'))
    const source = join(root, 'source')
    const target = join(root, 'nested', 'target')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'SKILL.md'), '# demo\n', 'utf8')

    await safeMovePath(source, target)

    await expect(lstat(source)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('# demo\n')
  })

  it('EXDEV 跨卷降级时完整校验目录并保留内部软链', async () => {
    const root = await mkdtemp(join(tmpdir(), 'askx-safe-move-exdev-dir-'))
    const source = join(root, 'source-dir')
    const target = join(root, 'target-dir')
    await mkdir(join(source, 'sub'), { recursive: true })
    await writeFile(join(source, 'sub', 'a.txt'), 'hello', 'utf8')
    await symlink('../missing-target', join(source, 'rel-link'))

    exdevState.forceExdev = true
    await safeMovePath(source, target)

    await expect(lstat(source)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(target, 'sub', 'a.txt'), 'utf8')).toBe('hello')
    expect((await lstat(join(target, 'rel-link'))).isSymbolicLink()).toBe(true)
    expect(await readlink(join(target, 'rel-link'))).toBe('../missing-target')
  })

  it('EXDEV 跨卷降级时安全移动普通文件与顶层软链', async () => {
    const root = await mkdtemp(join(tmpdir(), 'askx-safe-move-exdev-file-'))
    const fileSource = join(root, 'file.txt')
    const fileTarget = join(root, 'moved.txt')
    const linkTargetDir = join(root, 'real')
    const linkSource = join(root, 'top-link')
    const linkDest = join(root, 'moved-link')
    await mkdir(linkTargetDir)
    await writeFile(fileSource, 'payload', 'utf8')
    await symlink(linkTargetDir, linkSource, 'dir')

    exdevState.forceExdev = true
    await safeMovePath(fileSource, fileTarget)
    await safeMovePath(linkSource, linkDest)

    await expect(lstat(fileSource)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(linkSource)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(fileTarget, 'utf8')).toBe('payload')
    expect((await lstat(linkDest)).isSymbolicLink()).toBe(true)
    expect(await readlink(linkDest)).toBe(linkTargetDir)
  })

  it('EXDEV 删除源失败时自动清理目标以保持回滚前状态一致', async () => {
    const root = await mkdtemp(join(tmpdir(), 'askx-safe-move-rollback-'))
    const source = join(root, 'source-file.txt')
    const target = join(root, 'target-file.txt')
    await writeFile(source, 'keep-me', 'utf8')

    exdevState.forceExdev = true
    exdevState.failRemoveSource = true

    await expect(safeMovePath(source, target)).rejects.toThrow('source remove denied')
    expect(await readFile(source, 'utf8')).toBe('keep-me')
    await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
