import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { stableHash, type UserConsent } from '@askx/core'
import {
  detectPlatformDescriptor,
  loadBuiltinPlatformCatalog,
  type PlatformLayout,
} from '@askx/platform-adapters'
import { resolvePlatformCatalog } from '@askx/platform-adapters/platform-registry'
import {
  assertSafePlatformSkillsDir,
  assertValidPlatformId,
  suggestPlatformSlug,
  userPlatformLayoutSchema,
  UserPlatformsStore,
  type UserPlatformConfig,
} from '@askx/platform-adapters/user-platforms-store'
import type { SkillsManifestStore } from './manifest-store.js'
import { skillPlatformIdSchema, type SkillPlatformId } from './skill-types.js'

/** 平台配置管理操作类型。 */
export const platformMutationActionSchema = z.enum(['upsert', 'remove', 'reset-override', 'import'])

/** 平台配置管理操作类型。 */
export type PlatformMutationAction = z.infer<typeof platformMutationActionSchema>

/** 新增或编辑用户平台时的输入。 */
export interface UpsertUserPlatformInput {
  /** 可选指定平台标识；不传时根据名称自动生成唯一 slug。 */
  id?: string | undefined
  /** 平台展示名称。 */
  name: string
  /** 平台 Skills 根目录路径（支持 ~/ 前缀或绝对路径）。 */
  skillsDir: string
  /** 目录扫描布局。 */
  layout?: PlatformLayout | undefined
}

/** 批量导入时的一条平台配置定义。 */
export interface ImportUserPlatformEntry {
  /** 可选平台标识；不传时根据名称生成。 */
  id?: string | undefined
  /** 平台展示名称。 */
  name: string
  /** 平台 Skills 根目录路径。 */
  skillsDir: string
  /** 目录扫描布局。 */
  layout?: PlatformLayout | undefined
}

/** 单个平台配置计划中的变更摘要。 */
export interface PlatformMutationChange {
  /** 平台标识。 */
  id: SkillPlatformId
  /** 展示名称。 */
  name: string
  /** 解析后的绝对路径。 */
  skillsDir: string
  /** 目录枚举布局。 */
  layout: PlatformLayout
  /** 属于内置覆盖、用户新增、移除或重置。 */
  kind: 'builtin-override' | 'user-create' | 'user-update' | 'user-remove' | 'builtin-reset'
  /** 目录当前是否存在。 */
  skillsDirExists: boolean
  /** 目录当前的文件系统类型。 */
  skillsPathKind: 'missing' | 'directory' | 'symlink' | 'other'
  /** 若已是软链则记录原目标。 */
  linkTarget?: string | undefined
  /** 当前文件系统路径是否支持切换软链。 */
  linkSupported: boolean
  /** 只读预检发现的潜在可用 Skill 数量估算。 */
  discoveredSkillCount: number
}

/** 经过签名的平台配置变更计划。 */
export interface PlatformMutationPlan {
  /** 计划标识。 */
  id: string
  /** 计划生成时间。 */
  createdAt: string
  /** 本次操作类型。 */
  action: PlatformMutationAction
  /** 计划基于的用户平台配置 revision。 */
  userPlatformsRevision: number
  /** 计划基于的 manifest revision。 */
  manifestRevision: number
  /** 计划生成的变更摘要列表。 */
  changes: PlatformMutationChange[]
  /** 确认后最终写入 platforms.json 的完整列表。 */
  nextUserPlatforms: UserPlatformConfig[]
  /** 目标目录状态指纹。 */
  detectionFingerprint: string
  /** 用户授权对应的稳定计划指纹。 */
  hash: string
}

/** 一次平台配置变更的执行回执。 */
export interface PlatformMutationReceipt {
  /** 回执标识。 */
  id: string
  /** 对应计划指纹。 */
  planHash: string
  /** 操作类型。 */
  action: PlatformMutationAction
  /** 完成时间。 */
  appliedAt: string
  /** 更新后的用户平台配置 revision。 */
  userPlatformsRevision: number
  /** 受影响的平台变更清单。 */
  changes: PlatformMutationChange[]
}

