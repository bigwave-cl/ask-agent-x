import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { z } from 'zod'
import { platformIdSchema } from '@askx/core/platform-id'
import { withFileLock } from '@askx/core/file-lock'
import { expandPlatformPath, resolvePlatformPathFlavor, type PlatformLayout, type PlatformPathFlavor } from './index.js'

/** 禁止用户注册或覆盖的保留平台标识。 */
export const RESERVED_PLATFORM_IDS = new Set(['askx', 'custom', 'agents', 'all'])

/** 用户自定义平台目录布局 schema。 */
export const userPlatformLayoutSchema = z.enum([
  'flat-with-local-subdir',
  'single-skill-root',
  'auto-root-or-children',
])

/** 单个用户自定义或内置路径覆盖平台配置 schema（严禁包含 command 等可执行字段）。 */
export const userPlatformConfigSchema = z.object({
  id: platformIdSchema,
  name: z.string().trim().min(1).max(80),
  skillsDir: z.string().trim().min(1),
  layout: userPlatformLayoutSchema.default('auto-root-or-children'),
  updatedAt: z.string().datetime(),
}).strict()

/** 用户平台配置文件 schema。 */
export const userPlatformsFileSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  updatedAt: z.string().datetime(),
  platforms: z.array(userPlatformConfigSchema),
})

/** 单个用户自定义或内置路径覆盖平台配置。 */
export type UserPlatformConfig = z.infer<typeof userPlatformConfigSchema>

/** 用户平台配置文件持久化结构。 */
export type UserPlatformsFile = z.infer<typeof userPlatformsFileSchema>

/** 用户平台配置并发 revision 冲突错误。 */
export class UserPlatformsConflictError extends Error {
  /**
   * 创建平台配置并发冲突错误。
   * @param current 当前最新的平台配置快照。
   */
  constructor(readonly current: UserPlatformsFile) {
    super(`Platform registry changed at revision ${current.revision}`)
    this.name = 'UserPlatformsConflictError'
  }
}

/** 路径安全校验上下文。 */
export interface SafePlatformDirContext {
  /** 用户主目录。 */
  homeDir: string
  /** AskX 数据目录。 */
  dataDir: string
  /** 当前已注册平台列表（用于重叠校验）。 */
  existingPlatforms: Array<{ id: string; skillsDir: string }>
  /** 编辑或覆盖时忽略自身旧路径的平台 ID。 */
  ignoreId?: string
  /** 路径解析风格。 */
  pathFlavor?: PlatformPathFlavor
}

/** 规范化比较键（Windows 下忽略盘符大小写差异）。 */
function normalizeComparePath(value: string, flavor: PlatformPathFlavor): string {
  return flavor === 'windows' ? value.toLowerCase() : value
}

/** 判断 candidate 是否等于或位于 parent 内部。 */
function isSameOrInside(
  parent: string,
  candidate: string,
  pathMod: typeof posix | typeof win32,
  flavor: PlatformPathFlavor,
): boolean {
  const left = normalizeComparePath(pathMod.resolve(parent), flavor)
  const right = normalizeComparePath(pathMod.resolve(candidate), flavor)
  const rel = pathMod.relative(left, right)
  return rel === '' || (!rel.startsWith('..') && !pathMod.isAbsolute(rel))
}

/** 判断两个目录是否相同或互为父子关系。 */
function pathsOverlap(
  left: string,
  right: string,
  pathMod: typeof posix | typeof win32,
  flavor: PlatformPathFlavor,
): boolean {
  return isSameOrInside(left, right, pathMod, flavor) || isSameOrInside(right, left, pathMod, flavor)
}

/** 获取受保护的系统目录前缀列表。 */
function protectedSystemDirs(candidate: string, pathMod: typeof posix | typeof win32, flavor: PlatformPathFlavor): string[] {
  if (flavor === 'windows') {
    const driveRoot = pathMod.parse(candidate).root || 'C:\\'
    return [
      pathMod.join(driveRoot, 'Windows'),
      pathMod.join(driveRoot, 'Program Files'),
      pathMod.join(driveRoot, 'Program Files (x86)'),
      pathMod.join(driveRoot, 'ProgramData'),
    ]
  }
  return ['/System', '/usr', '/bin', '/sbin', '/etc', '/Library', '/Applications', '/private/etc', '/dev', '/proc', '/sys', '/boot']
}

/**
 * 展开用户输入的平台路径（支持 `~/` 与 `%USERPROFILE%`），并验证为绝对路径。
 * @param rawPath 用户输入的路径。
 * @param homeDir 用户主目录。
 * @param pathFlavor 路径风格。
 * @returns 解析后的绝对路径。
 */
export function expandUserPlatformPath(
  rawPath: string,
  homeDir = homedir(),
  pathFlavor: PlatformPathFlavor = resolvePlatformPathFlavor(),
): string {
  const pathMod = pathFlavor === 'windows' ? win32 : posix
  const expanded = expandPlatformPath(rawPath, homeDir, pathFlavor)
  if (!pathMod.isAbsolute(expanded)) {
    throw new Error(`平台 Skills 目录必须是绝对路径：${rawPath}`)
  }
  return pathMod.resolve(expanded)
}

