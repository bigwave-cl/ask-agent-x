import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { withFileLock } from '@askx/core/file-lock'
import { loadBuiltinPlatformCatalog } from '@askx/platform-adapters'
import { RESERVED_PLATFORM_IDS, suggestPlatformSlug } from '@askx/platform-adapters/user-platforms-store'
import {
  managedLocalSkillRecordSchema,
  managedSkillRecordSchema,
  skillPlatformIdSchema,
  skillsManifestSchema,
  type ManagedEndpointBinding,
  type SkillsManifest,
} from './skill-types.js'

/** 旧版目录备份引用 schema（v1/v2/v3 只读兼容）。 */
const legacyBackupMoveSchema = z.object({
  originalPath: z.string().min(1),
  backupPath: z.string().min(1),
})

/** v2/v3 平台根目录绑定 schema（仅用于只读升级）。 */
const legacyPlatformBindingSchema = z.object({
  platform: skillPlatformIdSchema,
  path: z.string().min(1),
  target: z.string().min(1),
  originalRootBackup: legacyBackupMoveSchema.optional(),
  updatedAt: z.string().datetime(),
  suspendedAt: z.string().datetime().optional(),
  suspendedPath: z.string().min(1).optional(),
})

/** v2/v3 自定义目录软链绑定 schema（仅用于只读升级）。 */
const legacyCustomLinkBindingSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
  target: z.string().min(1),
  originalRootBackup: legacyBackupMoveSchema.optional(),
  updatedAt: z.string().datetime(),
  suspendedAt: z.string().datetime().optional(),
  suspendedPath: z.string().min(1).optional(),
})

/** v2/v3 自定义扫描目录 schema（仅用于只读升级）。 */
const legacyCustomScanRootSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
})

/** 旧版逐 Skill 软链 Manifest，仅用于只读升级。 */
const legacyV1ManifestSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  initializedAt: z.string().datetime(),
  lastScan: z.object({
    scannedAt: z.string().datetime(),
    fingerprint: z.string().min(1),
    platforms: z.array(skillPlatformIdSchema).min(1),
  }),
  skills: z.array(managedSkillRecordSchema.extend({
    bindings: z.array(z.object({
      platform: skillPlatformIdSchema,
      path: z.string().min(1),
      target: z.string().min(1),
    })),
  })),
})

/** v2/v3 根目录软链 Manifest，仅用于只读升级。 */
const legacyV2OrV3ManifestSchema = z.object({
  version: z.union([z.literal(2), z.literal(3)]),
  revision: z.number().int().nonnegative(),
  initializedAt: z.string().datetime(),
  lastScan: z.object({
    scannedAt: z.string().datetime(),
    fingerprint: z.string().min(1),
    platforms: z.array(skillPlatformIdSchema),
  }),
  skills: z.array(managedSkillRecordSchema),
  localSkills: z.array(managedLocalSkillRecordSchema).default([]),
  customRoots: z.array(legacyCustomScanRootSchema).default([]),
  platformBindings: z.array(legacyPlatformBindingSchema).default([]),
  customLinkBindings: z.array(legacyCustomLinkBindingSchema).default([]),
  migrationRequired: z.boolean().optional(),
})

/** 从旧版 v2/v3 manifest 提取的待迁移用户自定义平台种子。 */
export interface LegacyUserPlatformSeed {
  /** 推导出的稳定平台标识。 */
  id: string
  /** 展示名称。 */
  name: string
  /** Skills 根目录绝对路径。 */
  skillsDir: string
}

/** 附带只读升级迁移信息的读取结果。 */
export interface ManifestReadWithMigration {
  /** 归一化为 v4 的 manifest；不存在时为 null。 */
  manifest: SkillsManifest | null
  /** 来自 v2/v3 自定义绑定和扫描根目录的候选用户平台列表。 */
  legacyUserPlatforms: LegacyUserPlatformSeed[]
}

