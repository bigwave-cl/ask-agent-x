import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { cp, lstat, mkdir, readFile, readdir, readlink, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { stableHash, type UserConsent } from '@askx/core'
import { safeMovePath } from '@askx/core/safe-fs'
import { managedDirectoryLinkType } from '@askx/platform-adapters'
import { z } from 'zod'
import { resolveDefaultSuspendedPath } from './endpoint-link-manager.js'
import type { SkillsManifestStore } from './manifest-store.js'
import { SkillManagerRegistryStore, type AskxSkillRegistryEntry } from './skill-manager-registry.js'
import {
  managedEndpointBindingSchema,
  managedLocalSkillRecordSchema,
  managedSkillRecordSchema,
  type ManagedEndpointBinding,
  type ManagedLocalSkillRecord,
  type ManagedSkillRecord,
  type SkillsManifest,
} from './skill-types.js'
import { verifyManagedLink } from './skills-verifier.js'

/** 用户可管理的统一源备份目录名。 */
const CANONICAL_BACKUP_DIRECTORY = 'skills-source'
/** 备份中的统一源内容目录名。 */
const BACKUP_SOURCE_DIRECTORY = 'source'
/** 备份中的本地专属 Skill 内容目录名。 */
const BACKUP_LOCAL_SOURCE_DIRECTORY = 'local-source'
/** 备份元数据文件名。 */
const BACKUP_METADATA_FILE = 'backup.json'
/** 年月日与当日次数组成的备份版本格式。 */
const BACKUP_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}-\d{2,}$/
/** 用户自定义备份名称的最大长度。 */
const BACKUP_LABEL_MAX_LENGTH = 80

/** 统一源支持的二次操作。 */
export const canonicalSourceActionSchema = z.enum(['clear', 'restore', 'delete-backup'])

/** 统一源支持的二次操作。 */
export type CanonicalSourceAction = z.infer<typeof canonicalSourceActionSchema>

/** 一键清空支持的基础模块。 */
export const clearModuleSchema = z.enum(['links', 'skills'])

/** 一键清空支持的基础模块。 */
export type ClearModule = z.infer<typeof clearModuleSchema>

/** 清空前纳入备份记录的一条软链绑定。 */
export interface CanonicalLinkBackupItem {
  /** 平台标识或自定义绑定标识。 */
  id: string
  /** 用户可识别的平台或文件夹名称。 */
  name: string
  /** 当前软链绝对路径。 */
  path: string
  /** 绑定来源类型。 */
  kind: 'platform' | 'custom'
}

/** 清空操作生成的结构化备份结果。 */
export interface CanonicalClearBackupSummary {
  /** 已记录的软链绑定及其备份状态。 */
  links: Array<CanonicalLinkBackupItem & { status: 'backed-up' | 'failed', issue?: string | undefined }>
  /** 用户 Skill 的备份数量。 */
  skills: {
    /** 已成功清空的用户 Skill 数量。 */
    cleared: number
    /** 本次保留、未清空的用户 Skill 数量。 */
    notCleared: number
    /** 已写入长期备份的用户 Skill 数量。 */
    backedUp: number
    /** 未写入长期备份的用户 Skill 数量。 */
    notBackedUp: number
    /** 兼容旧回执的备份失败数量。 */
    failed: number
  }
  /** 软链设置的清空与备份结果。 */
  linkSummary: {
    /** 已清空软链设置。 */
    cleared: CanonicalLinkBackupItem[]
    /** 本次保留、未清空的软链设置。 */
    notCleared: CanonicalLinkBackupItem[]
    /** 已写入长期备份的软链设置。 */
    backedUp: CanonicalLinkBackupItem[]
    /** 未写入长期备份的软链设置。 */
    notBackedUp: CanonicalLinkBackupItem[]
  }
  /** 备份目录名称。 */
  backupVersion?: string | undefined
  /** 用户设置的备份名称。 */
  backupLabel?: string | undefined
  /** 备份目录绝对路径。 */
  backupPath?: string | undefined
}

/** 一份用户可管理的统一源备份。 */
export interface CanonicalSkillsBackup {
  /** 年月日与当日次数组成的稳定版本。 */
  version: string
  /** 用户设置的备份名称。 */
  label: string
  /** 本机备份目录。 */
  path: string
  /** 备份是否完整且可恢复。 */
  valid: boolean
  /** 备份创建时间。 */
  createdAt?: string | undefined
  /** 备份中的受管 Skill 数量。 */
  skillCount?: number | undefined
  /** 备份中的统一源根节点数量。 */
  entryCount?: number | undefined
  /** 备份内容指纹。 */
  sourceFingerprint?: string | undefined
  /** 备份中记录的软链绑定数量。 */
  linkCount?: number | undefined
  /** 无法恢复时的原因。 */
  issue?: string | undefined
}

/** 统一源二次操作的确认计划。 */
export interface CanonicalSourceMutationPlan {
  /** 计划标识。 */
  id: string
  /** 计划创建时间。 */
  createdAt: string
  /** 清空、恢复或永久删除备份。 */
  action: CanonicalSourceAction
  /** 清空操作选择的模块；其他操作为空数组。 */
  clearModules: ClearModule[]
  /** 计划基于的 manifest revision。 */
  manifestRevision: number
  /** 计划基于的文件系统状态指纹。 */
  detectionFingerprint: string
  /** 当前统一源根节点数量。 */
  currentEntryCount: number
  /** 当前 manifest 中的受管 Skill 数量。 */
  currentSkillCount: number
  /** 清空前需要记录的有效软链绑定。 */
  linkBindings: CanonicalLinkBackupItem[]
  /** 用户是否要求在清空前创建长期备份。 */
  backupRequested: boolean
  /** 清空前是否会创建长期备份。 */
  backupRequired: boolean
  /** 将创建、恢复或永久删除的备份版本。 */
  backupVersion?: string | undefined
  /** 清空前创建的备份名称。 */
  backupLabel?: string | undefined
  /** 将创建、恢复或永久删除的备份绝对路径。 */
  backupPath?: string | undefined
  /** 用户授权对应的稳定计划指纹。 */
  hash: string
}

