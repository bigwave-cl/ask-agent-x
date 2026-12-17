import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { cp, lstat, mkdir, readdir, readlink, rename, rm, stat, symlink, unlink } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'

/** 安全路径移动的可选配置。 */
export interface SafeMoveOptions {
  /** 跨卷降级复制软链接时使用的链接类型。 */
  symlinkType?: 'dir' | 'file' | 'junction'
}

/** 将路径分隔符统一为 POSIX 风格，避免跨平台比较差异。 */
function toPortablePath(path: string): string {
  return path.split(sep).join('/')
}

/** 判断路径是否存在（失效软链接也视为存在）。 */
async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** 计算单个普通文件内容的 SHA-256 摘要。 */
async function hashFileBytes(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** 递归计算目录内容指纹（绝不跟随软链接）。 */
async function hashDirectoryEntries(hash: ReturnType<typeof createHash>, root: string, directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true })
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    const absolutePath = join(directory, entry.name)
    const portablePath = toPortablePath(relative(root, absolutePath))
    const entryStat = await lstat(absolutePath)
    if (entryStat.isSymbolicLink()) {
      hash.update(`L\0${portablePath}\0${await readlink(absolutePath)}\0`)
      continue
    }
    if (entryStat.isDirectory()) {
      hash.update(`D\0${portablePath}\0`)
      await hashDirectoryEntries(hash, root, absolutePath)
      continue
    }
    if (entryStat.isFile()) {
      hash.update(`F\0${portablePath}\0${entryStat.size}\0`)
      for await (const chunk of createReadStream(absolutePath)) hash.update(chunk as Buffer)
      hash.update('\0')
      continue
    }
    hash.update(`O\0${portablePath}\0${entryStat.mode}\0`)
  }
}

/** 计算目录的完整 SHA-256 指纹。 */
async function hashDirectoryTree(root: string): Promise<string> {
  const hash = createHash('sha256')
  hash.update('directory\0')
  await hashDirectoryEntries(hash, root, root)
  return hash.digest('hex')
}

/** 推导软链接在当前系统上的安全链接类型。 */
async function resolveSymlinkType(source: string, explicitType?: SafeMoveOptions['symlinkType']): Promise<'dir' | 'file' | 'junction'> {
  if (explicitType) return explicitType
  if (process.platform !== 'win32') return 'dir'
  try {
    return (await stat(source)).isFile() ? 'file' : 'junction'
  } catch {
    return 'junction'
  }
}

/**
 * 原子移动文件、目录或软链接；跨设备/跨盘符（EXDEV）时自动降级为校验复制再替换。
 * @param source 源路径。
 * @param target 目标路径。
 * @param options 跨卷降级时的可选行为配置。
 */
export async function safeMovePath(source: string, target: string, options: SafeMoveOptions = {}): Promise<void> {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  try {
    await rename(source, target)
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
  }

  if (await pathExists(target)) {
    throw new Error(`跨卷移动目标已存在，已安全停止：${target}`)
  }

  const sourceStat = await lstat(source)
  const tempTarget = join(dirname(target), `.askx-move-${basename(target)}-${randomUUID()}.tmp`)
  let movedToTarget = false

  try {
    if (sourceStat.isSymbolicLink()) {
      const linkTarget = await readlink(source)
      const linkType = await resolveSymlinkType(source, options.symlinkType)
      await symlink(linkTarget, tempTarget, linkType)
      if ((await readlink(tempTarget)) !== linkTarget) {
        throw new Error(`跨卷移动软链接校验失败：${source}`)
      }
      await rename(tempTarget, target)
      movedToTarget = true
      await unlink(source)
      return
    }

    if (sourceStat.isFile()) {
      const expectedHash = await hashFileBytes(source)
      await cp(source, tempTarget, { preserveTimestamps: true, errorOnExist: true })
      if ((await hashFileBytes(tempTarget)) !== expectedHash) {
        throw new Error(`跨卷移动文件校验失败：${source}`)
      }
      await rename(tempTarget, target)
      movedToTarget = true
      await rm(source, { force: true })
      return
    }

    if (sourceStat.isDirectory()) {
      const expectedHash = await hashDirectoryTree(source)
      await cp(source, tempTarget, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true,
        errorOnExist: true,
      })
      if ((await hashDirectoryTree(tempTarget)) !== expectedHash) {
        throw new Error(`跨卷移动目录校验失败：${source}`)
      }
      await rename(tempTarget, target)
      movedToTarget = true
      await rm(source, { recursive: true, force: true })
      return
    }

    throw new Error(`不支持跨卷移动的文件类型：${source}`)
  } catch (fallbackError) {
    if (movedToTarget) {
      await rm(target, { recursive: true, force: true }).catch(() => undefined)
    } else {
      await rm(tempTarget, { recursive: true, force: true }).catch(() => undefined)
    }
    throw fallbackError
  }
}