/** manifest revision 不匹配错误。 */
export class SkillsManifestConflictError extends Error {
  /**
   * 创建并发冲突错误。
   * @param current 当前 manifest。
   */
  constructor(readonly current: SkillsManifest | null) {
    super(`Skills manifest changed at revision ${current?.revision ?? 0}`)
    this.name = 'SkillsManifestConflictError'
  }
}

/** 为旧版自定义目录生成稳定且不与内置/保留 ID 冲突的合法 slug。 */
function deriveMigratedPlatformId(name: string, legacyId: string, usedIds: Set<string>): string {
  const base = suggestPlatformSlug(name).slice(0, 24)
  const suffix = legacyId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'dir'
  let candidate = `${base}-${suffix}`
  if (RESERVED_PLATFORM_IDS.has(candidate) || usedIds.has(candidate)) {
    candidate = `custom-${suffix}`
  }
  let index = 2
  while (RESERVED_PLATFORM_IDS.has(candidate) || usedIds.has(candidate)) {
    const tag = `-${index}`
    candidate = `${base.slice(0, 40 - tag.length)}${tag}`
    index += 1
  }
  usedIds.add(candidate)
  return candidate
}

/** 查找或生成内置平台名称。 */
function resolveBuiltinName(platformId: string): string {
  return loadBuiltinPlatformCatalog().find((entry) => entry.id === platformId)?.name ?? platformId
}

/** 将 v1/v2/v3 原始对象无损升级为 v4 结构。 */
function upgradeLegacyManifest(value: unknown): ManifestReadWithMigration {
  const current = skillsManifestSchema.safeParse(value)
  if (current.success) {
    return { manifest: current.data, legacyUserPlatforms: [] }
  }

  const v2OrV3 = legacyV2OrV3ManifestSchema.safeParse(value)
  if (v2OrV3.success) {
    const legacy = v2OrV3.data
    const usedIds = new Set(loadBuiltinPlatformCatalog().map((entry) => entry.id))
    const pathToMigratedId = new Map<string, string>()
    const legacyUserPlatforms: LegacyUserPlatformSeed[] = []

    const builtinBindings: ManagedEndpointBinding[] = legacy.platformBindings.map((binding) => {
      usedIds.add(binding.platform)
      return {
        platform: binding.platform,
        source: 'builtin',
        name: resolveBuiltinName(binding.platform),
        path: binding.path,
        target: binding.target,
        ...(binding.originalRootBackup ? { originalRootBackup: binding.originalRootBackup } : {}),
        updatedAt: binding.updatedAt,
        ...(binding.suspendedAt ? { suspendedAt: binding.suspendedAt } : {}),
        ...(binding.suspendedPath ? { suspendedPath: binding.suspendedPath } : {}),
      }
    })

    const customBindings: ManagedEndpointBinding[] = legacy.customLinkBindings.map((binding) => {
      const platform = deriveMigratedPlatformId(binding.name, binding.id, usedIds)
      pathToMigratedId.set(binding.path, platform)
      legacyUserPlatforms.push({ id: platform, name: binding.name, skillsDir: binding.path })
      return {
        platform,
        source: 'user',
        name: binding.name,
        path: binding.path,
        target: binding.target,
        ...(binding.originalRootBackup ? { originalRootBackup: binding.originalRootBackup } : {}),
        updatedAt: binding.updatedAt,
        ...(binding.suspendedAt ? { suspendedAt: binding.suspendedAt } : {}),
        ...(binding.suspendedPath ? { suspendedPath: binding.suspendedPath } : {}),
      }
    })

    const enabledCustomIds: string[] = []
    for (const root of legacy.customRoots) {
      let id = pathToMigratedId.get(root.path)
      if (!id) {
        id = deriveMigratedPlatformId(root.name, root.id, usedIds)
        pathToMigratedId.set(root.path, id)
        legacyUserPlatforms.push({ id, name: root.name, skillsDir: root.path })
      }
      enabledCustomIds.push(id)
    }

    const enabledPlatforms = [...new Set([...legacy.lastScan.platforms, ...enabledCustomIds])]
    return {
      manifest: {
        version: 4,
        revision: legacy.revision,
        initializedAt: legacy.initializedAt,
        enabledPlatforms,
        lastScan: {
          ...legacy.lastScan,
          platforms: enabledPlatforms,
        },
        skills: legacy.skills,
        localSkills: legacy.localSkills,
        endpointBindings: [...builtinBindings, ...customBindings].sort((left, right) => left.platform.localeCompare(right.platform)),
        ...(legacy.migrationRequired !== undefined ? { migrationRequired: legacy.migrationRequired } : {}),
      },
      legacyUserPlatforms,
    }
  }

  const v1 = legacyV1ManifestSchema.parse(value)
  return {
    manifest: {
      version: 4,
      revision: v1.revision,
      initializedAt: v1.initializedAt,
      enabledPlatforms: v1.lastScan.platforms,
      lastScan: v1.lastScan,
      skills: v1.skills.map(({ bindings: _bindings, ...skill }) => skill),
      localSkills: [],
      endpointBindings: [],
      migrationRequired: true,
    },
    legacyUserPlatforms: [],
  }
}

