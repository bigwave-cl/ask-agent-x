import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readlink, symlink, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { stableHash, type UserConsent } from '@askx/core'
import { safeMovePath } from '@askx/core/safe-fs'
import { managedDirectoryLinkType } from '@askx/platform-adapters'
import type { SkillsManifestStore } from './manifest-store.js'
import {
  endpointLinkPlanSchema,
  skillPlatformIdSchema,
  type EndpointLinkAction,
  type EndpointLinkMoveOperation,
  type EndpointLinkPlan,
  type EndpointLinkReceipt,
  type ManagedEndpointBinding,
  type SkillBackupMove,
  type SkillPlatformId,
} from './skill-types.js'
import { verifyManagedLink } from './skills-verifier.js'

/** 文件系统路径的只读快照。 */
interface EndpointPathSnapshot {
  /** 快照路径。 */
  path: string
  /** 路径类型。 */
  kind: 'missing' | 'symlink' | 'directory' | 'file' | 'other'
  /** 软链保存的原始目标。 */
  linkTarget?: string | undefined
}

/** 接入端软链计划中参与 hash 的字段。 */
type UnsignedEndpointLinkPlan = Omit<EndpointLinkPlan, 'hash'>

/** 统一接入端软链管理依赖。 */
export interface EndpointLinkManagerContext {
  /** Skills manifest 存储。 */
  manifestStore: SkillsManifestStore
  /** 可选的历史事务回执原目录备份映射，用于补回旧 manifest 缺失的备份信息。 */
  originalRootBackups?: ReadonlyMap<SkillPlatformId, SkillBackupMove> | undefined
}

/** 为旧版未持久化 originalRootBackup 的绑定补回同路径的历史备份信息。 */
function hydrateEndpointBinding(
  binding: ManagedEndpointBinding,
  originalRootBackups?: ReadonlyMap<SkillPlatformId, SkillBackupMove>,
): ManagedEndpointBinding {
  if (binding.originalRootBackup) return binding
  const recovered = originalRootBackups?.get(binding.platform)
  if (!recovered || recovered.originalPath !== binding.path) return binding
  return { ...binding, originalRootBackup: recovered }
}

/** 旧版 v3 自定义软链保留路径命名正则（仅用于兼容校验与无损恢复）。 */
const LEGACY_CUSTOM_SUSPENDED_PATTERN = /^\.askx-custom-[a-zA-Z0-9_-]{1,16}-skills-link$/
/** 旧版 v3 批量暂停产生的保留路径命名正则（兼容历史异常数据恢复）。 */
const LEGACY_EXECUTOR_SUSPENDED_PATTERN = /^\.askx-[a-f0-9]{16,64}-skills-link$/

/**
 * 计算接入端取消软链期间隐藏保留路径的唯一权威地址。
 * @param platformId 平台标识。
 * @param linkPath 接入端 Skills 根目录路径。
 * @returns 同一父目录下的隐藏软链路径。
 */
export function resolveDefaultSuspendedPath(platformId: SkillPlatformId, linkPath: string): string {
  const safeId = skillPlatformIdSchema.parse(platformId)
  return join(dirname(linkPath), `.askx-${safeId}-skills-link`)
}

/**
 * 校验已保存的隐藏软链路径是否属于受管范围（兼容历史 v3 命名）。
 * @param binding 接入端绑定记录。
 * @param candidatePath 待校验的隐藏路径。
 * @returns 是否为当前绑定允许的隐藏路径。
 */
export function isValidSuspendedPath(binding: ManagedEndpointBinding, candidatePath: string): boolean {
  if (resolve(dirname(candidatePath)) !== resolve(dirname(binding.path))) return false
  if (resolve(candidatePath) === resolve(resolveDefaultSuspendedPath(binding.platform, binding.path))) return true
  const name = basename(candidatePath)
  return LEGACY_CUSTOM_SUSPENDED_PATTERN.test(name) || LEGACY_EXECUTOR_SUSPENDED_PATTERN.test(name)
}

/** 解析接入端暂停期间保留软链的最终路径。 */
function resolveSuspendedPath(binding: ManagedEndpointBinding): string {
  return binding.suspendedPath ?? resolveDefaultSuspendedPath(binding.platform, binding.path)
}

