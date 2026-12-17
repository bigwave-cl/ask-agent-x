import { lstat, readdir, readlink } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Dirent } from 'node:fs'
import { stableHash } from '@askx/core'
import { detectPlatformDescriptor, type PlatformDescriptor } from '@askx/platform-adapters'
import { detectRegisteredPlatforms, resolvePlatformCatalog } from '@askx/platform-adapters/platform-registry'
import { readSkillMetadata } from './skill-metadata.js'
import {
  fingerprintManagedSkill,
  hashSkillContentOnly,
  inspectSkillManagerMetadata,
  type SkillManagerMetadata,
} from './skill-manager-metadata.js'
import type {
  SkillGroup,
  SkillGroupStatus,
  SkillLocation,
  SkillPlatformId,
  SkillPlatformStatus,
  SkillsScanReport,
} from './skill-types.js'

/** macOS 文件提供器偶发 EPERM 时的目录读取尝试次数。 */
const DIRECTORY_READ_ATTEMPTS = 3

/** Skill 目录访问失败，并保留供入口层判断的系统错误码。 */
export class SkillDirectoryAccessError extends Error {
  /** 无法访问的绝对目录。 */
  readonly path: string
  /** 文件系统返回的原始错误码。 */
  readonly causeCode: 'EACCES' | 'EPERM'

  /**
   * 创建一个可供 CLI/Web 分类处理的目录访问错误。
   * @param path 无法访问的绝对目录。
   * @param causeCode 文件系统返回的权限错误码。
   */
  constructor(path: string, causeCode: 'EACCES' | 'EPERM') {
    super(`无法读取 Skill 目录：${path} / Unable to read Skill directory: ${path}`)
    this.name = 'SkillDirectoryAccessError'
    this.path = path
    this.causeCode = causeCode
  }
}

/**
 * 读取 Skill 根目录，并容忍 macOS 对已授权目录偶发返回的瞬时 EPERM。
 * @param path 要读取的目录路径。
 * @returns 目录中的文件项。
 */
async function readSkillDirectory(path: string): Promise<Dirent[]> {
  for (let attempt = 1; attempt <= DIRECTORY_READ_ATTEMPTS; attempt += 1) {
    try {
      return await readdir(path, { withFileTypes: true })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EPERM' || attempt === DIRECTORY_READ_ATTEMPTS) throw error
      await delay(attempt * 80)
    }
  }
  return []
}

/** 一个进入统一目录扫描器的根目录来源。 */
interface SkillScanDirectory {
  /** 目录来源；askx 为内部统一源，其余为已注册平台 ID。 */
  platform: SkillLocation['platform']
  /** 要枚举的绝对目录。 */
  path: string
  /** 扫描目录布局策略。 */
  layout: PlatformDescriptor['layout']
  /** 当前根目录中普通子项的默认导入范围。 */
  importScope?: 'shared' | 'local'
}

/**
 * 生成只反映 Skill 拓扑与可写条件的稳定扫描指纹。
 * @param input 当前扫描得到的平台与 Skill 数据。
 * @returns 不受 CLI 版本探测和提示文案波动影响的指纹。
 */
export function createSkillsScanFingerprint(input: Pick<SkillsScanReport, 'platforms' | 'platformStatuses' | 'locations' | 'groups'>): string {
  const platformStates = input.platformStatuses.map(({ id, skillsDir, skillsDirExists, skillsPathKind, linkTarget, linkTargetExists, linkSupported }) => ({
    id,
    skillsDir,
    skillsDirExists,
    skillsPathKind,
    linkTarget,
    linkTargetExists,
    linkSupported,
  }))
  return stableHash({
    platforms: input.platforms,
    platformStates,
    locations: input.locations,
    groups: input.groups,
  })
}

/**
 * 对目录业务内容生成稳定指纹（单次哈希计算）。
 * @param root 要读取的目录。
 * @returns SHA-256 内容指纹。
 */
export async function hashSkillDirectory(root: string): Promise<string> {
  return hashSkillContentOnly(root)
}

/** 将完整 manager 元数据收口为扫描摘要。 */
function summarizeManagerMetadata(metadata: SkillManagerMetadata) {
  return {
    skillId: metadata.skill_id,
    version: metadata.version,
    localOnly: metadata.local_only,
    managedBy: metadata.managed_by,
    contentSha256: metadata.content_sha256,
  }
}