/** Skills manifest 的原子存储（v4）。 */
export class SkillsManifestStore {
  /** manifest 文件路径。 */
  readonly path: string
  /** 写入锁路径。 */
  readonly #lockPath: string

  /**
   * 创建 manifest 存储。
   * @param dataDir AskX 数据目录。
   */
  constructor(readonly dataDir: string) {
    this.path = join(dataDir, 'skills-manifest.json')
    this.#lockPath = join(dataDir, 'skills-manifest.lock')
  }

  /** 只读读取 manifest 并附带旧版自定义来源迁移信息。 */
  async readWithMigrationInfo(): Promise<ManifestReadWithMigration> {
    try {
      const value: unknown = JSON.parse(await readFile(this.path, 'utf8'))
      return upgradeLegacyManifest(value)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { manifest: null, legacyUserPlatforms: [] }
      }
      throw error
    }
  }

  /** 读取 manifest，不存在时返回 null；自动将旧版 v1/v2/v3 升为 v4 视图。 */
  async read(): Promise<SkillsManifest | null> {
    return (await this.readWithMigrationInfo()).manifest
  }

  /**
   * 以 revision 校验和原子替换方式写入 v4 manifest。
   * @param next 要保存的完整 manifest。
   * @param expectedRevision 调用方基于的版本。
   * @returns 校验后的新 manifest。
   */
  async write(next: SkillsManifest, expectedRevision: number): Promise<SkillsManifest> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 })
    return withFileLock(
      this.#lockPath,
      async () => {
        const current = await this.read()
        if ((current?.revision ?? 0) !== expectedRevision) throw new SkillsManifestConflictError(current)
        const parsed = skillsManifestSchema.parse({
          ...next,
          version: 4,
          localSkills: next.localSkills ?? [],
          endpointBindings: [...next.endpointBindings].sort((left, right) => left.platform.localeCompare(right.platform)),
          revision: expectedRevision + 1,
        })
        const temporaryPath = `${this.path}.${randomUUID()}.tmp`
        await writeFile(temporaryPath, `${JSON.stringify(parsed, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
        await rename(temporaryPath, this.path)
        return parsed
      },
      { timeoutMessage: '等待 Skills manifest 写入锁超时。' },
    )
  }

  /**
   * 删除 AskX 自己创建的 manifest，用于回滚首次初始化。
   * @param expectedRevision 调用方基于的当前版本。
   */
  async remove(expectedRevision: number): Promise<void> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 })
    return withFileLock(
      this.#lockPath,
      async () => {
        const current = await this.read()
        if ((current?.revision ?? 0) !== expectedRevision) throw new SkillsManifestConflictError(current)
        if (current) await unlink(this.path)
      },
      { timeoutMessage: '等待 Skills manifest 写入锁超时。' },
    )
  }
}