/** 一次统一源二次操作的执行结果。 */
export interface CanonicalSourceMutationReceipt {
  /** 回执标识。 */
  id: string
  /** 对应计划指纹。 */
  planHash: string
  /** 已确认的操作。 */
  action: CanonicalSourceAction
  /** 实际应用或幂等跳过。 */
  status: 'applied' | 'skipped'
  /** 操作完成时间。 */
  appliedAt: string
  /** 操作完成后的 manifest revision。 */
  manifestRevision: number
  /** 清空前创建的长期备份。 */
  createdBackup?: CanonicalSkillsBackup | undefined
  /** 清空操作的软链与 Skill 备份摘要。 */
  clearBackupSummary?: CanonicalClearBackupSummary | undefined
  /** 已恢复的备份版本。 */
  restoredBackupVersion?: string | undefined
  /** 已永久删除的备份版本。 */
  deletedBackupVersion?: string | undefined
}

/** 统一源备份文件内保存的完整元数据。 */
interface CanonicalBackupMetadata {
  /** 数据格式版本。 */
  version: 1
  /** 用户可见的备份版本。 */
  backupVersion: string
  /** 用户设置的备份名称；旧备份缺失时使用版本号。 */
  backupLabel?: string | undefined
  /** 备份创建时间。 */
  createdAt: string
  /** 备份时的统一源内容指纹。 */
  sourceFingerprint: string
  /** 备份时的统一源根节点数量。 */
  entryCount: number
  /** 备份时 manifest 中的受管 Skill。 */
  skills: ManagedSkillRecord[]
  /** 备份时 manifest 中的本地专属 Skill。 */
  localSkills?: ManagedLocalSkillRecord[] | undefined
  /** 备份时本地专属 Skill 目录的内容指纹。 */
  localSourceFingerprint?: string | undefined
  /** 备份时本地专属 Skill 根节点数量。 */
  localEntryCount?: number | undefined
  /** 备份时仍处于启用状态的软链绑定。 */
  links: CanonicalLinkBackupItem[]
  /** 备份时完整的统一接入端软链配置（v4）。 */
  endpointBindings?: ManagedEndpointBinding[] | undefined
  /** 兼容旧版备份中的平台软链配置。 */
  platformBindings?: Array<{ platform: string; path: string; target: string }> | undefined
  /** 兼容旧版备份中的自定义软链配置。 */
  customLinkBindings?: Array<{ id: string; name: string; path: string; target: string }> | undefined
}

/** 统一源目录的只读内容快照。 */
interface CanonicalSourceSnapshot {
  /** 路径是否存在。 */
  kind: 'missing' | 'directory'
  /** 不跟随软链接的完整内容指纹。 */
  fingerprint: string
  /** 统一源直接子节点数量。 */
  entryCount: number
}

/** 共享与本地专属 Skill 根目录的联合快照。 */
interface ManagedSkillsSnapshot {
  /** 共享统一源快照。 */
  source: CanonicalSourceSnapshot
  /** 本地专属 Skill 根目录快照。 */
  localSource: CanonicalSourceSnapshot
}

/** 已读取的备份状态。 */
interface CanonicalBackupState {
  /** 用户可见摘要。 */
  summary: CanonicalSkillsBackup
  /** 校验成功后的恢复元数据。 */
  metadata?: CanonicalBackupMetadata | undefined
  /** 整个备份目录的检测指纹。 */
  backupFingerprint: string
}

/** 统一源管理器依赖。 */
export interface CanonicalSourceManagerContext {
  /** Skills manifest 存储。 */
  manifestStore: SkillsManifestStore
}

/** 备份元数据运行时校验。 */
const canonicalBackupMetadataSchema = z.object({
  version: z.literal(1),
  backupVersion: z.string().regex(BACKUP_VERSION_PATTERN),
  backupLabel: z.string().min(1).max(BACKUP_LABEL_MAX_LENGTH).optional(),
  createdAt: z.string().datetime(),
  sourceFingerprint: z.string().min(1),
  entryCount: z.number().int().nonnegative(),
  skills: z.array(managedSkillRecordSchema),
  localSkills: z.array(managedLocalSkillRecordSchema).optional(),
  localSourceFingerprint: z.string().min(1).optional(),
  localEntryCount: z.number().int().nonnegative().optional(),
  links: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    path: z.string().min(1),
    kind: z.enum(['platform', 'custom']),
  })).default([]),
  endpointBindings: z.array(managedEndpointBindingSchema).default([]),
  platformBindings: z.array(z.unknown()).default([]).optional(),
  customLinkBindings: z.array(z.unknown()).default([]).optional(),
})

/** 统一源二次操作计划运行时校验。 */
export const canonicalSourceMutationPlanSchema = z.object({
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  action: canonicalSourceActionSchema,
  clearModules: z.array(clearModuleSchema).max(2),
  manifestRevision: z.number().int().nonnegative(),
  detectionFingerprint: z.string().min(1),
  currentEntryCount: z.number().int().nonnegative(),
  currentSkillCount: z.number().int().nonnegative(),
  linkBindings: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    path: z.string().min(1),
    kind: z.enum(['platform', 'custom']),
  })),
  backupRequested: z.boolean(),
  backupRequired: z.boolean(),
  backupVersion: z.string().regex(BACKUP_VERSION_PATTERN).optional(),
  backupLabel: z.string().min(1).max(BACKUP_LABEL_MAX_LENGTH).optional(),
  backupPath: z.string().min(1).optional(),
  hash: z.string().min(1),
}).superRefine((plan, context) => {
  if ((plan.action === 'restore' || plan.action === 'delete-backup' || plan.backupRequired) && !plan.backupVersion) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['backupVersion'], message: '该操作必须指定备份版本。' })
  }
  if (plan.action !== 'clear' && plan.backupRequired) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['backupRequired'], message: '只有清空操作会创建长期备份。' })
  }
  if (plan.action !== 'clear' && plan.backupRequested) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['backupRequested'], message: '只有清空操作可以请求创建长期备份。' })
  }
  if (plan.backupRequired && !plan.backupRequested) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['backupRequired'], message: '未请求备份时不能创建长期备份。' })
  }
  if (plan.backupRequired && !plan.backupLabel) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['backupLabel'], message: '创建长期备份时必须指定备份名称。' })
  }
  if (!plan.backupRequired && plan.backupLabel) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['backupLabel'], message: '不创建长期备份时不能设置备份名称。' })
  }
  if (plan.action === 'clear' && !plan.clearModules.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['clearModules'], message: '清空操作至少需要选择一个模块。' })
  }
  if (plan.action !== 'clear' && plan.clearModules.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['clearModules'], message: '只有清空操作可以选择清空模块。' })
  }
})

