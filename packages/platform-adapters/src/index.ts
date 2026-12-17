import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, readlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, posix, resolve, win32 } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { platformIdSchema } from '@askx/core/platform-id'
import builtinPlatformsRaw from '../catalog/platforms.json' with { type: 'json' }

const execFileAsync = promisify(execFile)

/** 安全命令名白名单，禁止任何 Shell 元字符或路径分隔符。 */
const SAFE_COMMAND_PATTERN = /^[a-zA-Z0-9._-]+$/

/** 平台标识类型（支持内置与用户自定义 slug）。 */
export type PlatformId = z.infer<typeof platformIdSchema>

/** 平台预设目录使用的路径风格。 */
export type PlatformPathFlavor = 'posix' | 'windows'

/** Node 创建受管目录链接时使用的链接类型。 */
export type ManagedDirectoryLinkType = 'dir' | 'junction'

/** 平台 Skills 根路径当前的文件系统类型。 */
export type PlatformSkillsPathKind = 'missing' | 'directory' | 'symlink' | 'other'

/** 平台在系统中的定位角色。 */
export type PlatformRole = 'shared' | 'agent'

/** 平台配置的来源层。 */
export type PlatformSource = 'builtin' | 'user'

/** 平台 Skills 根目录枚举布局策略。 */
export type PlatformLayout = 'flat-with-local-subdir' | 'single-skill-root' | 'auto-root-or-children'

/** 内置声明式平台目录条目的 Zod 校验规则。 */
export const builtinPlatformCatalogEntrySchema = z.object({
  id: platformIdSchema,
  role: z.enum(['shared', 'agent']).default('agent'),
  name: z.string().min(1),
  iconKey: z.string().min(1).optional(),
  skillsDir: z.object({
    posix: z.string().min(1),
    windows: z.string().min(1),
  }),
  detection: z.object({
    command: z.string().regex(SAFE_COMMAND_PATTERN).optional(),
    markers: z.object({
      darwin: z.array(z.string().min(1)).default([]),
      linux: z.array(z.string().min(1)).default([]),
      win32: z.array(z.string().min(1)).default([]),
    }).default({ darwin: [], linux: [], win32: [] }),
  }).default({ markers: { darwin: [], linux: [], win32: [] } }),
  capabilities: z.object({
    rootSymlink: z.boolean().default(true),
    copySync: z.boolean().default(true),
    layout: z.enum(['flat-with-local-subdir', 'single-skill-root', 'auto-root-or-children']).default('flat-with-local-subdir'),
  }).default({ rootSymlink: true, copySync: true, layout: 'flat-with-local-subdir' }),
  notes: z.array(z.string()).default([]),
})

/** 内置声明式平台目录 schema。 */
export const builtinPlatformCatalogSchema = z.array(builtinPlatformCatalogEntrySchema).superRefine((entries, context) => {
  const seen = new Set<string>()
  entries.forEach((entry, index) => {
    if (seen.has(entry.id)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'id'], message: `内置平台标识重复：${entry.id}` })
    }
    seen.add(entry.id)
  })
})

/** 内置声明式平台目录条目。 */
export type BuiltinPlatformCatalogEntry = z.infer<typeof builtinPlatformCatalogEntrySchema>

/** 归一化后的平台描述信息。 */
export interface PlatformDescriptor {
  /** 平台标识。 */
  id: PlatformId
  /** 平台定位角色（共享发现目录或独立 Agent）。 */
  role: PlatformRole
  /** 配置来源（内置或用户自建）。 */
  source: PlatformSource
  /** 是否存在用户配置覆盖内置路径。 */
  overridden?: boolean
  /** 平台展示名称。 */
  name: string
  /** 可选前端图标键。 */
  iconKey?: string
  /** 用于只读版本探测的命令（仅限内置白名单平台）。 */
  command?: string
  /** 平台约定的 Skills 根目录。 */
  skillsDir: string
  /** 用于安装检测的本地标记路径列表。 */
  markers?: string[]
  /** 平台支持的目录扫描布局。 */
  layout: PlatformLayout
  /** 平台能力是否允许根目录软链。 */
  rootSymlinkSupported: boolean
  /** 平台是否允许作为一次性复制分发目标。 */
  copySyncSupported: boolean
  /** 目录自带说明。 */
  notes?: string[]
}

