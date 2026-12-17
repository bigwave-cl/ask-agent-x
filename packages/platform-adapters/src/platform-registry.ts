import { homedir } from 'node:os'
import {
  buildBuiltinDescriptor,
  detectPlatformDescriptor,
  loadBuiltinPlatformCatalog,
  resolvePlatformPathFlavor,
  type PlatformDescriptor,
  type PlatformDetection,
  type PlatformPathFlavor,
} from './index.js'
import {
  expandUserPlatformPath,
  UserPlatformsStore,
  type UserPlatformConfig,
} from './user-platforms-store.js'

/** 合并双层平台目录时的解析参数。 */
export interface ResolvePlatformCatalogOptions {
  /** 用户主目录。 */
  homeDir?: string
  /** AskX 数据目录；提供且未直接传 userPlatforms 时从磁盘读取。 */
  dataDir?: string
  /** 显式传入的用户平台覆盖/新增列表（优先于读取磁盘）。 */
  userPlatforms?: UserPlatformConfig[]
  /** 路径解析风格。 */
  pathFlavor?: PlatformPathFlavor
  /** Node 运行时平台。 */
  runtimePlatform?: NodeJS.Platform
  /** 是否包含 role=shared 的共享发现目录（如 agents）；默认 false 只返回 Agent 平台。 */
  includeShared?: boolean
}

/** 批量探测双层平台目录时的参数。 */
export interface DetectRegisteredPlatformsOptions extends ResolvePlatformCatalogOptions {}

/**
 * 合并内置声明式平台目录与用户自定义/覆盖平台配置。
 * @param options 主目录、用户平台配置与过滤选项。
 * @returns 归一化后的完整平台描述列表（内置平台保持目录顺序，用户平台按 ID 排序跟在其后）。
 */
export async function resolvePlatformCatalog(options: ResolvePlatformCatalogOptions = {}): Promise<PlatformDescriptor[]> {
  const runtimePlatform = options.runtimePlatform ?? process.platform
  const pathFlavor = options.pathFlavor ?? resolvePlatformPathFlavor(runtimePlatform)
  const homeDir = options.homeDir ?? homedir()
  const userEntries = options.userPlatforms
    ?? (options.dataDir ? (await new UserPlatformsStore(options.dataDir).read()).platforms : [])
  const userById = new Map(userEntries.map((entry) => [entry.id, entry]))

  const builtins = loadBuiltinPlatformCatalog().map((entry) => {
    const base = buildBuiltinDescriptor(entry, homeDir, pathFlavor, runtimePlatform)
    const override = userById.get(entry.id)
    if (!override || base.role === 'shared') return base
    return {
      ...base,
      name: override.name,
      skillsDir: expandUserPlatformPath(override.skillsDir, homeDir, pathFlavor),
      layout: override.layout,
      overridden: true,
    } satisfies PlatformDescriptor
  })

  const builtinIds = new Set(builtins.map((entry) => entry.id))
  const customUsers: PlatformDescriptor[] = userEntries
    .filter((entry) => !builtinIds.has(entry.id))
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((entry) => ({
      id: entry.id,
      role: 'agent',
      source: 'user',
      name: entry.name,
      skillsDir: expandUserPlatformPath(entry.skillsDir, homeDir, pathFlavor),
      layout: entry.layout,
      rootSymlinkSupported: true,
      copySyncSupported: true,
    }))

  const combined = [...builtins, ...customUsers]
  return options.includeShared ? combined : combined.filter((entry) => entry.role !== 'shared')
}

/**
 * 异步只读探测双层注册表中的全部平台。
 * @param options 探测范围与路径参数。
 * @returns 平台只读检测结果列表。
 */
export async function detectRegisteredPlatforms(options: DetectRegisteredPlatformsOptions = {}): Promise<PlatformDetection[]> {
  const descriptors = await resolvePlatformCatalog(options)
  return Promise.all(descriptors.map((descriptor) => detectPlatformDescriptor(descriptor)))
}