/** 未签名的统一源计划。 */
type UnsignedCanonicalSourceMutationPlan = Omit<CanonicalSourceMutationPlan, 'hash'>

/** 收集当前仍有效的软链绑定，供清空备份与结果展示复用。 */
function collectLinkBindings(manifest: SkillsManifest): CanonicalLinkBackupItem[] {
  return manifest.endpointBindings
    .map((binding) => ({
      id: binding.platform,
      name: binding.name || binding.platform,
      path: binding.path,
      kind: binding.source === 'builtin' ? 'platform' as const : 'custom' as const,
    }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.path.localeCompare(right.path))
}

/** 获取统一源绝对路径。 */
function resolveCanonicalRoot(context: CanonicalSourceManagerContext): string {
  return join(context.manifestStore.dataDir, 'skills')
}

/** 获取本地专属 Skill 根目录绝对路径。 */
function resolveLocalSkillsRoot(context: CanonicalSourceManagerContext): string {
  return join(context.manifestStore.dataDir, 'local-skills')
}

/** 获取用户可管理的长期备份根路径。 */
function resolveBackupRoot(context: CanonicalSourceManagerContext): string {
  return join(context.manifestStore.dataDir, 'backups', CANONICAL_BACKUP_DIRECTORY)
}

/** 将本机路径转换为稳定的 POSIX 相对路径。 */
function toPortablePath(path: string): string {
  return path.split(sep).join('/')
}

/** 判断路径是否存在。 */
async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** 校验备份版本并解析其受管路径。 */
function resolveBackupPath(context: CanonicalSourceManagerContext, version: string): string {
  if (!BACKUP_VERSION_PATTERN.test(version) || basename(version) !== version) throw new Error('统一源备份版本无效。')
  const root = resolve(resolveBackupRoot(context))
  const candidate = resolve(root, version)
  if (relative(root, candidate).startsWith('..')) throw new Error('统一源备份路径超出管理范围。')
  return candidate
}

/** 递归写入目录内容指纹，但绝不跟随软链接。 */
async function updateDirectoryHash(hash: ReturnType<typeof createHash>, root: string, directory: string): Promise<void> {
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
      await updateDirectoryHash(hash, root, absolutePath)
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

/** 读取统一源或备份目录的稳定快照。 */
async function inspectDirectory(path: string): Promise<CanonicalSourceSnapshot> {
  try {
    const rootStat = await lstat(path)
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error(`受管目录不是可替换的真实目录：${path}`)
    const entries = await readdir(path)
    const hash = createHash('sha256')
    hash.update('directory\0')
    await updateDirectoryHash(hash, path, path)
    return { kind: 'directory', fingerprint: hash.digest('hex'), entryCount: entries.length }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'missing', fingerprint: stableHash({ kind: 'missing' }), entryCount: 0 }
    }
    throw error
  }
}