/** 平台只读探测结果。 */
export interface PlatformDetection extends PlatformDescriptor {
  /** 是否检测到平台命令或本地安装标记。 */
  installed: boolean
  /** Skills 根路径是否已经存在。 */
  skillsDirExists: boolean
  /** Skills 根路径本身的文件系统类型，不跟随软链。 */
  skillsPathKind: PlatformSkillsPathKind
  /** Skills 根路径为软链时解析后的绝对目标。 */
  linkTarget?: string
  /** 软链目标当前是否存在。 */
  linkTargetExists?: boolean
  /** 探测到的平台版本。 */
  version?: string
  /** 当前文件系统路径和平台能力是否允许切换为目录软链。 */
  linkSupported: boolean
  /** 可解释的检测说明。 */
  notes: string[]
}

/** 缓存经过校验的内置声明式平台目录。 */
let cachedBuiltinCatalog: BuiltinPlatformCatalogEntry[] | undefined

/**
 * 加载内置声明式平台目录。
 * @returns 经过 Zod 校验的内置平台定义列表。
 */
export function loadBuiltinPlatformCatalog(): BuiltinPlatformCatalogEntry[] {
  if (!cachedBuiltinCatalog) {
    cachedBuiltinCatalog = builtinPlatformCatalogSchema.parse(builtinPlatformsRaw)
  }
  return cachedBuiltinCatalog
}

/**
 * 根据运行系统选择平台预设目录的路径风格。
 * @param runtimePlatform Node 运行时平台。
 * @returns Windows 使用 win32 路径，其余系统使用 POSIX 路径。
 */
export function resolvePlatformPathFlavor(runtimePlatform: NodeJS.Platform = process.platform): PlatformPathFlavor {
  return runtimePlatform === 'win32' ? 'windows' : 'posix'
}

/**
 * 根据运行系统选择平台根目录链接类型。
 * @param runtimePlatform Node 运行时平台。
 * @returns Windows 使用目录 junction，macOS/Linux 使用目录软链接。
 */
export function managedDirectoryLinkType(runtimePlatform: NodeJS.Platform = process.platform): ManagedDirectoryLinkType {
  return runtimePlatform === 'win32' ? 'junction' : 'dir'
}

/**
 * 按指定用户主目录和系统风格展开可移植路径模板。
 * @param template 含 `~` 或白名单环境变量前缀的路径模板。
 * @param home 可注入的用户主目录。
 * @param pathFlavor 目标路径风格。
 * @returns 展开后的本机绝对路径。
 */
export function expandPlatformPath(
  template: string,
  home = homedir(),
  pathFlavor: PlatformPathFlavor = resolvePlatformPathFlavor(),
): string {
  const path = pathFlavor === 'windows' ? win32 : posix
  const trimmed = template.trim()
  if (trimmed === '~') return home
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return path.join(home, trimmed.slice(2))
  if (trimmed.startsWith('$HOME/') || trimmed.startsWith('$HOME\\')) return path.join(home, trimmed.slice('$HOME/'.length))
  if (trimmed.startsWith('$XDG_CONFIG_HOME/') || trimmed.startsWith('$XDG_CONFIG_HOME\\')) {
    const xdgRoot = pathFlavor === 'posix' && process.env.XDG_CONFIG_HOME ? process.env.XDG_CONFIG_HOME : path.join(home, '.config')
    return path.join(xdgRoot, trimmed.slice('$XDG_CONFIG_HOME/'.length))
  }
  if (trimmed.startsWith('%USERPROFILE%\\') || trimmed.startsWith('%USERPROFILE%/')) {
    return path.join(home, trimmed.slice('%USERPROFILE%\\'.length))
  }
  if (trimmed.startsWith('%APPDATA%\\') || trimmed.startsWith('%APPDATA%/')) {
    const appData = pathFlavor === 'windows' && process.env.APPDATA ? process.env.APPDATA : path.join(home, 'AppData', 'Roaming')
    return path.join(appData, trimmed.slice('%APPDATA%\\'.length))
  }
  if (trimmed.startsWith('%LOCALAPPDATA%\\') || trimmed.startsWith('%LOCALAPPDATA%/')) {
    const localAppData = pathFlavor === 'windows' && process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA : path.join(home, 'AppData', 'Local')
    return path.join(localAppData, trimmed.slice('%LOCALAPPDATA%\\'.length))
  }
  return trimmed
}