/** 平台变更计划校验 schema。 */
export const platformMutationPlanSchema = z.object({
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  action: platformMutationActionSchema,
  userPlatformsRevision: z.number().int().nonnegative(),
  manifestRevision: z.number().int().nonnegative(),
  changes: z.array(z.object({
    id: skillPlatformIdSchema,
    name: z.string().min(1),
    skillsDir: z.string().min(1),
    layout: userPlatformLayoutSchema,
    kind: z.enum(['builtin-override', 'user-create', 'user-update', 'user-remove', 'builtin-reset']),
    skillsDirExists: z.boolean(),
    skillsPathKind: z.enum(['missing', 'directory', 'symlink', 'other']),
    linkTarget: z.string().min(1).optional(),
    linkSupported: z.boolean(),
    discoveredSkillCount: z.number().int().nonnegative(),
  })).min(1),
  nextUserPlatforms: z.array(z.object({
    id: skillPlatformIdSchema,
    name: z.string().min(1).max(80),
    skillsDir: z.string().min(1),
    layout: userPlatformLayoutSchema,
    updatedAt: z.string().datetime(),
  })),
  detectionFingerprint: z.string().min(1),
  hash: z.string().min(1),
})

/** 平台配置管理器依赖上下文。 */
export interface PlatformConfigManagerContext {
  /** 用户主目录。 */
  homeDir: string
  /** AskX 数据目录。 */
  dataDir: string
  /** manifest 存储。 */
  manifestStore: SkillsManifestStore
  /** 用户平台配置存储。 */
  userPlatformsStore?: UserPlatformsStore
}

/** 估算目标目录内的非隐藏 Skill 候选数量（纯只读）。 */
async function countCandidateSkills(skillsDir: string, skillsPathKind: string): Promise<number> {
  if (skillsPathKind !== 'directory') return 0
  try {
    const entries = await readdir(skillsDir, { withFileTypes: true })
    if (entries.some((entry) => entry.isFile() && entry.name === 'SKILL.md')) return 1
    return entries.filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink())).length
  } catch {
    return 0
  }
}

/** 自动为新增平台分配唯一 slug。 */
function resolveUniquePlatformId(name: string, usedIds: ReadonlySet<string>): SkillPlatformId {
  const base = suggestPlatformSlug(name).slice(0, 32)
  if (!usedIds.has(base)) return assertValidPlatformId(base)
  let index = 2
  while (usedIds.has(`${base}-${index}`)) index += 1
  return assertValidPlatformId(`${base}-${index}`)
}

/** 对单个待变更平台执行只读预检并生成摘要。 */
async function inspectChangePreview(
  id: SkillPlatformId,
  name: string,
  skillsDir: string,
  layout: PlatformLayout,
  kind: PlatformMutationChange['kind'],
  isBuiltin: boolean,
): Promise<PlatformMutationChange> {
  const detection = await detectPlatformDescriptor({
    id,
    role: 'agent',
    source: isBuiltin ? 'builtin' : 'user',
    name,
    skillsDir,
    layout,
    rootSymlinkSupported: true,
    copySyncSupported: true,
  })
  const discoveredSkillCount = await countCandidateSkills(detection.skillsDir, detection.skillsPathKind)
  return {
    id,
    name,
    skillsDir: detection.skillsDir,
    layout,
    kind,
    skillsDirExists: detection.skillsDirExists,
    skillsPathKind: detection.skillsPathKind,
    ...(detection.linkTarget ? { linkTarget: detection.linkTarget } : {}),
    linkSupported: detection.linkSupported,
    discoveredSkillCount,
  }
}

/** 获取或创建 UserPlatformsStore 实例。 */
function getStore(context: PlatformConfigManagerContext): UserPlatformsStore {
  return context.userPlatformsStore ?? new UserPlatformsStore(context.dataDir)
}

/**
 * 为新增、编辑用户平台或覆盖内置平台路径生成确认计划。
 * @param context 平台配置管理器上下文。
 * @param input 平台配置输入。
 * @returns 带指纹签名的平台变更计划。
 */