/** 读取一个路径的稳定只读快照。 */
async function inspectLinkPath(path: string): Promise<EndpointPathSnapshot> {
  try {
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) return { path, kind: 'symlink', linkTarget: await readlink(path) }
    if (stat.isDirectory()) return { path, kind: 'directory' }
    if (stat.isFile()) return { path, kind: 'file' }
    return { path, kind: 'other' }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, kind: 'missing' }
    throw error
  }
}

/** 断言路径当前不存在。 */
async function assertPathMissing(path: string, message: string): Promise<void> {
  if ((await inspectLinkPath(path)).kind !== 'missing') throw new Error(message)
}

/** 断言路径当前存在。 */
async function assertPathExists(path: string, message: string): Promise<void> {
  if ((await inspectLinkPath(path)).kind === 'missing') throw new Error(message)
}

/** 判断路径是否为指向指定统一源的受管软链。 */
async function isManagedLink(path: string, target: string): Promise<boolean> {
  try {
    await verifyManagedLink(path, target)
    return true
  } catch {
    return false
  }
}

/** 判断候选路径是否严格位于指定父目录内部。 */
function isPathInside(parent: string, candidate: string): boolean {
  const child = relative(resolve(parent), resolve(candidate))
  return Boolean(child) && !child.startsWith('..') && !isAbsolute(child)
}

/** 校验绑定关系仅操作预期目标与 AskX 备份范围。 */
function assertBindingScope(context: EndpointLinkManagerContext, binding: ManagedEndpointBinding): void {
  if (!isAbsolute(binding.path)) throw new Error(`接入端软链路径必须是绝对路径：${binding.path}`)
  if (resolve(binding.target) !== resolve(join(context.manifestStore.dataDir, 'skills'))) {
    throw new Error(`接入端统一源超出 AskX 管理范围：${binding.target}`)
  }
  if (binding.suspendedPath && !isValidSuspendedPath(binding, binding.suspendedPath)) {
    throw new Error(`接入端软链隐藏路径不匹配：${binding.platform}`)
  }
  if (binding.originalRootBackup && !isPathInside(join(context.manifestStore.dataDir, 'backups', 'skills'), binding.originalRootBackup.backupPath)) {
    throw new Error(`接入端原目录备份超出 AskX 管理范围：${binding.originalRootBackup.backupPath}`)
  }
}

/** 生成当前绑定和全部相关路径的检测指纹。 */
async function createDetectionFingerprint(binding: ManagedEndpointBinding, suspendedPath: string): Promise<string> {
  const backupPath = binding.originalRootBackup?.backupPath
  const [active, suspended, backup] = await Promise.all([
    inspectLinkPath(binding.path),
    inspectLinkPath(suspendedPath),
    backupPath ? inspectLinkPath(backupPath) : Promise.resolve(undefined),
  ])
  return stableHash({ binding, active, suspended, backup })
}

/** 校验已暂停的接入端处于可恢复状态。 */
async function verifySuspendedState(binding: ManagedEndpointBinding, suspendedPath: string): Promise<void> {
  await verifyManagedLink(suspendedPath, binding.target)
  const backup = binding.originalRootBackup
  if (!backup) {
    await assertPathMissing(binding.path, `接入端路径在暂停软链期间已被占用：${binding.path}`)
    return
  }
  await assertPathExists(binding.path, `接入前的原目录未恢复：${binding.path}`)
  await assertPathMissing(backup.backupPath, `原目录备份位置在暂停软链期间被占用：${backup.backupPath}`)
  if (await isManagedLink(binding.path, binding.target)) throw new Error(`接入前的原目录未恢复：${binding.path}`)
}

/** 校验已接入的接入端处于可暂停状态。 */
async function verifyConnectedState(binding: ManagedEndpointBinding, suspendedPath: string): Promise<void> {
  await verifyManagedLink(binding.path, binding.target)
  await assertPathMissing(suspendedPath, `软链隐藏保留路径已被占用：${suspendedPath}`)
  if (binding.originalRootBackup) {
    await assertPathExists(binding.originalRootBackup.backupPath, `接入前的原目录备份已丢失：${binding.originalRootBackup.backupPath}`)
  }
}