/** 解析当前运行时应读取的 marker 分支。 */
function resolveMarkerPlatformKey(runtimePlatform: NodeJS.Platform, pathFlavor: PlatformPathFlavor): 'darwin' | 'linux' | 'win32' {
  if (pathFlavor === 'windows' || runtimePlatform === 'win32') return 'win32'
  return runtimePlatform === 'linux' ? 'linux' : 'darwin'
}

/**
 * 将声明式内置条目转换为当前设备可用的平台描述。
 * @param entry 内置平台目录条目。
 * @param home 用户主目录。
 * @param pathFlavor 当前路径风格。
 * @param runtimePlatform 当前运行平台。
 * @returns 归一化后的平台描述。
 */
export function buildBuiltinDescriptor(
  entry: BuiltinPlatformCatalogEntry,
  home = homedir(),
  pathFlavor: PlatformPathFlavor = resolvePlatformPathFlavor(),
  runtimePlatform: NodeJS.Platform = process.platform,
): PlatformDescriptor {
  const markerKey = resolveMarkerPlatformKey(runtimePlatform, pathFlavor)
  const rawMarkers = entry.detection.markers[markerKey]
  return {
    id: entry.id,
    role: entry.role,
    source: 'builtin',
    name: entry.name,
    ...(entry.iconKey ? { iconKey: entry.iconKey } : {}),
    ...(entry.detection.command ? { command: entry.detection.command } : {}),
    skillsDir: expandPlatformPath(pathFlavor === 'windows' ? entry.skillsDir.windows : entry.skillsDir.posix, home, pathFlavor),
    markers: rawMarkers.map((marker) => expandPlatformPath(marker, home, pathFlavor)),
    layout: entry.capabilities.layout,
    rootSymlinkSupported: entry.capabilities.rootSymlink,
    copySyncSupported: entry.capabilities.copySync,
    ...(entry.notes.length ? { notes: [...entry.notes] } : {}),
  }
}

/**
 * 生成内置声明式平台目录中全部已知平台的用户级 Skills 目录。
 * @param home 用户主目录。
 * @param pathFlavor 当前系统路径风格。
 * @param runtimePlatform Node 运行时平台。
 * @returns 固定顺序的内置平台描述。
 */
export function platformDescriptors(
  home = homedir(),
  pathFlavor: PlatformPathFlavor = resolvePlatformPathFlavor(),
  runtimePlatform: NodeJS.Platform = process.platform,
): PlatformDescriptor[] {
  return loadBuiltinPlatformCatalog().map((entry) => buildBuiltinDescriptor(entry, home, pathFlavor, runtimePlatform))
}

function numericVersion(value: string): number[] {
  return value.match(/\d+(?:\.\d+){1,3}/)?.[0].split('.').map(Number) ?? []
}

/**
 * 比较语义/点分数字版本号是否不低于最低要求。
 * @param actual 实际检测到的版本字符串。
 * @param minimum 最低要求版本字符串。
 * @returns 实际版本大于等于最低版本时返回 true。
 */
export function versionAtLeast(actual: string, minimum: string): boolean {
  const left = numericVersion(actual)
  const right = numericVersion(minimum)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return true
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * 只读获取平台 Skills 根路径快照。
 * @param path 平台 Skills 根路径。
 * @returns 不跟随软链的路径类型与软链目标。
 */
export async function inspectSkillsPath(path: string): Promise<Pick<PlatformDetection, 'skillsDirExists' | 'skillsPathKind' | 'linkTarget' | 'linkTargetExists'>> {
  try {
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) {
      const rawTarget = await readlink(path)
      const linkTarget = isAbsolute(rawTarget) ? resolve(rawTarget) : resolve(dirname(path), rawTarget)
      return { skillsDirExists: await pathExists(path), skillsPathKind: 'symlink', linkTarget, linkTargetExists: await pathExists(linkTarget) }
    }
    return { skillsDirExists: true, skillsPathKind: stat.isDirectory() ? 'directory' : 'other' }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return { skillsDirExists: false, skillsPathKind: 'missing' }
    throw error
  }
}