export async function planUpsertPlatform(
  context: PlatformConfigManagerContext,
  input: UpsertUserPlatformInput,
): Promise<PlatformMutationPlan> {
  const name = input.name.trim()
  if (!name) throw new Error('请输入 Agent 平台展示名称。')
  const store = getStore(context)
  const [userFile, manifest, existingCatalog] = await Promise.all([
    store.read(),
    context.manifestStore.read(),
    resolvePlatformCatalog({ homeDir: context.homeDir, dataDir: context.dataDir, includeShared: true }),
  ])

  const usedIds = new Set(existingCatalog.map((entry) => entry.id))
  const id = input.id ? assertValidPlatformId(input.id.trim()) : resolveUniquePlatformId(name, usedIds)
  const safeDir = assertSafePlatformSkillsDir(input.skillsDir, {
    homeDir: context.homeDir,
    dataDir: context.dataDir,
    existingPlatforms: existingCatalog,
    ignoreId: id,
  })

  const activeBinding = manifest?.endpointBindings.find((entry) => entry.platform === id)
  if (activeBinding && activeBinding.path !== safeDir) {
    throw new Error(`平台 "${id}" 仍存在软链绑定，请先取消并移除该软链后再修改目录路径。`)
  }

  const builtinCatalog = loadBuiltinPlatformCatalog()
  const builtinEntry = builtinCatalog.find((entry) => entry.id === id)
  if (builtinEntry?.role === 'shared') {
    throw new Error(`系统保留平台 "${id}" 不能作为用户 Agent 修改。`)
  }

  const existingUserEntry = userFile.platforms.find((entry) => entry.id === id)
  const layout: PlatformLayout = input.layout ?? existingUserEntry?.layout ?? (builtinEntry ? builtinEntry.capabilities.layout : 'auto-root-or-children')
  const kind: PlatformMutationChange['kind'] = builtinEntry
    ? 'builtin-override'
    : existingUserEntry
      ? 'user-update'
      : 'user-create'

  const now = new Date().toISOString()
  const nextEntry: UserPlatformConfig = {
    id,
    name,
    skillsDir: safeDir,
    layout,
    updatedAt: now,
  }
  const nextUserPlatforms = [
    ...userFile.platforms.filter((entry) => entry.id !== id),
    nextEntry,
  ].sort((left, right) => left.id.localeCompare(right.id))

  const change = await inspectChangePreview(id, name, safeDir, layout, kind, Boolean(builtinEntry))
  const detectionFingerprint = stableHash({
    userRevision: userFile.revision,
    manifestRevision: manifest?.revision ?? 0,
    changes: [change],
  })
  const unsigned = {
    id: randomUUID(),
    createdAt: now,
    action: 'upsert' as const,
    userPlatformsRevision: userFile.revision,
    manifestRevision: manifest?.revision ?? 0,
    changes: [change],
    nextUserPlatforms,
    detectionFingerprint,
  }
  return platformMutationPlanSchema.parse({ ...unsigned, hash: stableHash(unsigned) })
}

/**
 * 为删除用户平台或重置内置平台覆盖生成确认计划。
 * @param context 平台配置管理器上下文。
 * @param platformId 目标平台标识。
 * @returns 带指纹签名的平台变更计划。
 */