/** 将日期格式化为备份版本的年月日部分。 */
function formatBackupDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 获取当天尚未占用的下一备份次数。 */
async function createNextBackupVersion(context: CanonicalSourceManagerContext, date: Date): Promise<string> {
  const datePrefix = `${formatBackupDate(date)}-`
  let versions: string[] = []
  try {
    versions = (await readdir(resolveBackupRoot(context), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(datePrefix) && BACKUP_VERSION_PATTERN.test(entry.name))
      .map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const sequence = versions.reduce((current, version) => Math.max(current, Number(version.slice(datePrefix.length)) || 0), 0) + 1
  return `${datePrefix}${String(sequence).padStart(2, '0')}`
}

/**
 * 规范化并校验用户设置的备份名称。
 * @param value 用户输入的备份名称。
 * @returns 可写入元数据的规范名称。
 */
function normalizeBackupLabel(value: string): string {
  const label = value.trim().normalize('NFC')
  if (!label) throw new Error('请输入备份名称。')
  if (label.length > BACKUP_LABEL_MAX_LENGTH) throw new Error(`备份名称不能超过 ${BACKUP_LABEL_MAX_LENGTH} 个字符。`)
  if (/[\u0000-\u001F\u007F/\\]/.test(label)) throw new Error('备份名称不能包含控制字符、斜杠或反斜杠。')
  return label
}

/**
 * 获取下一备份标识，可用于表单默认名称。
 * @param context 统一源管理上下文。
 * @param now 当前时间。
 * @returns 尚未占用的年月日次数标识。
 */
export function suggestCanonicalBackupLabel(context: CanonicalSourceManagerContext, now = new Date()): Promise<string> {
  return createNextBackupVersion(context, now)
}

/**
 * 确认备份名称当前未被其他备份使用。
 * @param context 统一源管理上下文。
 * @param label 待校验的规范名称。
 */
async function assertBackupLabelAvailable(context: CanonicalSourceManagerContext, label: string): Promise<void> {
  const normalizedKey = label.toLocaleLowerCase()
  const backups = await listCanonicalSkillsBackups(context)
  if (backups.some(backup => backup.label.toLocaleLowerCase() === normalizedKey)) throw new Error(`备份名称已存在：${label}`)
}

/** 读取并按需完整校验一份长期备份。 */
async function readBackupState(context: CanonicalSourceManagerContext, version: string, verifyContent = true): Promise<CanonicalBackupState> {
  const backupPath = resolveBackupPath(context, version)
  try {
    const backupStat = await lstat(backupPath)
    if (!backupStat.isDirectory() || backupStat.isSymbolicLink()) throw new Error('备份路径不是 AskX 创建的真实目录。')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`统一源备份不存在：${version}`)
    throw error
  }
  const baseSummary: CanonicalSkillsBackup = { version, label: version, path: backupPath, valid: false }
  try {
    const metadata = canonicalBackupMetadataSchema.parse(JSON.parse(await readFile(join(backupPath, BACKUP_METADATA_FILE), 'utf8'))) as CanonicalBackupMetadata
    if (metadata.backupVersion !== version) throw new Error('备份版本与目录名称不一致。')
    const sourcePath = join(backupPath, BACKUP_SOURCE_DIRECTORY)
    const localSourcePath = join(backupPath, BACKUP_LOCAL_SOURCE_DIRECTORY)
    if (verifyContent) {
      const sourceSnapshot = await inspectDirectory(sourcePath)
      if (sourceSnapshot.kind !== 'directory' || sourceSnapshot.fingerprint !== metadata.sourceFingerprint || sourceSnapshot.entryCount !== metadata.entryCount) {
        throw new Error('备份内容与创建时指纹不一致。')
      }
      if (metadata.localSourceFingerprint !== undefined) {
        const localSourceSnapshot = await inspectDirectory(localSourcePath)
        if (localSourceSnapshot.kind !== 'directory' || localSourceSnapshot.fingerprint !== metadata.localSourceFingerprint || localSourceSnapshot.entryCount !== metadata.localEntryCount) {
          throw new Error('本地 Skill 备份内容与创建时指纹不一致。')
        }
      }
    } else {
      const sourceStat = await lstat(sourcePath)
      if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) throw new Error('备份内容目录无效。')
    }
    return {
      summary: {
        ...baseSummary,
        label: metadata.backupLabel ?? metadata.backupVersion,
        valid: true,
        createdAt: metadata.createdAt,
        skillCount: metadata.skills.filter((skill) => skill.kind !== 'system').length + (metadata.localSkills?.length ?? 0),
        entryCount: metadata.entryCount + (metadata.localEntryCount ?? 0),
        sourceFingerprint: metadata.sourceFingerprint,
        linkCount: metadata.links.length,
      },
      metadata,
      backupFingerprint: verifyContent ? (await inspectDirectory(backupPath)).fingerprint : stableHash(metadata),
    }
  } catch (error) {
    return {
      summary: { ...baseSummary, issue: error instanceof Error ? error.message : '备份无法校验。' },
      backupFingerprint: verifyContent ? (await inspectDirectory(backupPath)).fingerprint : stableHash({ version, invalid: true }),
    }
  }
}