/** 读取一个可访问 Skill 的双指纹与 manager 状态。 */
async function inspectLocationContent(path: string) {
  const fingerprint = await fingerprintManagedSkill(path)
  const manager = await inspectSkillManagerMetadata(path, fingerprint.businessContentHash)
  return {
    contentHash: fingerprint.contentHash,
    businessContentHash: fingerprint.businessContentHash,
    managerState: manager.state,
    ...(manager.metadata ? { managerMetadata: summarizeManagerMetadata(manager.metadata) } : {}),
    ...(manager.error ? { managerError: manager.error } : {}),
  }
}

/**
 * 只读检测双层注册表中的全部 Agent 平台状态。
 * @param homeDir 可注入的用户目录。
 * @param dataDir AskX 数据目录。
 * @returns 保持目录注册顺序的平台状态列表。
 */
export async function detectSkillPlatforms(homeDir: string, dataDir?: string): Promise<SkillPlatformStatus[]> {
  return detectRegisteredPlatforms({
    homeDir,
    ...(dataDir ? { dataDir } : {}),
    includeShared: false,
  })
}

/**
 * 推导同名 Skill 分组状态。
 * @param locations 分组内的副本。
 * @returns 分组状态。
 */
function resolveGroupStatus(locations: SkillLocation[]): SkillGroupStatus {
  if (locations.some((location) => location.broken)) return 'broken'
  if (locations.some((location) => !location.metadata.valid || !location.contentHash)) return 'invalid'
  if (locations.length === 1) return 'unique'
  const hashes = new Set(locations.map((location) => location.contentHash))
  return hashes.size === 1 ? 'identical' : 'conflict'
}

/**
 * 将扫描位置聚合为逻辑 Skill。
 * @param locations 扫描到的所有位置。
 * @param platformOrder 平台排序权重表。
 * @returns 按名称稳定排序的逻辑分组。
 */
export function groupSkillLocations(locations: SkillLocation[], platformOrder: ReadonlyMap<string, number> = new Map()): SkillGroup[] {
  const grouped = new Map<string, SkillLocation[]>()
  for (const location of locations) {
    grouped.set(location.name, [...(grouped.get(location.name) ?? []), location])
  }
  const askxWeight = platformOrder.size + 100
  return [...grouped.entries()]
    .filter(([, entries]) => entries.some((entry) => entry.platform !== 'askx'))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, entries]) => {
      const ordered = [...entries].sort((left, right) => {
        const leftOrder = left.platform === 'askx' ? askxWeight : platformOrder.get(left.platform) ?? askxWeight - 1
        const rightOrder = right.platform === 'askx' ? askxWeight : platformOrder.get(right.platform) ?? askxWeight - 1
        return leftOrder - rightOrder || left.platform.localeCompare(right.platform) || left.path.localeCompare(right.path)
      })
      const status = resolveGroupStatus(ordered)
      return {
        id: stableHash({ name, locations: ordered.map((entry) => entry.id) }),
        name,
        locations: ordered,
        hashes: [...new Set(ordered.flatMap((entry) => (entry.contentHash ? [entry.contentHash] : [])))].sort(),
        status,
        recommendedAction: status === 'unique' ? 'adopt' : status === 'identical' ? 'merge' : 'keep',
      }
    })
}

/**
 * 使用同一规则扫描一个目录根，支持单 Skill 根目录与子目录两种布局。
 * @param root 已解析的扫描目录根。
 * @param scannedPaths 当前扫描已经处理的绝对路径。
 * @returns 当前目录中发现的 Skill 位置。
 */