/**
 * 校验用户填写的平台 ID 是否合法且非保留关键字。
 * @param id 平台标识。
 * @returns 校验通过的平台标识。
 */
export function assertValidPlatformId(id: string): string {
  const parsed = platformIdSchema.parse(id)
  if (RESERVED_PLATFORM_IDS.has(parsed)) {
    throw new Error(`平台标识 "${parsed}" 为系统保留名称，请改用其他标识。`)
  }
  return parsed
}

/**
 * 校验用户配置的平台 Skills 目录不触碰系统根路径、主目录、AskX 内部目录或已有平台目录。
 * @param skillsDir 用户输入的目录路径。
 * @param context 校验上下文。
 * @returns 归一化后的安全绝对路径。
 */
export function assertSafePlatformSkillsDir(skillsDir: string, context: SafePlatformDirContext): string {
  const flavor = context.pathFlavor ?? resolvePlatformPathFlavor()
  const pathMod = flavor === 'windows' ? win32 : posix
  const candidate = expandUserPlatformPath(skillsDir, context.homeDir, flavor)
  const resolvedHome = pathMod.resolve(context.homeDir)
  const resolvedData = pathMod.resolve(context.dataDir)
  const root = pathMod.parse(candidate).root

  if (normalizeComparePath(candidate, flavor) === normalizeComparePath(root, flavor)) {
    throw new Error(`平台目录不能是文件系统根目录：${candidate}`)
  }
  if (isSameOrInside(candidate, resolvedHome, pathMod, flavor)) {
    throw new Error(`平台目录不能是用户主目录或其上级目录：${candidate}`)
  }
  if (pathsOverlap(candidate, resolvedData, pathMod, flavor)) {
    throw new Error(`平台目录不能与 AskX 数据目录重叠：${candidate}`)
  }
  for (const systemDir of protectedSystemDirs(candidate, pathMod, flavor)) {
    if (isSameOrInside(systemDir, candidate, pathMod, flavor)) {
      throw new Error(`平台目录不能位于受保护的系统目录中：${candidate}`)
    }
  }
  for (const existing of context.existingPlatforms) {
    if (existing.id === context.ignoreId) continue
    if (pathsOverlap(candidate, existing.skillsDir, pathMod, flavor)) {
      throw new Error(`平台目录与已有平台 "${existing.id}" 的目录重叠：${existing.skillsDir}`)
    }
  }
  return candidate
}

/** 根据展示名称推导合法的平台 slug 标识。 */
export function suggestPlatformSlug(name: string): string {
  const normalized = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return normalized || 'custom-agent'
}

/** 创建空的用户平台配置文件快照。 */
export function emptyUserPlatformsFile(): UserPlatformsFile {
  return {
    version: 1,
    revision: 0,
    updatedAt: new Date(0).toISOString(),
    platforms: [],
  }
}

/** 用户自定义平台配置的原子存储（~/.askx/platforms.json）。 */
export class UserPlatformsStore {
  /** 配置文件路径。 */
  readonly path: string
  /** 写入锁文件路径。 */
  readonly #lockPath: string

  /**
   * 创建用户平台存储实例。
   * @param dataDir AskX 数据目录。
   */
  constructor(readonly dataDir: string) {
    this.path = join(dataDir, 'platforms.json')
    this.#lockPath = join(dataDir, 'platforms.lock')
  }

  /** 读取当前用户平台配置，不存在时返回 revision=0 的空结构。 */
  async read(): Promise<UserPlatformsFile> {
    try {
      const value: unknown = JSON.parse(await readFile(this.path, 'utf8'))
      return userPlatformsFileSchema.parse(value)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyUserPlatformsFile()
      throw error
    }
  }

  /**
   * 以 revision 校验与原子替换方式写入完整用户平台配置。
   * @param platforms 新的用户平台列表。
   * @param expectedRevision 调用方基于的 revision。
   * @returns 持久化后的最新文件快照。
   */
  async write(platforms: UserPlatformConfig[], expectedRevision: number): Promise<UserPlatformsFile> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 })
    return withFileLock(
      this.#lockPath,
      async () => {
        const current = await this.read()
        if (current.revision !== expectedRevision) {
          throw new UserPlatformsConflictError(current)
        }
        const sorted = [...platforms].sort((left, right) => left.id.localeCompare(right.id))
        const parsed = userPlatformsFileSchema.parse({
          version: 1,
          revision: expectedRevision + 1,
          updatedAt: new Date().toISOString(),
          platforms: sorted,
        })
        const temporaryPath = `${this.path}.${randomUUID()}.tmp`
        await writeFile(temporaryPath, `${JSON.stringify(parsed, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
        await rename(temporaryPath, this.path)
        return parsed
      },
      { timeoutMessage: '等待用户平台配置写入锁超时。' },
    )
  }
}

export type { PlatformLayout }