export async function planRemovePlatform(
  context: PlatformConfigManagerContext,
  platformId: string,
): Promise<PlatformMutationPlan> {
  const id = assertValidPlatformId(platformId.trim())
  const store = getStore(context)
  const [userFile, manifest, existingCatalog] = await Promise.all([
    store.read(),
    context.manifestStore.read(),
    resolvePlatformCatalog({ homeDir: context.homeDir, dataDir: context.dataDir, includeShared: true }),
  ])

  const existingUserEntry = userFile.platforms.find((entry) => entry.id === id)
  if (!existingUserEntry) {
    throw new Error(`平台 "${id}" 是内置默认平台或不存在，无需删除自定义配置。`)
  }

  const isBuiltin = loadBuiltinPlatformCatalog().some((entry) => entry.id === id)
  const activeBinding = manifest?.endpointBindings.find((entry) => entry.platform === id)
  if (activeBinding) {
    throw new Error(`平台 "${id}" 仍存在 AskX 软链绑定，请先移除软链绑定后再${isBuiltin ? '恢复默认路径' : '删除平台'}。`)
  }

  const now = new Date().toISOString()
  const action: PlatformMutationAction = isBuiltin ? 'reset-override' : 'remove'
  const change = await inspectChangePreview(
    id,
    existingUserEntry.name,
    existingCatalog.find((entry) => entry.id === id)?.skillsDir ?? existingUserEntry.skillsDir,
    existingUserEntry.layout,
    isBuiltin ? 'builtin-reset' : 'user-remove',
    isBuiltin,
  )
  const nextUserPlatforms = userFile.platforms.filter((entry) => entry.id !== id)
  const detectionFingerprint = stableHash({
    userRevision: userFile.revision,
    manifestRevision: manifest?.revision ?? 0,
    changes: [change],
  })
  const unsigned = {
    id: randomUUID(),
    createdAt: now,
    action,
    userPlatformsRevision: userFile.revision,
    manifestRevision: manifest?.revision ?? 0,
    changes: [change],
    nextUserPlatforms,
    detectionFingerprint,
  }
  return platformMutationPlanSchema.parse({ ...unsigned, hash: stableHash(unsigned) })
}

/**
 * 为批量 JSON 导入自定义平台生成统一确认计划。
 * @param context 平台配置管理器上下文。
 * @param entries 待导入平台列表。
 * @returns 带指纹签名的平台批量导入计划。
 */
export async function planImportPlatforms(
  context: PlatformConfigManagerContext,
  entries: ImportUserPlatformEntry[],
): Promise<PlatformMutationPlan> {
  if (!entries.length) throw new Error('导入的平台配置不能为空。')
  if (entries.length > 50) throw new Error('单次最多导入 50 个平台配置。')

  const store = getStore(context)
  const [userFile, manifest, existingCatalog] = await Promise.all([
    store.read(),
    context.manifestStore.read(),
    resolvePlatformCatalog({ homeDir: context.homeDir, dataDir: context.dataDir, includeShared: true }),
  ])

  const builtinCatalog = loadBuiltinPlatformCatalog()
  const workingCatalog = existingCatalog.map((item) => ({ id: item.id, skillsDir: item.skillsDir }))
  const usedIds = new Set(workingCatalog.map((item) => item.id))
  const seenImportIds = new Set<string>()
  const nextMap = new Map(userFile.platforms.map((item) => [item.id, item]))
  const changes: PlatformMutationChange[] = []
  const now = new Date().toISOString()

  for (const rawEntry of entries) {
    const name = rawEntry.name.trim()
    if (!name) throw new Error('导入列表中存在空的平台名称。')
    const id = rawEntry.id ? assertValidPlatformId(rawEntry.id.trim()) : resolveUniquePlatformId(name, usedIds)
    if (seenImportIds.has(id)) throw new Error(`导入列表中存在重复的平台标识：${id}`)
    seenImportIds.add(id)
    usedIds.add(id)

    const builtinEntry = builtinCatalog.find((entry) => entry.id === id)
    if (builtinEntry?.role === 'shared') throw new Error(`不能导入系统保留平台 "${id}"。`)

    const safeDir = assertSafePlatformSkillsDir(rawEntry.skillsDir, {
      homeDir: context.homeDir,
      dataDir: context.dataDir,
      existingPlatforms: workingCatalog,
      ignoreId: id,
    })

    const activeBinding = manifest?.endpointBindings.find((entry) => entry.platform === id)
    if (activeBinding && activeBinding.path !== safeDir) {
      throw new Error(`平台 "${id}" 仍存在软链绑定，请先移除软链绑定后再修改路径。`)
    }

    const existingUser = nextMap.get(id)
    const layout: PlatformLayout = rawEntry.layout ?? existingUser?.layout ?? (builtinEntry ? builtinEntry.capabilities.layout : 'auto-root-or-children')
    const kind: PlatformMutationChange['kind'] = builtinEntry
      ? 'builtin-override'
      : existingUser
        ? 'user-update'
        : 'user-create'

    const catalogIndex = workingCatalog.findIndex((item) => item.id === id)
    if (catalogIndex >= 0) workingCatalog[catalogIndex] = { id, skillsDir: safeDir }
    else workingCatalog.push({ id, skillsDir: safeDir })

    nextMap.set(id, { id, name, skillsDir: safeDir, layout, updatedAt: now })
    changes.push(await inspectChangePreview(id, name, safeDir, layout, kind, Boolean(builtinEntry)))
  }

  const nextUserPlatforms = [...nextMap.values()].sort((left, right) => left.id.localeCompare(right.id))
  const detectionFingerprint = stableHash({
    userRevision: userFile.revision,
    manifestRevision: manifest?.revision ?? 0,
    changes,
  })
  const unsigned = {
    id: randomUUID(),
    createdAt: now,
    action: 'import' as const,
    userPlatformsRevision: userFile.revision,
    manifestRevision: manifest?.revision ?? 0,
    changes,
    nextUserPlatforms,
    detectionFingerprint,
  }
  return platformMutationPlanSchema.parse({ ...unsigned, hash: stableHash(unsigned) })
}