/** 校验软链绑定已彻底删除且原目录恢复完整。 */
async function verifyDeletedState(binding: ManagedEndpointBinding, suspendedPath: string): Promise<void> {
  await assertPathMissing(suspendedPath, `待删除的软链仍然存在：${suspendedPath}`)
  if (!binding.originalRootBackup) {
    await assertPathMissing(binding.path, `移除软链后出现未授权路径：${binding.path}`)
    return
  }
  await assertPathExists(binding.path, `接入前的原目录未恢复：${binding.path}`)
  await assertPathMissing(binding.originalRootBackup.backupPath, `原目录备份尚未恢复：${binding.originalRootBackup.backupPath}`)
  if (await isManagedLink(binding.path, binding.target)) throw new Error(`接入端目录仍指向统一源：${binding.path}`)
}

/** 根据当前绑定状态解析需要执行的幂等路径移动操作。 */
async function resolveMoveOperations(
  binding: ManagedEndpointBinding,
  action: EndpointLinkAction,
  suspendedPath: string,
): Promise<EndpointLinkMoveOperation[]> {
  if (action === 'resume') {
    if (!binding.suspendedAt && !binding.suspendedPath) {
      await verifyConnectedState(binding, suspendedPath)
      return []
    }
    if (!binding.suspendedAt || !binding.suspendedPath) throw new Error(`接入端软链暂停状态不完整：${binding.platform}`)
    await verifySuspendedState(binding, binding.suspendedPath)
    const operations: EndpointLinkMoveOperation[] = []
    if (binding.originalRootBackup) {
      operations.push({
        kind: 'move-path',
        role: 'original-root',
        source: binding.originalRootBackup.originalPath,
        target: binding.originalRootBackup.backupPath,
      })
    }
    operations.push({
      kind: 'move-path',
      role: 'managed-link',
      source: binding.suspendedPath,
      target: binding.path,
    })
    return operations
  }

  if (binding.suspendedAt && binding.suspendedPath) {
    await verifySuspendedState(binding, binding.suspendedPath)
    return []
  }
  await verifyConnectedState(binding, suspendedPath)
  const operations: EndpointLinkMoveOperation[] = [
    { kind: 'move-path', role: 'managed-link', source: binding.path, target: suspendedPath },
  ]
  if (binding.originalRootBackup) {
    operations.push({
      kind: 'move-path',
      role: 'original-root',
      source: binding.originalRootBackup.backupPath,
      target: binding.originalRootBackup.originalPath,
    })
  }
  return operations
}

/** 执行单个经过预检的路径移动（支持跨卷 EXDEV 安全降级）。 */
async function applyMoveOperation(operation: EndpointLinkMoveOperation, linkTarget: string): Promise<void> {
  await assertPathExists(operation.source, `待移动路径不存在：${operation.source}`)
  await assertPathMissing(operation.target, `移动目标已被占用：${operation.target}`)
  if (operation.role === 'managed-link') await verifyManagedLink(operation.source, linkTarget)
  await safeMovePath(operation.source, operation.target)
}

/** 逆序恢复单个已完成的路径移动。 */
async function rollbackMoveOperation(operation: EndpointLinkMoveOperation, linkTarget: string): Promise<void> {
  await assertPathMissing(operation.source, `回滚源路径已被占用：${operation.source}`)
  await assertPathExists(operation.target, `回滚路径已经丢失：${operation.target}`)
  if (operation.role === 'managed-link') await verifyManagedLink(operation.target, linkTarget)
  await safeMovePath(operation.target, operation.source)
}

/**
 * 原子且可逆地执行一组软链/原目录移动操作；任一步失败时严格逆序恢复已完成移动。
 * @param operations 待执行的路径移动操作序列。
 * @param linkTarget 预期软链指向的统一源路径。
 */
export async function executeReversibleEndpointMoves(
  operations: EndpointLinkMoveOperation[],
  linkTarget: string,
): Promise<void> {
  const appliedOperations: EndpointLinkMoveOperation[] = []
  try {
    for (const operation of operations) {
      await applyMoveOperation(operation, linkTarget)
      appliedOperations.push(operation)
    }
  } catch (error) {
    const rollbackErrors: unknown[] = []
    for (const operation of [...appliedOperations].reverse()) {
      try {
        await rollbackMoveOperation(operation, linkTarget)
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
      }
    }
    if (rollbackErrors.length) {
      throw new AggregateError([error, ...rollbackErrors], '软链路径切换失败且自动逆序恢复不完整。')
    }
    throw error
  }
}