async function scanSkillDirectory(root: SkillScanDirectory, scannedPaths: Set<string>): Promise<SkillLocation[]> {
  let entries
  try {
    entries = await readSkillDirectory(root.path)
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return []
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') {
      throw new SkillDirectoryAccessError(root.path, code)
    }
    throw error
  }

  const allowRootSkill = root.layout !== 'flat-with-local-subdir'
  const rootHasSkillFile = allowRootSkill && await lstat(join(root.path, 'SKILL.md'))
    .then((stat) => stat.isFile())
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    })

  const candidates: Array<{ name: string; path: string; importScope: 'shared' | 'local'; isRootSkill: boolean }> = []
  if (root.layout === 'single-skill-root') {
    candidates.push({ name: basename(root.path), path: root.path, importScope: root.importScope ?? 'shared', isRootSkill: true })
  } else if (rootHasSkillFile) {
    candidates.push({ name: basename(root.path), path: root.path, importScope: root.importScope ?? 'shared', isRootSkill: true })
  } else {
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue
      if (entry.name !== 'local' || !entry.isDirectory()) {
        candidates.push({ name: entry.name, path: join(root.path, entry.name), importScope: root.importScope ?? 'shared', isRootSkill: false })
        continue
      }
      const localRoot = join(root.path, entry.name)
      const localEntries = await readSkillDirectory(localRoot)
      for (const localEntry of localEntries.sort((left, right) => left.name.localeCompare(right.name))) {
        if (localEntry.name.startsWith('.') || (!localEntry.isDirectory() && !localEntry.isSymbolicLink())) continue
        candidates.push({ name: localEntry.name, path: join(localRoot, localEntry.name), importScope: 'local', isRootSkill: false })
      }
    }
  }

  const locations: SkillLocation[] = []
  for (const entry of candidates) {
    if (entry.name.startsWith('.')) continue
    const path = entry.path
    const normalizedPath = resolve(path)
    if (scannedPaths.has(normalizedPath)) continue
    scannedPaths.add(normalizedPath)
    const stat = await lstat(path)
    const id = stableHash({
      platform: root.platform,
      path,
    })
    if (stat.isSymbolicLink()) {
      const target = await readlink(path)
      try {
        const inspected = await inspectLocationContent(path)
        locations.push({
          id,
          platform: root.platform,
          name: entry.name,
          path,
          ...(entry.isRootSkill ? { isRootSkill: true } : {}),
          importScope: entry.importScope,
          kind: 'symlink',
          target,
          ...inspected,
          metadata: await readSkillMetadata(path),
          broken: false,
        })
      } catch {
        locations.push({
          id,
          platform: root.platform,
          name: entry.name,
          path,
          ...(entry.isRootSkill ? { isRootSkill: true } : {}),
          importScope: entry.importScope,
          kind: 'symlink',
          target,
          managerState: 'metadata-invalid',
          managerError: '软链目标不存在或不可读。',
          metadata: { valid: false, error: '软链目标不存在或不可读。' },
          broken: true,
        })
      }
      continue
    }
    const inspected = await inspectLocationContent(path)
    locations.push({
      id,
      platform: root.platform,
      name: entry.name,
      path,
      ...(entry.isRootSkill ? { isRootSkill: true } : {}),
      importScope: entry.importScope,
      kind: 'directory',
      ...inspected,
      metadata: await readSkillMetadata(path),
      broken: false,
    })
  }
  return locations
}

/**
 * 扫描用户明确选择的已注册平台（内置 + 用户自定义）和 AskX 内部统一源。
 * @param homeDir 用户目录。
 * @param dataDir AskX 数据目录。
 * @param platforms 本次允许扫描的平台标识；未传入时扫描全部已注册 Agent 平台。
 * @returns 只读扫描报告。
 */
export async function scanSkills(
  homeDir: string,
  dataDir: string,
  platforms?: SkillPlatformId[],
): Promise<SkillsScanReport> {
  const catalog = await resolvePlatformCatalog({ homeDir, dataDir, includeShared: false })
  const catalogById = new Map(catalog.map((entry) => [entry.id, entry]))
  const platformOrder = new Map(catalog.map((entry, index) => [entry.id, index]))

  const requestedIds = platforms === undefined
    ? catalog.map((entry) => entry.id)
    : [...new Set(platforms)]
  for (const id of requestedIds) {
    if (!catalogById.has(id)) throw new Error(`找不到已注册平台：${id}`)
  }

  const selectedDescriptors = catalog.filter((entry) => requestedIds.includes(entry.id))
  const uniquePlatforms = selectedDescriptors.map((entry) => entry.id)

  const roots: SkillScanDirectory[] = [
    ...selectedDescriptors.map((descriptor) => ({
      platform: descriptor.id,
      path: descriptor.skillsDir,
      layout: descriptor.layout,
    })),
    { platform: 'askx', path: join(dataDir, 'skills'), layout: 'flat-with-local-subdir' },
    { platform: 'askx', path: join(dataDir, 'local-skills'), layout: 'flat-with-local-subdir', importScope: 'local' },
  ]

  const locations: SkillLocation[] = []
  const scannedPaths = new Set<string>()
  for (const root of roots) {
    locations.push(...await scanSkillDirectory(root, scannedPaths))
  }

  const platformStatuses = await Promise.all(selectedDescriptors.map((descriptor) => detectPlatformDescriptor(descriptor)))
  const groups = groupSkillLocations(locations, platformOrder)
  const scannedAt = new Date().toISOString()
  const fingerprint = createSkillsScanFingerprint({ platforms: uniquePlatforms, platformStatuses, locations, groups })
  return { scannedAt, platforms: uniquePlatforms, platformStatuses, locations, groups, fingerprint }
}