/**
 * 应用经过用户授权的平台配置变更计划，写入 ~/.askx/platforms.json。
 * @param context 平台配置管理器上下文。
 * @param inputPlan 经过展示与确认的平台计划。
 * @param consent 与计划 hash 对应的用户授权。
 * @returns 操作回执。
 */
export async function applyPlatformMutationPlan(
  context: PlatformConfigManagerContext,
  inputPlan: PlatformMutationPlan,
  consent: UserConsent,
): Promise<PlatformMutationReceipt> {
  const plan = platformMutationPlanSchema.parse(inputPlan)
  const { hash: _hash, ...unsigned } = plan
  if (stableHash(unsigned) !== plan.hash || consent.planHash !== plan.hash) {
    throw new Error('平台配置计划或用户授权已经失效。')
  }

  const store = getStore(context)
  const [userFile, manifest, existingCatalog] = await Promise.all([
    store.read(),
    context.manifestStore.read(),
    resolvePlatformCatalog({ homeDir: context.homeDir, dataDir: context.dataDir, includeShared: true }),
  ])

  if (userFile.revision !== plan.userPlatformsRevision) {
    throw new Error('自定义平台配置已经变化，请刷新后重试。')
  }
  if ((manifest?.revision ?? 0) !== plan.manifestRevision) {
    throw new Error('Skills manifest 已经变化，请刷新后重试。')
  }

  if (plan.action === 'remove' || plan.action === 'reset-override') {
    for (const change of plan.changes) {
      if (manifest?.endpointBindings.some((entry) => entry.platform === change.id)) {
        throw new Error(`平台 "${change.id}" 仍存在软链绑定，不能删除配置。`)
      }
    }
  } else {
    const workingCatalog = existingCatalog.map((item) => ({ id: item.id, skillsDir: item.skillsDir }))
    for (const change of plan.changes) {
      const safeDir = assertSafePlatformSkillsDir(change.skillsDir, {
        homeDir: context.homeDir,
        dataDir: context.dataDir,
        existingPlatforms: workingCatalog,
        ignoreId: change.id,
      })
      const activeBinding = manifest?.endpointBindings.find((entry) => entry.platform === change.id)
      if (activeBinding && activeBinding.path !== safeDir) {
        throw new Error(`平台 "${change.id}" 仍存在软链绑定，请先移除软链后再修改路径。`)
      }
      const index = workingCatalog.findIndex((item) => item.id === change.id)
      if (index >= 0) workingCatalog[index] = { id: change.id, skillsDir: safeDir }
      else workingCatalog.push({ id: change.id, skillsDir: safeDir })
    }
  }

  const saved = await store.write(plan.nextUserPlatforms, userFile.revision)
  return {
    id: randomUUID(),
    planHash: plan.hash,
    action: plan.action,
    appliedAt: new Date().toISOString(),
    userPlatformsRevision: saved.revision,
    changes: plan.changes,
  }
}