/**
 * 将一组已完成的可逆路径移动整体逆序回滚（供外层批量事务补偿调用）。
 * @param operations 原正向执行的移动操作序列。
 * @param linkTarget 预期软链指向的统一源路径。
 */
export async function rollbackReversibleEndpointMoves(
  operations: EndpointLinkMoveOperation[],
  linkTarget: string,
): Promise<void> {
  for (const operation of [...operations].reverse()) {
    await rollbackMoveOperation(operation, linkTarget)
  }
}

/** 生成统一接入端软链的暂停、恢复或移除计划。 */
export async function createEndpointLinkPlan(
  context: EndpointLinkManagerContext,
  platform: SkillPlatformId,
  action: EndpointLinkAction,
): Promise<EndpointLinkPlan> {
  const manifest = await context.manifestStore.read()
  if (!manifest?.initializedAt) throw new Error('Skills 管理尚未初始化。')
  const rawBinding = manifest.endpointBindings.find((entry) => entry.platform === platform)
  if (!rawBinding) throw new Error(`平台尚未接入统一源：${platform}`)
  const binding = hydrateEndpointBinding(rawBinding, context.originalRootBackups)
  assertBindingScope(context, binding)
  const suspendedPath = resolveSuspendedPath(binding)
  const operations = await resolveMoveOperations(binding, action, suspendedPath)
  const unsigned: UnsignedEndpointLinkPlan = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    platform: binding.platform,
    source: binding.source,
    name: binding.name,
    action,
    path: binding.path,
    target: binding.target,
    suspendedPath,
    ...(binding.originalRootBackup ? { originalRootBackup: binding.originalRootBackup } : {}),
    manifestRevision: manifest.revision,
    detectionFingerprint: await createDetectionFingerprint(binding, suspendedPath),
    operations,
  }
  return endpointLinkPlanSchema.parse({ ...unsigned, hash: stableHash(unsigned) })
}

/** 生成暂停或恢复后的接入端绑定记录。 */
function createNextBinding(
  binding: ManagedEndpointBinding,
  action: Exclude<EndpointLinkAction, 'delete'>,
  suspendedPath: string,
  updatedAt: string,
): ManagedEndpointBinding {
  if (action === 'suspend') return { ...binding, updatedAt, suspendedAt: updatedAt, suspendedPath }
  const { suspendedAt: _suspendedAt, suspendedPath: _suspendedPath, ...activeBinding } = binding
  return { ...activeBinding, updatedAt }
}

/** 校验暂停或恢复完成后的接入端状态。 */
async function verifyAppliedState(
  binding: ManagedEndpointBinding,
  action: Exclude<EndpointLinkAction, 'delete'>,
  suspendedPath: string,
): Promise<void> {
  if (action === 'suspend') {
    await verifySuspendedState({ ...binding, suspendedAt: new Date(0).toISOString(), suspendedPath }, suspendedPath)
    return
  }
  await verifyConnectedState(binding, suspendedPath)
}

/**
 * 应用经过确认的统一接入端软链计划，并在任一步失败时逆序恢复全部路径。
 * @param context manifest 存储上下文。
 * @param inputPlan 经过用户确认的软链操作计划。
 * @param consent 与计划 hash 对应的用户授权。
 * @returns 执行回执。
 */