/** 列出用户可恢复或永久删除的统一源备份。 */
export async function listCanonicalSkillsBackups(context: CanonicalSourceManagerContext): Promise<CanonicalSkillsBackup[]> {
  let versions: string[] = []
  try {
    versions = (await readdir(resolveBackupRoot(context), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && BACKUP_VERSION_PATTERN.test(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) => right.localeCompare(left))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return Promise.all(versions.map(async (version) => (await readBackupState(context, version, false)).summary))
}

/** 创建操作相关的最新文件系统检测指纹。 */
async function createDetectionState(context: CanonicalSourceManagerContext, manifest: SkillsManifest, action: CanonicalSourceAction, backupVersion?: string): Promise<{ fingerprint: string, sources: ManagedSkillsSnapshot }> {
  const source = await inspectDirectory(resolveCanonicalRoot(context))
  const localSource = await inspectDirectory(resolveLocalSkillsRoot(context))
  const sources = { source, localSource }
  if (action === 'clear') {
    return {
      sources,
      fingerprint: stableHash({
        action,
        sources,
        manifestSkills: manifest.skills,
        manifestLocalSkills: manifest.localSkills ?? [],
        endpointBindings: manifest.endpointBindings,
      }),
    }
  }
  if (!backupVersion) throw new Error('该操作缺少统一源备份版本。')
  const backup = await readBackupState(context, backupVersion)
  return {
    sources,
    fingerprint: stableHash({ action, backupVersion, backupFingerprint: backup.backupFingerprint, sources: action === 'restore' ? sources : undefined }),
  }
}

/**
 * 为清空、恢复或永久删除备份生成确认计划。
 *
 * @param context 统一源管理上下文。
 * @param action 二次操作类型。
 * @param backupVersion 恢复或删除的备份版本。
 * @param now 计划创建时间。
 * @param clearModules 清空操作选择的模块。
 * @param createBackup 是否在清空前创建长期备份。
 * @param backupLabel 用户设置的备份名称。
 * @returns 经过签名的统一源操作计划。
 */
export async function createCanonicalSourceMutationPlan(context: CanonicalSourceManagerContext, action: CanonicalSourceAction, backupVersion?: string, now = new Date(), clearModules: ClearModule[] = ['links', 'skills'], createBackup = true, backupLabel?: string): Promise<CanonicalSourceMutationPlan> {
  const manifest = await context.manifestStore.read()
  if (!manifest?.initializedAt) throw new Error('Skills 管理尚未初始化。')
  let selectedBackupVersion = backupVersion
  if (action === 'restore') {
    if (!selectedBackupVersion) throw new Error('请选择要恢复的统一源备份。')
    const backup = await readBackupState(context, selectedBackupVersion)
    if (!backup.summary.valid) throw new Error(backup.summary.issue ?? '统一源备份已经损坏，不能恢复。')
  }
  if (action === 'delete-backup' && !selectedBackupVersion) throw new Error('请选择要永久删除的统一源备份。')
  const detection = await createDetectionState(context, manifest, action, selectedBackupVersion)
  const hasSystemSkill = manifest.skills.some((skill) => skill.kind === 'system')
  const userEntryCount = Math.max(0, detection.sources.source.entryCount - (hasSystemSkill ? 1 : 0)) + detection.sources.localSource.entryCount
  const currentSkillCount = manifest.skills.filter((skill) => skill.kind !== 'system').length + (manifest.localSkills?.length ?? 0)
  const selectedClearModules = action === 'clear' ? [...new Set(clearModules)].sort() as ClearModule[] : []
  const linkBindings = action === 'clear' && selectedClearModules.includes('links') ? collectLinkBindings(manifest) : []
  const clearSkills = selectedClearModules.includes('skills')
  const backupRequested = action === 'clear' && createBackup
  const backupRequired = backupRequested && ((clearSkills && (userEntryCount > 0 || currentSkillCount > 0)) || linkBindings.length > 0)
  let selectedBackupLabel: string | undefined
  if (backupRequired) {
    selectedBackupVersion = await createNextBackupVersion(context, now)
    selectedBackupLabel = normalizeBackupLabel(backupLabel ?? selectedBackupVersion)
    await assertBackupLabelAvailable(context, selectedBackupLabel)
  }
  const unsigned: UnsignedCanonicalSourceMutationPlan = {
    id: randomUUID(),
    createdAt: now.toISOString(),
    action,
    clearModules: selectedClearModules,
    manifestRevision: manifest.revision,
    detectionFingerprint: detection.fingerprint,
    currentEntryCount: detection.sources.source.entryCount + detection.sources.localSource.entryCount,
    currentSkillCount,
    linkBindings,
    backupRequested,
    backupRequired,
    ...(selectedBackupVersion ? { backupVersion: selectedBackupVersion } : {}),
    ...(selectedBackupLabel ? { backupLabel: selectedBackupLabel } : {}),
    ...(selectedBackupVersion ? { backupPath: resolveBackupPath(context, selectedBackupVersion) } : {}),
  }
  return canonicalSourceMutationPlanSchema.parse({ ...unsigned, hash: stableHash(unsigned) })
}

/** 原子创建一份清空前的长期备份。 */
async function createPersistentBackup(context: CanonicalSourceManagerContext, plan: CanonicalSourceMutationPlan, manifest: SkillsManifest, sources: ManagedSkillsSnapshot): Promise<CanonicalSkillsBackup> {
  if (!plan.backupVersion || !plan.backupLabel) throw new Error('清空计划缺少备份版本或名称。')
  const finalPath = resolveBackupPath(context, plan.backupVersion)
  if (await pathExists(finalPath)) throw new Error('计划中的备份版本已被占用，请重新操作。')
  await assertBackupLabelAvailable(context, plan.backupLabel)
  const backupRoot = resolveBackupRoot(context)
  const temporaryPath = join(backupRoot, `.creating-${plan.id}`)
  await mkdir(backupRoot, { recursive: true, mode: 0o700 })
  await rm(temporaryPath, { recursive: true, force: true })
  try {
    await cp(resolveCanonicalRoot(context), join(temporaryPath, BACKUP_SOURCE_DIRECTORY), {
      recursive: true,
      dereference: false,
      verbatimSymlinks: true,
      preserveTimestamps: true,
      errorOnExist: true,
    })
    await mkdir(join(temporaryPath, BACKUP_LOCAL_SOURCE_DIRECTORY), { recursive: true, mode: 0o700 })
    if (sources.localSource.kind === 'directory') {
      await cp(resolveLocalSkillsRoot(context), join(temporaryPath, BACKUP_LOCAL_SOURCE_DIRECTORY), {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true,
        force: true,
      })
    }
    const copied = await inspectDirectory(join(temporaryPath, BACKUP_SOURCE_DIRECTORY))
    const copiedLocal = await inspectDirectory(join(temporaryPath, BACKUP_LOCAL_SOURCE_DIRECTORY))
    const localBackupMatches = sources.localSource.kind === 'missing'
      ? copiedLocal.kind === 'directory' && copiedLocal.entryCount === 0
      : copiedLocal.fingerprint === sources.localSource.fingerprint && copiedLocal.entryCount === sources.localSource.entryCount
    if (copied.fingerprint !== sources.source.fingerprint || copied.entryCount !== sources.source.entryCount || !localBackupMatches) throw new Error('清空前备份校验失败。')
    const metadata: CanonicalBackupMetadata = {
      version: 1,
      backupVersion: plan.backupVersion,
      backupLabel: plan.backupLabel,
      createdAt: plan.createdAt,
      sourceFingerprint: sources.source.fingerprint,
      entryCount: sources.source.entryCount,
      skills: manifest.skills,
      localSkills: manifest.localSkills ?? [],
      localSourceFingerprint: copiedLocal.fingerprint,
      localEntryCount: copiedLocal.entryCount,
      links: plan.linkBindings,
      endpointBindings: manifest.endpointBindings,
    }
    await writeFile(join(temporaryPath, BACKUP_METADATA_FILE), `${JSON.stringify(metadata, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temporaryPath, finalPath)
    const created = await readBackupState(context, plan.backupVersion)
    if (!created.summary.valid) throw new Error(created.summary.issue ?? '清空前备份校验失败。')
    return created.summary
  } catch (error) {
    await rm(temporaryPath, { recursive: true, force: true }).catch(() => undefined)
    await rm(finalPath, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

/** 在失败时恢复统一源目录的原始状态。 */
async function rollbackCanonicalRoot(canonicalRoot: string, originalPath: string, replacementApplied: boolean, originalMoved: boolean): Promise<void> {
  if (replacementApplied) await rm(canonicalRoot, { recursive: true, force: true })
  if (originalMoved) await safeMovePath(originalPath, canonicalRoot)
}

/** 清空软链时完成的一次路径移动。 */
interface AppliedClearLinkMove {
  /** 移动前路径。 */
  source: string
  /** 移动后路径。 */
  target: string
}

/** 已移除且可用于回滚的一条受管软链。 */
interface RemovedClearLink {
  /** 软链删除前所在路径。 */
  path: string
  /** 软链保存的原始目标。 */
  target: string
}

/** 移动路径并记录回滚信息。 */
async function moveForClear(source: string, target: string, moves: AppliedClearLinkMove[]): Promise<void> {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  await safeMovePath(source, target)
  moves.push({ source, target })
}

/** 清除全部受管软链并恢复接入前目录，失败时由调用方统一回滚。 */
async function clearManagedLinks(manifest: SkillsManifest, moves: AppliedClearLinkMove[], removedLinks: RemovedClearLink[]): Promise<void> {
  for (const binding of manifest.endpointBindings) {
    const hiddenPath = binding.suspendedPath ?? resolveDefaultSuspendedPath(binding.platform, binding.path)
    if (!binding.suspendedAt) {
      await verifyManagedLink(binding.path, binding.target)
      await moveForClear(binding.path, hiddenPath, moves)
      if (binding.originalRootBackup) await moveForClear(binding.originalRootBackup.backupPath, binding.originalRootBackup.originalPath, moves)
    }
    await verifyManagedLink(hiddenPath, binding.target)
    const target = await readlink(hiddenPath)
    await unlink(hiddenPath)
    removedLinks.push({ path: hiddenPath, target })
  }
}

/** 逆序恢复清空过程中已经移除的软链和路径移动。 */
async function rollbackManagedLinks(moves: AppliedClearLinkMove[], removedLinks: RemovedClearLink[]): Promise<void> {
  for (const link of [...removedLinks].reverse()) {
    await mkdir(dirname(link.path), { recursive: true, mode: 0o700 })
    await symlink(link.target, link.path, managedDirectoryLinkType())
  }
  for (const move of [...moves].reverse()) await safeMovePath(move.target, move.source)
}

/** 应用经过确认的统一源清空计划。 */
async function applyClearPlan(context: CanonicalSourceManagerContext, plan: CanonicalSourceMutationPlan, manifest: SkillsManifest, sources: ManagedSkillsSnapshot): Promise<CanonicalSourceMutationReceipt> {
  const appliedAt = new Date().toISOString()
  const systemSkill = manifest.skills.find((skill) => skill.kind === 'system')
  if (!systemSkill) throw new Error('默认 AskX Skill Manager 缺失，请先修复后再清空。')
  const userSkillCount = manifest.skills.filter((skill) => skill.kind !== 'system').length + (manifest.localSkills?.length ?? 0)
  const clearSkills = plan.clearModules.includes('skills')
  const clearLinks = plan.clearModules.includes('links')
  const allLinkBindings = collectLinkBindings(manifest)
  /** 创建当前执行状态对应的结构化清空摘要。 */
  const createClearSummary = (createdBackup?: CanonicalSkillsBackup): CanonicalClearBackupSummary => {
    const backedUpLinks = createdBackup && clearLinks ? allLinkBindings : []
    const backedUpSkills = createdBackup && clearSkills ? userSkillCount : 0
    return {
      links: backedUpLinks.map(binding => ({ ...binding, status: 'backed-up' as const })),
      skills: {
        cleared: clearSkills ? userSkillCount : 0,
        notCleared: clearSkills ? 0 : userSkillCount,
        backedUp: backedUpSkills,
        notBackedUp: userSkillCount - backedUpSkills,
        failed: 0,
      },
      linkSummary: {
        cleared: clearLinks ? allLinkBindings : [],
        notCleared: clearLinks ? [] : allLinkBindings,
        backedUp: backedUpLinks,
        notBackedUp: allLinkBindings.filter(binding => !backedUpLinks.some(backedUp => backedUp.kind === binding.kind && backedUp.id === binding.id)),
      },
      ...(createdBackup ? { backupVersion: createdBackup.version, backupPath: createdBackup.path, backupLabel: createdBackup.label } : {}),
    }
  }
  if ((!clearSkills || (sources.source.entryCount === 1 && sources.localSource.entryCount === 0 && userSkillCount === 0)) && (!clearLinks || plan.linkBindings.length === 0)) {
    return {
      id: randomUUID(), planHash: plan.hash, action: plan.action, status: 'skipped', appliedAt, manifestRevision: manifest.revision,
      clearBackupSummary: createClearSummary(),
    }
  }
  let createdBackup: CanonicalSkillsBackup | undefined
  if (plan.backupRequired) createdBackup = await createPersistentBackup(context, plan, manifest, sources)
  const canonicalRoot = resolveCanonicalRoot(context)
  const localSkillsRoot = resolveLocalSkillsRoot(context)
  const transactionRoot = join(context.manifestStore.dataDir, 'transactions', `canonical-clear-${plan.id}`)
  const originalPath = join(transactionRoot, 'original-source')
  const originalLocalPath = join(transactionRoot, 'original-local-source')
  const replacementPath = join(transactionRoot, 'empty-source')
  const replacementLocalPath = join(transactionRoot, 'empty-local-source')
  let originalMoved = false
  let originalLocalMoved = false
  let replacementApplied = false
  let replacementLocalApplied = false
  let savedManifest: SkillsManifest | undefined
  const appliedLinkMoves: AppliedClearLinkMove[] = []
  const removedLinks: RemovedClearLink[] = []
  try {
    if (clearLinks) await clearManagedLinks(manifest, appliedLinkMoves, removedLinks)
    if (clearSkills) {
      await mkdir(replacementPath, { recursive: true, mode: 0o700 })
      await cp(systemSkill.canonicalPath, join(replacementPath, systemSkill.name), {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true,
        errorOnExist: true,
      })
      if (sources.source.kind === 'directory') {
        await safeMovePath(canonicalRoot, originalPath)
        originalMoved = true
      }
      await safeMovePath(replacementPath, canonicalRoot)
      replacementApplied = true
      await mkdir(replacementLocalPath, { recursive: true, mode: 0o700 })
      if (sources.localSource.kind === 'directory') {
        await safeMovePath(localSkillsRoot, originalLocalPath)
        originalLocalMoved = true
      }
      await safeMovePath(replacementLocalPath, localSkillsRoot)
      replacementLocalApplied = true
    }
    savedManifest = await context.manifestStore.write({
      ...manifest,
      ...(clearSkills ? { skills: [systemSkill], localSkills: [] } : {}),
      ...(clearLinks ? { endpointBindings: [] } : {}),
    }, manifest.revision)
    if (clearSkills) {
      const verified = await inspectDirectory(canonicalRoot)
      if (verified.kind !== 'directory' || verified.entryCount !== 1) throw new Error('统一源清空后验证失败。')
      const verifiedLocal = await inspectDirectory(localSkillsRoot)
      if (verifiedLocal.kind !== 'directory' || verifiedLocal.entryCount !== 0) throw new Error('本地 Skill 清空后验证失败。')
    }
    await rm(transactionRoot, { recursive: true, force: true }).catch(() => undefined)
    return {
      id: randomUUID(),
      planHash: plan.hash,
      action: plan.action,
      status: 'applied',
      appliedAt,
      manifestRevision: savedManifest?.revision ?? manifest.revision,
      ...(createdBackup ? { createdBackup } : {}),
      clearBackupSummary: createClearSummary(createdBackup),
    }
  } catch (error) {
    const rollbackErrors: unknown[] = []
    try {
      await rollbackCanonicalRoot(canonicalRoot, originalPath, replacementApplied, originalMoved)
      await rollbackCanonicalRoot(localSkillsRoot, originalLocalPath, replacementLocalApplied, originalLocalMoved)
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError)
    }
    if (savedManifest) {
      try {
        await context.manifestStore.write(manifest, savedManifest.revision)
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
      }
    }
    try {
      await rollbackManagedLinks(appliedLinkMoves, removedLinks)
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError)
    }
    if (createdBackup) await rm(createdBackup.path, { recursive: true, force: true }).catch((rollbackError) => rollbackErrors.push(rollbackError))
    if (rollbackErrors.length) throw new AggregateError([error, ...rollbackErrors], '统一源清空失败且自动恢复不完整。')
    throw error
  }
}

/** 从两个可选 ISO 时间戳中选择较晚的一项。 */
function pickNewerIsoTimestamp(left?: string, right?: string): string | undefined {
  if (!left) return right
  if (!right) return left
  const leftMs = Date.parse(left)
  const rightMs = Date.parse(right)
  if (Number.isNaN(leftMs)) return right
  if (Number.isNaN(rightMs)) return left
  return leftMs >= rightMs ? left : right
}

/** 恢复完成后单调保留恢复前更高的 Skill usage_count 与更新的 last_used_at。 */
async function preserveUsageAfterRestore(
  registryStore: SkillManagerRegistryStore,
  preRestoreRegistry: Awaited<ReturnType<SkillManagerRegistryStore['read']>>,
): Promise<void> {
  if (!preRestoreRegistry) return
  const restoredRegistry = await registryStore.read().catch(() => null)
  if (!restoredRegistry) return
  const mergedSkills: Record<string, AskxSkillRegistryEntry> = { ...restoredRegistry.skills }
  let changed = false
  for (const [skillId, restoredEntry] of Object.entries(restoredRegistry.skills)) {
    const previousEntry = preRestoreRegistry.skills[skillId]
    if (!previousEntry) continue
    const mergedUsageCount = Math.max(restoredEntry.usage_count, previousEntry.usage_count)
    const mergedLastUsedAt = pickNewerIsoTimestamp(restoredEntry.last_used_at, previousEntry.last_used_at)
    if (mergedUsageCount !== restoredEntry.usage_count || mergedLastUsedAt !== restoredEntry.last_used_at) {
      mergedSkills[skillId] = {
        ...restoredEntry,
        usage_count: mergedUsageCount,
        ...(mergedLastUsedAt ? { last_used_at: mergedLastUsedAt } : {}),
      }
      changed = true
    }
  }
  if (changed) {
    await registryStore.write({ ...restoredRegistry, skills: mergedSkills }, restoredRegistry.revision)
  }
}

/** 应用经过确认的统一源备份恢复计划。 */
async function applyRestorePlan(context: CanonicalSourceManagerContext, plan: CanonicalSourceMutationPlan, manifest: SkillsManifest, sources: ManagedSkillsSnapshot): Promise<CanonicalSourceMutationReceipt> {
  if (!plan.backupVersion) throw new Error('恢复计划缺少备份版本。')
  const backup = await readBackupState(context, plan.backupVersion)
  if (!backup.summary.valid || !backup.metadata) throw new Error(backup.summary.issue ?? '统一源备份已经损坏，不能恢复。')
  const registryStore = new SkillManagerRegistryStore(context.manifestStore.dataDir)
  const preRestoreRegistry = await registryStore.read().catch(() => null)
  const canonicalRoot = resolveCanonicalRoot(context)
  const localSkillsRoot = resolveLocalSkillsRoot(context)
  const transactionRoot = join(context.manifestStore.dataDir, 'transactions', `canonical-restore-${plan.id}`)
  const originalPath = join(transactionRoot, 'original-source')
  const originalLocalPath = join(transactionRoot, 'original-local-source')
  const replacementPath = join(transactionRoot, 'restored-source')
  const replacementLocalPath = join(transactionRoot, 'restored-local-source')
  let originalMoved = false
  let originalLocalMoved = false
  let replacementApplied = false
  let replacementLocalApplied = false
  let savedManifest: SkillsManifest | undefined
  try {
    await mkdir(transactionRoot, { recursive: true, mode: 0o700 })
    await cp(join(backup.summary.path, BACKUP_SOURCE_DIRECTORY), replacementPath, {
      recursive: true,
      dereference: false,
      verbatimSymlinks: true,
      preserveTimestamps: true,
      errorOnExist: true,
    })
    if (backup.metadata.localSourceFingerprint !== undefined) {
      await cp(join(backup.summary.path, BACKUP_LOCAL_SOURCE_DIRECTORY), replacementLocalPath, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true,
        errorOnExist: true,
      })
    } else {
      await mkdir(replacementLocalPath, { recursive: true, mode: 0o700 })
    }
    const staged = await inspectDirectory(replacementPath)
    if (staged.fingerprint !== backup.metadata.sourceFingerprint || staged.entryCount !== backup.metadata.entryCount) throw new Error('恢复内容写入暂存区后校验失败。')
    const stagedLocal = await inspectDirectory(replacementLocalPath)
    if (backup.metadata.localSourceFingerprint !== undefined
      && (stagedLocal.fingerprint !== backup.metadata.localSourceFingerprint || stagedLocal.entryCount !== backup.metadata.localEntryCount)) throw new Error('本地 Skill 恢复内容写入暂存区后校验失败。')
    if (sources.source.kind === 'directory') {
      await safeMovePath(canonicalRoot, originalPath)
      originalMoved = true
    }
    await safeMovePath(replacementPath, canonicalRoot)
    replacementApplied = true
    if (sources.localSource.kind === 'directory') {
      await safeMovePath(localSkillsRoot, originalLocalPath)
      originalLocalMoved = true
    }
    await safeMovePath(replacementLocalPath, localSkillsRoot)
    replacementLocalApplied = true
    const restoredSkills = backup.metadata.skills.map((skill) => ({ ...skill, canonicalPath: join(canonicalRoot, skill.name) }))
    const restoredLocalSkills = (backup.metadata.localSkills ?? []).map((skill) => ({
      ...skill,
      canonicalPath: join(localSkillsRoot, skill.name),
      localPath: join(localSkillsRoot, skill.name),
    }))
    savedManifest = await context.manifestStore.write({ ...manifest, skills: restoredSkills, localSkills: restoredLocalSkills }, manifest.revision)
    const verified = await inspectDirectory(canonicalRoot)
    if (verified.fingerprint !== backup.metadata.sourceFingerprint || verified.entryCount !== backup.metadata.entryCount) throw new Error('统一源恢复后验证失败。')
    const verifiedLocal = await inspectDirectory(localSkillsRoot)
    if (backup.metadata.localSourceFingerprint !== undefined
      && (verifiedLocal.fingerprint !== backup.metadata.localSourceFingerprint || verifiedLocal.entryCount !== backup.metadata.localEntryCount)) throw new Error('本地 Skill 恢复后验证失败。')
    await preserveUsageAfterRestore(registryStore, preRestoreRegistry)
    await rm(transactionRoot, { recursive: true, force: true }).catch(() => undefined)
    return {
      id: randomUUID(),
      planHash: plan.hash,
      action: plan.action,
      status: 'applied',
      appliedAt: new Date().toISOString(),
      manifestRevision: savedManifest.revision,
      restoredBackupVersion: plan.backupVersion,
    }
  } catch (error) {
    const rollbackErrors: unknown[] = []
    try {
      await rollbackCanonicalRoot(canonicalRoot, originalPath, replacementApplied, originalMoved)
      await rollbackCanonicalRoot(localSkillsRoot, originalLocalPath, replacementLocalApplied, originalLocalMoved)
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError)
    }
    if (savedManifest) {
      try {
        await context.manifestStore.write(manifest, savedManifest.revision)
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
      }
    }
    if (rollbackErrors.length) throw new AggregateError([error, ...rollbackErrors], '统一源恢复失败且自动回滚不完整。')
    throw error
  }
}

/** 应用经过确认的备份永久删除计划。 */
async function applyDeleteBackupPlan(context: CanonicalSourceManagerContext, plan: CanonicalSourceMutationPlan, manifest: SkillsManifest): Promise<CanonicalSourceMutationReceipt> {
  if (!plan.backupVersion) throw new Error('删除计划缺少备份版本。')
  const backupPath = resolveBackupPath(context, plan.backupVersion)
  const transactionRoot = join(context.manifestStore.dataDir, 'transactions', `canonical-backup-delete-${plan.id}`)
  const trashPath = join(transactionRoot, plan.backupVersion)
  await mkdir(transactionRoot, { recursive: true, mode: 0o700 })
  await rename(backupPath, trashPath)
  try {
    if (await pathExists(backupPath)) throw new Error('备份移出可恢复列表后验证失败。')
    await rm(trashPath, { recursive: true, force: true })
    await rm(transactionRoot, { recursive: true, force: true }).catch(() => undefined)
    return {
      id: randomUUID(),
      planHash: plan.hash,
      action: plan.action,
      status: 'applied',
      appliedAt: new Date().toISOString(),
      manifestRevision: manifest.revision,
      deletedBackupVersion: plan.backupVersion,
    }
  } catch (error) {
    try {
      if (await pathExists(trashPath) && !(await pathExists(backupPath))) await rename(trashPath, backupPath)
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], '备份删除失败且无法恢复删除前状态。')
    }
    throw error
  }
}

/** 应用经过用户确认的统一源清空、恢复或备份删除计划。 */
export async function applyCanonicalSourceMutationPlan(context: CanonicalSourceManagerContext, inputPlan: CanonicalSourceMutationPlan, consent: UserConsent): Promise<CanonicalSourceMutationReceipt> {
  const plan = canonicalSourceMutationPlanSchema.parse(inputPlan)
  const { hash: _hash, ...unsigned } = plan
  if (stableHash(unsigned) !== plan.hash || consent.planHash !== plan.hash) throw new Error('统一源操作计划或用户授权已经失效。')
  const manifest = await context.manifestStore.read()
  if (!manifest || manifest.revision !== plan.manifestRevision) throw new Error('Skills manifest 已经变化，请重新操作。')
  const detection = await createDetectionState(context, manifest, plan.action, plan.action === 'clear' ? undefined : plan.backupVersion)
  const currentUserSkillCount = manifest.skills.filter((skill) => skill.kind !== 'system').length + (manifest.localSkills?.length ?? 0)
  const currentEntryCount = detection.sources.source.entryCount + detection.sources.localSource.entryCount
  if (detection.fingerprint !== plan.detectionFingerprint || currentEntryCount !== plan.currentEntryCount || currentUserSkillCount !== plan.currentSkillCount) {
    throw new Error('统一源或备份已经变化，请重新操作。')
  }
  if (plan.action === 'clear') return applyClearPlan(context, plan, manifest, detection.sources)
  if (plan.action === 'restore') return applyRestorePlan(context, plan, manifest, detection.sources)
  return applyDeleteBackupPlan(context, plan, manifest)
}