/**
 * 查找目标路径最近的已存在父目录。
 * @param path 预计创建软链的目标路径。
 * @returns 最近的已存在目录。
 */
async function findExistingAncestor(path: string): Promise<string> {
  let candidate = dirname(path)
  while (true) {
    try {
      const stat = await lstat(candidate)
      if (stat.isDirectory()) return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const parent = dirname(candidate)
    if (parent === candidate) return candidate
    candidate = parent
  }
}

/**
 * 只读判断 Skills 根路径能否被备份并替换为目录软链。
 * @param skillsDir 平台 Skills 根路径。
 * @returns 当前文件系统权限是否允许根目录接入。
 */
async function canBindSkillsRoot(skillsDir: string): Promise<boolean> {
  try {
    const ancestor = await findExistingAncestor(skillsDir)
    await access(ancestor, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 读取内置白名单命令的版本号；绝不通过 Shell 拼接执行。
 * @param command 经过白名单校验的固定命令名。
 * @returns 可识别的版本输出，探测失败时为空。
 */
async function readCommandVersion(command: string): Promise<string | undefined> {
  if (!SAFE_COMMAND_PATTERN.test(command)) return undefined
  try {
    const result = await execFileAsync(command, ['--version'], { timeout: 1500 })
    return `${result.stdout || result.stderr}`.trim() || undefined
  } catch {
    return undefined
  }
}

/**
 * 对单个归一化平台描述执行只读探测。
 * @param descriptor 归一化平台描述。
 * @returns 只读探测结果。
 */
export async function detectPlatformDescriptor(descriptor: PlatformDescriptor): Promise<PlatformDetection> {
  const skillsPath = await inspectSkillsPath(descriptor.skillsDir)
  // 用户自定义平台禁止触发外部命令探测，只进行安全文件系统检查。
  const version = descriptor.source === 'builtin' && descriptor.command
    ? await readCommandVersion(descriptor.command)
    : undefined
  const markerCandidates = descriptor.markers?.length
    ? descriptor.markers
    : [dirname(descriptor.skillsDir), descriptor.skillsDir]
  const detectedMarker = (await Promise.all(
    markerCandidates.map(async (path) => (await pathExists(path) ? path : undefined)),
  )).find(Boolean)
  const installed = Boolean(version || detectedMarker || skillsPath.skillsDirExists)
  const writable = await canBindSkillsRoot(descriptor.skillsDir)
  const linkSupported = descriptor.rootSymlinkSupported && writable
  const notes: string[] = [...(descriptor.notes ?? [])]
  if (!version && detectedMarker && descriptor.role !== 'shared') {
    notes.push(`Detected desktop application or user configuration: ${detectedMarker}`)
  }
  if (!descriptor.rootSymlinkSupported) {
    notes.push('This platform is configured as copy-only and does not use root symlinks.')
  } else if (!writable) {
    notes.push('The Skills root path is not writable and cannot be replaced with a managed directory link.')
  }
  return {
    ...descriptor,
    ...skillsPath,
    installed,
    ...(version ? { version } : {}),
    linkSupported,
    notes,
  }
}

/**
 * 只读检测内置平台命令、预设目录和目录链接能力。
 * @param home 用户主目录。
 * @param runtimePlatform Node 运行时平台。
 * @returns 固定顺序的内置平台检测结果。
 */
export async function detectPlatforms(
  home = homedir(),
  runtimePlatform: NodeJS.Platform = process.platform,
): Promise<PlatformDetection[]> {
  const descriptors = platformDescriptors(home, resolvePlatformPathFlavor(runtimePlatform), runtimePlatform)
  return Promise.all(descriptors.map((descriptor) => detectPlatformDescriptor(descriptor)))
}