export async function applyEndpointLinkPlan(
  context: EndpointLinkManagerContext,
  inputPlan: EndpointLinkPlan,
  consent: UserConsent,
): Promise<EndpointLinkReceipt> {
  const plan = endpointLinkPlanSchema.parse(inputPlan)
  const { hash: _hash, ...unsigned } = plan
  if (stableHash(unsigned) !== plan.hash || consent.planHash !== plan.hash) {
    throw new Error('接入端软链计划或用户授权已经失效。')
  }

  const manifest = await context.manifestStore.read()
  if (!manifest || manifest.revision !== plan.manifestRevision) {
    throw new Error('Skills manifest 已经变化，请重新操作。')
  }
  const rawBinding = manifest.endpointBindings.find((entry) => entry.platform === plan.platform)
  if (!rawBinding || rawBinding.path !== plan.path || rawBinding.target !== plan.target) {
    throw new Error('接入端绑定已经变化，请重新操作。')
  }
  const binding = hydrateEndpointBinding(rawBinding, context.originalRootBackups)
  assertBindingScope(context, binding)
  if (stableHash(binding.originalRootBackup ?? null) !== stableHash(plan.originalRootBackup ?? null)) {
    throw new Error('接入端原目录备份关系已经变化，请重新操作。')
  }
  if ((await createDetectionFingerprint(binding, plan.suspendedPath)) !== plan.detectionFingerprint) {
    throw new Error('接入端软链状态已经变化，请重新操作。')
  }
  const expectedOperations = await resolveMoveOperations(binding, plan.action, plan.suspendedPath)
  if (stableHash(expectedOperations) !== stableHash(plan.operations)) {
    throw new Error('接入端软链操作已经变化，请重新操作。')
  }

  const appliedAt = new Date().toISOString()
  if (plan.action !== 'delete' && !expectedOperations.length) {
    return {
      id: randomUUID(),
      planHash: plan.hash,
      platform: plan.platform,
      source: plan.source,
      name: plan.name,
      action: plan.action,
      status: 'skipped',
      appliedAt,
      manifestRevision: manifest.revision,
      path: plan.path,
      target: plan.target,
      suspendedPath: plan.suspendedPath,
      ...(binding.originalRootBackup ? { originalRootBackup: binding.originalRootBackup } : {}),
    }
  }

  let movesApplied = false
  let removedLinkTarget: string | undefined
  try {
    await executeReversibleEndpointMoves(expectedOperations, binding.target)
    movesApplied = true

    if (plan.action === 'delete') {
      await verifyManagedLink(plan.suspendedPath, binding.target)
      removedLinkTarget = await readlink(plan.suspendedPath)
      await unlink(plan.suspendedPath)
      await verifyDeletedState(binding, plan.suspendedPath)
      const saved = await context.manifestStore.write({
        ...manifest,
        endpointBindings: manifest.endpointBindings.filter((entry) => entry.platform !== binding.platform),
      }, manifest.revision)
      return {
        id: randomUUID(),
        planHash: plan.hash,
        platform: plan.platform,
        source: plan.source,
        name: plan.name,
        action: plan.action,
        status: 'applied',
        appliedAt,
        manifestRevision: saved.revision,
        path: plan.path,
        target: plan.target,
        suspendedPath: plan.suspendedPath,
        ...(binding.originalRootBackup ? { originalRootBackup: binding.originalRootBackup } : {}),
      }
    }

    await verifyAppliedState(binding, plan.action, plan.suspendedPath)
    const nextBinding = createNextBinding(binding, plan.action, plan.suspendedPath, appliedAt)
    const saved = await context.manifestStore.write({
      ...manifest,
      endpointBindings: manifest.endpointBindings.map((entry) => (entry.platform === plan.platform ? nextBinding : entry)),
    }, manifest.revision)
    return {
      id: randomUUID(),
      planHash: plan.hash,
      platform: plan.platform,
      source: plan.source,
      name: plan.name,
      action: plan.action,
      status: 'applied',
      appliedAt,
      manifestRevision: saved.revision,
      path: plan.path,
      target: plan.target,
      suspendedPath: plan.suspendedPath,
      ...(binding.originalRootBackup ? { originalRootBackup: binding.originalRootBackup } : {}),
    }
  } catch (error) {
    const rollbackErrors: unknown[] = []
    if (removedLinkTarget) {
      try {
        await assertPathMissing(plan.suspendedPath, `软链删除回滚路径已被占用：${plan.suspendedPath}`)
        await mkdir(dirname(plan.suspendedPath), { recursive: true, mode: 0o700 })
        await symlink(removedLinkTarget, plan.suspendedPath, managedDirectoryLinkType())
        await verifyManagedLink(plan.suspendedPath, binding.target)
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
      }
    }
    if (movesApplied) {
      try {
        await rollbackReversibleEndpointMoves(expectedOperations, binding.target)
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
      }
    }
    if (rollbackErrors.length) {
      throw new AggregateError([error, ...rollbackErrors], `接入端软链操作失败且自动恢复失败：${binding.platform}`)
    }
    throw error
  }
}
