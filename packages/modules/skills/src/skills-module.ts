import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  createActionPlan,
  SettingsStore,
  stableHash,
  type ActionPlan,
  type ActionReceipt,
  type AskXModule,
  type DetectionReport,
  type ModuleContext,
  type RollbackResult,
  type UserConsent,
} from '@askx/core'
import { withFileLock } from '@askx/core/file-lock'
import {
  expandUserPlatformPath,
  UserPlatformsConflictError,
  UserPlatformsStore,
  type UserPlatformConfig,
} from '@askx/platform-adapters/user-platforms-store'
import {
  applySystemSkillRepairPlan,
  createSystemSkillRepairPlan,
  inspectSystemSkillManager,
  type SystemSkillRepairPlan,
  type SystemSkillRepairReceipt,
} from './builtin-skill-manager.js'
import {
  applyCanonicalSourceMutationPlan,
  createCanonicalSourceMutationPlan,
  listCanonicalSkillsBackups,
  suggestCanonicalBackupLabel,
  type CanonicalSkillsBackup,
  type CanonicalSourceAction,
  type CanonicalSourceMutationPlan,
  type CanonicalSourceMutationReceipt,
  type ClearModule,
} from './canonical-source-manager.js'
import { applyEndpointLinkPlan, createEndpointLinkPlan } from './endpoint-link-manager.js'
import {
  applyLocalSkillMigrationPlan,
  createLocalSkillMigrationPlan,
  type LocalSkillMigrationPlan,
  type LocalSkillMigrationReceipt,
} from './local-skill-manager.js'
import { SkillsManifestStore, type LegacyUserPlatformSeed } from './manifest-store.js'
import {
  applyPlatformMutationPlan,
  planImportPlatforms,
  planRemovePlatform,
  planUpsertPlatform,
  type ImportUserPlatformEntry,
  type PlatformMutationPlan,
  type PlatformMutationReceipt,
  type UpsertUserPlatformInput,
} from './platform-config-manager.js'
import { detectSkillPlatforms, scanSkills } from './scanner.js'
import { applySkillCopyBatchPlan, createSkillCopyBatchPlan } from './skill-copy-manager.js'
import { applySkillFileUpdatePlan, createSkillFileUpdatePlan, inspectManagedSkillDetail, readManagedSkillFile } from './skill-file-manager.js'
import {
  applySkillManagementBatchPlan,
  applySkillManagementPlan,
  createSkillManagementBatchPlan,
  createSkillManagementPlan,
  inspectSkillManagementOverview,
  type SkillManagementAction,
  type SkillManagementBatchPlan,
  type SkillManagementBatchReceipt,
  type SkillManagementBatchSelection,
  type SkillManagementPlan,
  type SkillManagementReceipt,
} from './skill-management-manager.js'
import { SkillManagerRegistryStore, type SkillStatsReport, type SkillUsagePlan, type SkillUsageReceipt } from './skill-manager-registry.js'
import type {
  EndpointBindingResult,
  EndpointLinkAction,
  EndpointLinkPlan,
  EndpointLinkReceipt,
  ManagedEndpointBinding,
  ManagedPlatformHealth,
  ManagedSkillDetail,
  ManagedSkillFile,
  SkillBackupMove,
  SkillCopyBatchPlan,
  SkillCopyBatchReceipt,
  SkillCopySelection,
  SkillDecision,
  SkillFileUpdatePlan,
  SkillFileUpdateReceipt,
  SkillManagementChoice,
  SkillPlatformId,
  SkillPlatformStatus,
  SkillsBatchMode,
  SkillsBatchPlan,
  SkillsBatchReceipt,
  SkillsBootstrap,
  SkillsConfigurationStrategy,
  SkillsManifest,
  SkillsRollbackPlan,
  SkillsScanReport,
} from './skill-types.js'
import {
  applySkillsBatchPlan,
  applySkillsRollbackPlan,
  createSkillsRollbackPlan,
  listSkillsReceipts,
  rollbackSkillsReceipt,
} from './skills-executor.js'
import { createSkillsBatchPlan } from './skills-planner.js'
import { inspectManagedEndpointBinding, inspectManagedSkill } from './skills-verifier.js'

/** 最近一次接入端绑定结果及发生时间。 */
interface LatestEndpointAttempt {
  /** 接入端执行结果。 */
  result: EndpointBindingResult
  /** 批次完成时间。 */
  attemptedAt: string
}

/** 创建接管计划的输入。 */
export interface SkillsPlanRequest {
  /** 用户选择的平台标识列表。 */
  platforms: SkillPlatformId[]
  /** 页面基于的扫描指纹。 */
  detectionFingerprint: string
  /** 当前共享设置 revision。 */
  settingsRevision: number
  /** 用户的全部决策。 */
  decisions: SkillDecision[]
  /** 用户明确选择的版本管理动作；未传时全部保持原状。 */
  managementChoices?: SkillManagementChoice[] | undefined
  /** connect 接入平台根目录，sync 只更新统一源。 */
  mode?: SkillsBatchMode | undefined
  /** 本批次如何更新已有扫描与绑定配置。 */
  configurationStrategy?: SkillsConfigurationStrategy | undefined
  /** 用户明确选择建立根目录软链的平台。 */
  linkPlatforms?: SkillPlatformId[] | undefined
  /** 用户明确授权接管外部软链的平台。 */
  takeoverPlatforms?: SkillPlatformId[] | undefined
}

/** 已注册平台目录查询结果。 */
export interface RegisteredPlatformsSnapshot {
  /** 用户自定义平台配置文件 revision。 */
  revision: number
  /** 合并内置与用户平台后的完整状态列表。 */
  platforms: SkillPlatformStatus[]
}

/**
 * 从事务回执中提取每个接入端最近一次接入结果。
 * @param receipts 已按时间倒序排列的事务回执。
 * @returns 平台标识到最近一次接入尝试的映射。
 */
function collectLatestEndpointAttempts(receipts: SkillsBatchReceipt[]): Map<SkillPlatformId, LatestEndpointAttempt> {
  const attempts = new Map<SkillPlatformId, LatestEndpointAttempt>()
  for (const receipt of receipts) {
    for (const result of receipt.endpointResults) {
      if (!attempts.has(result.platform)) attempts.set(result.platform, { result, attemptedAt: receipt.appliedAt })
    }
  }
  return attempts
}

/**
 * 从历史回执中恢复旧 manifest 未保存的接入端原目录备份关系。
 * @param receipts 已按时间倒序排列的事务回执。
 * @returns 平台标识到最近有效原目录备份的映射。
 */
function collectOriginalRootBackups(receipts: SkillsBatchReceipt[]): Map<SkillPlatformId, SkillBackupMove> {
  const backups = new Map<SkillPlatformId, SkillBackupMove>()
  for (const receipt of receipts) {
    for (const result of receipt.endpointResults) {
      if (result.status === 'applied' && result.backup && !backups.has(result.platform)) {
        backups.set(result.platform, result.backup)
      }
    }
  }
  return backups
}

/**
 * 为旧 manifest 中的接入端绑定补回同路径的历史原目录备份关系。
 * @param bindings manifest 保存的接入端绑定。
 * @param backups 从历史回执恢复出的原目录备份。
 * @returns 可用于校验和展示的完整绑定。
 */
function hydrateEndpointBindings(
  bindings: ManagedEndpointBinding[],
  backups: ReadonlyMap<SkillPlatformId, SkillBackupMove>,
): ManagedEndpointBinding[] {
  return bindings.map((binding) => {
    if (binding.originalRootBackup) return binding
    const recovered = backups.get(binding.platform)
    if (!recovered || recovered.originalPath !== binding.path) return binding
    return { ...binding, originalRootBackup: recovered }
  })
}

/**
 * 将遗留 v2/v3 manifest 提取的自定义平台种子合并进用户平台配置列表。
 * @param existing 已持久化的用户平台配置。
 * @param seeds 从旧 manifest 提取出的待迁移种子。
 * @param homeDir 用户主目录。
 * @param now 当前 ISO 时间戳。
 * @returns 待保存列表及是否存在新增项。
 */
function mergeLegacySeeds(
  existing: UserPlatformConfig[],
  seeds: LegacyUserPlatformSeed[],
  homeDir: string,
  now: string,
): { next: UserPlatformConfig[]; changed: boolean } {
  const next = [...existing]
  const usedIds = new Set(existing.map((entry) => entry.id))
  const usedPaths = new Set(existing.map((entry) => resolve(expandUserPlatformPath(entry.skillsDir, homeDir))))
  let changed = false

  for (const seed of seeds) {
    const resolvedPath = resolve(seed.skillsDir)
    if (usedIds.has(seed.id) || usedPaths.has(resolvedPath)) continue
    usedIds.add(seed.id)
    usedPaths.add(resolvedPath)
    next.push({
      id: seed.id,
      name: seed.name,
      skillsDir: seed.skillsDir,
      layout: 'auto-root-or-children',
      updatedAt: now,
    })
    changed = true
  }

  return {
    next: next.sort((left, right) => left.id.localeCompare(right.id)),
    changed,
  }
}

/** Skills 生命周期共享服务。 */
export class SkillsManager {
  /** manifest 存储。 */
  readonly manifestStore: SkillsManifestStore
  /** Skill Manager registry 存储。 */
  readonly registryStore: SkillManagerRegistryStore
  /** 用户自定义及内置覆盖平台配置存储。 */
  readonly userPlatformsStore: UserPlatformsStore
  /** Skills 事务互斥锁路径，确保所有写操作串行执行。 */
  readonly #txLockPath: string
  /** 共享设置存储。 */
  readonly #settingsStore: SettingsStore

  /**
   * 创建 Skills 管理服务。
   * @param context 用户与 AskX 数据目录。
   */
  constructor(readonly context: ModuleContext) {
    this.manifestStore = new SkillsManifestStore(context.dataDir)
    this.registryStore = new SkillManagerRegistryStore(context.dataDir)
    this.userPlatformsStore = new UserPlatformsStore(context.dataDir)
    this.#txLockPath = join(context.dataDir, 'skills.tx.lock')
    this.#settingsStore = new SettingsStore(context.dataDir)
  }

  /** 为所有 Skills 写事务获取目录级互斥锁，防止并发交错破坏统一源与软链。 */
  async #withTransactionLock<T>(task: () => Promise<T>): Promise<T> {
    await mkdir(this.context.dataDir, { recursive: true, mode: 0o700 })
    return withFileLock(this.#txLockPath, task, {
      timeoutMessage: '当前有另一项 Skills 变更正在执行，请稍后重试。',
    })
  }

  /** 读取 manifest，并把旧版 v2/v3 manifest 中的自定义来源幂等同步到 platforms.json。 */
  async #readManifestWithSync(): Promise<SkillsManifest | null> {
    const { manifest, legacyUserPlatforms } = await this.manifestStore.readWithMigrationInfo()
    if (!legacyUserPlatforms.length) return manifest

    const now = new Date().toISOString()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const userFile = await this.userPlatformsStore.read()
      const merged = mergeLegacySeeds(userFile.platforms, legacyUserPlatforms, this.context.homeDir, now)
      if (!merged.changed) break
      try {
        await this.userPlatformsStore.write(merged.next, userFile.revision)
        break
      } catch (error) {
        if (error instanceof UserPlatformsConflictError && attempt === 0) continue
        throw error
      }
    }
    return manifest
  }

  /** 当删除自定义用户平台后，同步清理 manifest 与共享设置中的残留平台 ID。 */
  async #pruneRemovedPlatformsFromState(removedIds: ReadonlySet<SkillPlatformId>): Promise<void> {
    if (!removedIds.size) return
    const manifest = await this.manifestStore.read()
    if (manifest) {
      const nextEnabled = manifest.enabledPlatforms.filter((id) => !removedIds.has(id))
      const nextLastScanPlatforms = manifest.lastScan.platforms.filter((id) => !removedIds.has(id))
      if (
        nextEnabled.length !== manifest.enabledPlatforms.length
        || nextLastScanPlatforms.length !== manifest.lastScan.platforms.length
      ) {
        await this.manifestStore.write({
          ...manifest,
          enabledPlatforms: nextEnabled,
          lastScan: {
            ...manifest.lastScan,
            platforms: nextLastScanPlatforms,
          },
        }, manifest.revision)
      }
    }

    const settings = await this.#settingsStore.read()
    const nextSettingsPlatforms = settings.skills.platforms.filter((id) => !removedIds.has(id))
    if (nextSettingsPlatforms.length !== settings.skills.platforms.length) {
      await this.#settingsStore.update(
        { skills: { platforms: nextSettingsPlatforms } },
        { source: 'system', expectedRevision: settings.revision },
      )
    }
  }

  /** 构造平台配置管理器上下文。 */
  #platformConfigContext() {
    return {
      homeDir: this.context.homeDir,
      dataDir: this.context.dataDir,
      manifestStore: this.manifestStore,
      userPlatformsStore: this.userPlatformsStore,
    }
  }

  /** 读取首次页面所需的只读状态。 */
  async bootstrap(): Promise<SkillsBootstrap> {
    const manifest = await this.#readManifestWithSync()
    const [userFile, platforms, receipts, systemInspection] = await Promise.all([
      this.userPlatformsStore.read(),
      detectSkillPlatforms(this.context.homeDir, this.context.dataDir),
      listSkillsReceipts(this.context.dataDir),
      inspectSystemSkillManager(this.context.dataDir),
    ])

    const managedSkills = manifest?.skills ?? []
    const originalRootBackups = collectOriginalRootBackups(receipts)
    const endpointBindings = hydrateEndpointBindings(manifest?.endpointBindings ?? [], originalRootBackups)
    const attempts = collectLatestEndpointAttempts(receipts)
    const bindingByPlatform = new Map(endpointBindings.map((binding) => [binding.platform, binding]))
    const platformHealth: ManagedPlatformHealth[] = []

    for (const platform of platforms) {
      const binding = bindingByPlatform.get(platform.id)
      const attempt = attempts.get(platform.id)
      if (binding) {
        const health = await inspectManagedEndpointBinding(binding)
        platformHealth.push({
          ...health,
          ...(attempt ? { lastAttemptAt: attempt.attemptedAt } : {}),
          ...(health.connected || !attempt?.result.warnings.length
            ? {}
            : { issues: [...health.issues, ...attempt.result.warnings] }),
        })
        continue
      }
      if (attempt?.result.status === 'failed') {
        platformHealth.push({
          platform: platform.id,
          source: platform.source,
          name: platform.name,
          status: 'failed',
          connected: false,
          issues: [...attempt.result.warnings],
          lastAttemptAt: attempt.attemptedAt,
        })
        continue
      }
      platformHealth.push({
        platform: platform.id,
        source: platform.source,
        name: platform.name,
        status: 'pending',
        connected: false,
        issues: [],
      })
    }

    // 保留仍存在物理软链但用户尚未重新登记到 platforms.json 的历史绑定健康状态。
    for (const binding of endpointBindings) {
      if (platforms.some((platform) => platform.id === binding.platform)) continue
      const health = await inspectManagedEndpointBinding(binding)
      const attempt = attempts.get(binding.platform)
      platformHealth.push({
        ...health,
        ...(attempt ? { lastAttemptAt: attempt.attemptedAt } : {}),
        ...(health.connected || !attempt?.result.warnings.length
          ? {}
          : { issues: [...health.issues, ...attempt.result.warnings] }),
      })
    }

    const enabledPlatforms = manifest?.enabledPlatforms ?? manifest?.lastScan.platforms ?? []
    return {
      initialized: Boolean(manifest?.initializedAt && !manifest.migrationRequired),
      manifestRevision: manifest?.revision ?? 0,
      userPlatformsRevision: userFile.revision,
      canonicalSkillsDir: join(this.context.dataDir, 'skills'),
      localSkillsDir: join(this.context.dataDir, 'local-skills'),
      systemSkillHealth: systemInspection.health,
      enabledPlatforms,
      platforms,
      managedSkills,
      localSkills: manifest?.localSkills ?? [],
      managedHealth: await Promise.all(managedSkills.map(inspectManagedSkill)),
      endpointBindings,
      platformHealth,
    }
  }

  /**
   * 列出当前设备上全部内置与用户自定义 Agent 平台及其只读探测状态。
   * @returns 平台配置 revision 与实时检测状态列表。
   */
  async listPlatforms(): Promise<RegisteredPlatformsSnapshot> {
    await this.#readManifestWithSync()
    const [userFile, platforms] = await Promise.all([
      this.userPlatformsStore.read(),
      detectSkillPlatforms(this.context.homeDir, this.context.dataDir),
    ])
    return { revision: userFile.revision, platforms }
  }

  /**
   * 为新增、编辑用户平台或覆盖内置平台路径生成确认计划。
   * @param input 平台名称、路径与布局配置。
   * @returns 带稳定指纹的平台变更计划。
   */
  async planUpsertPlatform(input: UpsertUserPlatformInput): Promise<PlatformMutationPlan> {
    await this.#readManifestWithSync()
    return planUpsertPlatform(this.#platformConfigContext(), input)
  }

  /**
   * 为删除用户自定义平台或还原内置平台默认路径生成确认计划。
   * @param platformId 目标平台标识。
   * @returns 带稳定指纹的平台移除或重置计划。
   */
  async planRemovePlatform(platformId: SkillPlatformId): Promise<PlatformMutationPlan> {
    await this.#readManifestWithSync()
    return planRemovePlatform(this.#platformConfigContext(), platformId)
  }

  /**
   * 为批量导入自定义平台列表生成统一确认计划。
   * @param entries 待导入的平台配置列表。
   * @returns 带稳定指纹的批量导入计划。
   */
  async planImportPlatforms(entries: ImportUserPlatformEntry[]): Promise<PlatformMutationPlan> {
    await this.#readManifestWithSync()
    return planImportPlatforms(this.#platformConfigContext(), entries)
  }

  /**
   * 应用经过用户授权的平台配置变更计划。
   * @param plan 平台变更计划。
   * @param consent 与计划指纹对应的用户授权。
   * @returns 平台变更执行回执。
   */
  applyPlatformMutation(plan: PlatformMutationPlan, consent: UserConsent): Promise<PlatformMutationReceipt> {
    return this.#withTransactionLock(async () => {
      const receipt = await applyPlatformMutationPlan(this.#platformConfigContext(), plan, consent)
      if (receipt.action === 'remove') {
        const removedIds = new Set(receipt.changes.filter((change) => change.kind === 'user-remove').map((change) => change.id))
        await this.#pruneRemovedPlatformsFromState(removedIds)
      }
      return receipt
    })
  }

  /**
   * 扫描指定已注册平台与 AskX 统一源；未传入平台列表时扫描全部已注册 Agent 平台。
   * @param platforms 可选的目标平台标识列表。
   * @returns 只读扫描报告。
   */
  async scan(platforms?: SkillPlatformId[]): Promise<SkillsScanReport> {
    await this.#readManifestWithSync()
    return scanSkills(this.context.homeDir, this.context.dataDir, platforms)
  }

  /**
   * 基于最新扫描结果生成接管与根目录软链批量计划。
   * @param request 平台选择、扫描指纹、revision 与用户决策。
   * @returns 签名后的批量执行计划。
   */
  async planOnboarding(request: SkillsPlanRequest): Promise<SkillsBatchPlan> {
    const report = await this.scan(request.platforms)
    if (report.fingerprint !== request.detectionFingerprint) throw new Error('本地 Skill 已经变化，请重新扫描。')
    const [manifest, registry, linkPlatformStatuses] = await Promise.all([
      this.#readManifestWithSync(),
      this.registryStore.read(),
      detectSkillPlatforms(this.context.homeDir, this.context.dataDir),
    ])
    return createSkillsBatchPlan({
      report,
      settingsRevision: request.settingsRevision,
      manifestRevision: manifest?.revision ?? 0,
      registryRevision: registry?.revision ?? 0,
      mode: request.mode ?? 'connect',
      configurationStrategy: request.configurationStrategy ?? (request.mode === 'sync' ? 'preserve' : 'replace'),
      ...(request.linkPlatforms ? { linkPlatforms: request.linkPlatforms } : {}),
      ...(request.takeoverPlatforms ? { takeoverPlatforms: request.takeoverPlatforms } : {}),
      linkPlatformStatuses,
      endpointBindings: manifest?.endpointBindings ?? [],
      decisions: request.decisions,
      ...(request.managementChoices ? { managementChoices: request.managementChoices } : {}),
      dataDir: this.context.dataDir,
    })
  }

  /**
   * 读取本机 Skill 版本、usage 与同步状态统计。
   * @returns 完整统计与三方覆盖检查报告。
   */
  async stats(): Promise<SkillStatsReport> {
    const management = await inspectSkillManagementOverview(this.manifestStore, this.registryStore)
    const manifest = await this.manifestStore.read()
    const availableSkillIds = new Set([
      ...(manifest?.skills ?? []).filter((record) => record.kind !== 'system').flatMap((record) => record.manager?.skillId ?? []),
      ...(manifest?.localSkills ?? []).flatMap((record) => record.manager?.skillId ?? []),
    ])
    return this.registryStore.stats(management, availableSkillIds)
  }

  /** 为统计页中的单 Skill 纳入或移除版本管理生成确认计划。 */
  planSkillManagement(recordId: string, action: SkillManagementAction): Promise<SkillManagementPlan> {
    return createSkillManagementPlan(this.manifestStore, recordId, action)
  }

  /** 应用一次经过确认的单 Skill 版本管理计划。 */
  applySkillManagement(plan: SkillManagementPlan, consent: UserConsent): Promise<SkillManagementReceipt> {
    return this.#withTransactionLock(() => applySkillManagementPlan(this.manifestStore, plan, consent))
  }

  /** 为统计页中保存的全部管理草稿生成批量计划。 */
  planSkillManagementBatch(selections: SkillManagementBatchSelection[]): Promise<SkillManagementBatchPlan> {
    return createSkillManagementBatchPlan(this.manifestStore, selections)
  }

  /** 应用一次经过确认的 Skill 批量管理计划。 */
  applySkillManagementBatch(plan: SkillManagementBatchPlan, consent: UserConsent): Promise<SkillManagementBatchReceipt> {
    return this.#withTransactionLock(() => applySkillManagementBatchPlan(this.manifestStore, plan, consent))
  }

  /** 为一次显式 usage 记录生成确认计划。 */
  planUsage(nameOrId: string): Promise<SkillUsagePlan> {
    return this.registryStore.planUsage(nameOrId)
  }

  /** 应用一次经过用户确认的 usage 记录。 */
  applyUsage(plan: SkillUsagePlan, consent: UserConsent): Promise<SkillUsageReceipt> {
    return this.#withTransactionLock(() => this.registryStore.applyUsage(plan, consent))
  }

  /** 为缺失、损坏或过期的默认 Skill Manager 生成修复计划。 */
  planSystemSkillRepair(): Promise<SystemSkillRepairPlan> {
    return createSystemSkillRepairPlan(this.manifestStore)
  }

  /** 应用一次经过用户确认的默认 Skill Manager 修复。 */
  applySystemSkillRepair(plan: SystemSkillRepairPlan, consent: UserConsent): Promise<SystemSkillRepairReceipt> {
    return this.#withTransactionLock(() => applySystemSkillRepairPlan(this.manifestStore, plan, consent))
  }

  /** 为 Skill 在共享与本地范围之间迁移生成计划。 */
  planLocalSkillMigration(skillId: string, targetScope: 'shared' | 'local' = 'shared'): Promise<LocalSkillMigrationPlan> {
    return createLocalSkillMigrationPlan(this.manifestStore, skillId, targetScope)
  }

  /** 应用一次经过确认的 Skill 范围迁移。 */
  applyLocalSkillMigration(plan: LocalSkillMigrationPlan, consent: UserConsent): Promise<LocalSkillMigrationReceipt> {
    return this.#withTransactionLock(() => applyLocalSkillMigrationPlan(this.manifestStore, plan, consent))
  }

  /**
   * 应用一次经过确认的批量计划，并在 settingsRevision 匹配时自动同步共享设置中的启用平台记忆。
   * @param plan 完整批量计划。
   * @param settingsRevision 当前共享设置 revision。
   * @param consent 与计划 hash 对应的用户授权。
   * @returns 批次回执。
   */
  async applyOnboarding(plan: SkillsBatchPlan, settingsRevision: number, consent: UserConsent): Promise<SkillsBatchReceipt> {
    if (consent.planHash !== plan.hash) throw new Error('用户授权与当前 Skills 计划不匹配。')
    return this.#withTransactionLock(async () => {
      await this.#readManifestWithSync()
      const receipt = await applySkillsBatchPlan({
        plan,
        settingsRevision,
        homeDir: this.context.homeDir,
        dataDir: this.context.dataDir,
        manifestStore: this.manifestStore,
      })
      const savedManifest = await this.manifestStore.read()
      const currentSettings = await this.#settingsStore.read()
      if (
        savedManifest
        && currentSettings.revision === settingsRevision
        && stableHash(currentSettings.skills.platforms) !== stableHash(savedManifest.enabledPlatforms)
      ) {
        await this.#settingsStore.update(
          { skills: { platforms: savedManifest.enabledPlatforms } },
          { source: 'system', expectedRevision: currentSettings.revision },
        )
      }
      return receipt
    })
  }

  /**
   * 为统一接入端软链生成暂停、恢复或移除计划。
   * @param platform 目标平台标识（内置或用户自定义）。
   * @param action 暂停、恢复或移除绑定操作。
   * @returns 带稳定指纹的接入端软链计划。
   */
  async planEndpointLink(platform: SkillPlatformId, action: EndpointLinkAction): Promise<EndpointLinkPlan> {
    await this.#readManifestWithSync()
    const originalRootBackups = collectOriginalRootBackups(await listSkillsReceipts(this.context.dataDir))
    return createEndpointLinkPlan({ manifestStore: this.manifestStore, originalRootBackups }, platform, action)
  }

  /**
   * 应用经过用户授权的统一接入端软链计划。
   * @param plan 接入端软链计划。
   * @param consent 与计划指纹对应的用户授权。
   * @returns 接入端软链操作回执。
   */
  applyEndpointLink(plan: EndpointLinkPlan, consent: UserConsent): Promise<EndpointLinkReceipt> {
    return this.#withTransactionLock(async () => {
      await this.#readManifestWithSync()
      const originalRootBackups = collectOriginalRootBackups(await listSkillsReceipts(this.context.dataDir))
      return applyEndpointLinkPlan({ manifestStore: this.manifestStore, originalRootBackups }, plan, consent)
    })
  }

  /**
   * 读取一个受管 Skill 的元数据和目录结构。
   * @param skillId 受管 Skill 标识。
   * @returns 受管 Skill 详情与只读目录树。
   */
  inspectSkill(skillId: string): Promise<ManagedSkillDetail> {
    return inspectManagedSkillDetail({ manifestStore: this.manifestStore }, skillId)
  }

  /**
   * 读取受管 Skill 中的 UTF-8 文本文件。
   * @param skillId 受管 Skill 标识。
   * @param path 相对于 Skill 根目录的文件路径。
   * @returns 文件文本与是否允许在线编辑标记。
   */
  readSkillFile(skillId: string, path: string): Promise<ManagedSkillFile> {
    return readManagedSkillFile({ manifestStore: this.manifestStore }, skillId, path)
  }

  /**
   * 为受管 Skill 文件更新生成确认计划（系统保留 Skill 会被拒绝）。
   * @param skillId 受管 Skill 标识。
   * @param path 相对于 Skill 根目录的文件路径。
   * @param nextContent 下一份 UTF-8 文本。
   * @param previousContentHash 页面读取时的文件指纹。
   * @returns 文件更新计划。
   */
  planSkillFileUpdate(skillId: string, path: string, nextContent: string, previousContentHash: string): Promise<SkillFileUpdatePlan> {
    return createSkillFileUpdatePlan({ manifestStore: this.manifestStore }, skillId, path, nextContent, previousContentHash)
  }

  /**
   * 应用经过确认的受管 Skill 文件更新。
   * @param plan 文件更新计划。
   * @param consent 与计划 hash 对应的用户授权。
   * @returns 更新回执。
   */
  applySkillFileUpdate(plan: SkillFileUpdatePlan, consent: UserConsent): Promise<SkillFileUpdateReceipt> {
    return this.#withTransactionLock(() => applySkillFileUpdatePlan({ manifestStore: this.manifestStore }, plan, consent))
  }

  /**
   * 为多个统一源 Skill 和目标组合生成批量同步确认计划。
   * @param selections Skill 与目标组合及冲突策略。
   * @returns 批量复制计划。
   */
  planSkillCopyBatch(selections: SkillCopySelection[]): Promise<SkillCopyBatchPlan> {
    return createSkillCopyBatchPlan({ homeDir: this.context.homeDir, manifestStore: this.manifestStore }, selections)
  }

  /**
   * 应用经过确认的批量同步计划。
   * @param plan 批量同步计划。
   * @param consent 与批量计划 hash 对应的用户授权。
   * @returns 批量复制回执。
   */
  applySkillCopyBatch(plan: SkillCopyBatchPlan, consent: UserConsent): Promise<SkillCopyBatchReceipt> {
    return this.#withTransactionLock(() => applySkillCopyBatchPlan({ homeDir: this.context.homeDir, manifestStore: this.manifestStore }, plan, consent))
  }

  /** 列出统一 Skill 来源的用户可管理备份。 */
  canonicalBackups(): Promise<CanonicalSkillsBackup[]> {
    return listCanonicalSkillsBackups({ manifestStore: this.manifestStore })
  }

  /**
   * 为统一源清空、备份恢复或永久删除生成确认计划。
   * @param action 二次操作类型。
   * @param backupVersion 要恢复或永久删除的备份版本。
   * @param clearModules 清空操作选择的基础模块。
   * @param createBackup 是否在清空前创建长期备份。
   * @param backupLabel 用户设置的备份名称。
   * @returns 统一源操作计划。
   */
  planCanonicalSource(
    action: CanonicalSourceAction,
    backupVersion?: string,
    clearModules?: ClearModule[],
    createBackup = true,
    backupLabel?: string,
  ): Promise<CanonicalSourceMutationPlan> {
    return createCanonicalSourceMutationPlan(
      { manifestStore: this.manifestStore },
      action,
      backupVersion,
      new Date(),
      clearModules,
      createBackup,
      backupLabel,
    )
  }

  /** 获取清空表单默认使用的备份名称。 */
  suggestCanonicalBackupLabel(): Promise<string> {
    return suggestCanonicalBackupLabel({ manifestStore: this.manifestStore })
  }

  /**
   * 应用经过确认的统一源二次操作计划。
   * @param plan 已重新校验的完整计划。
   * @param consent 与计划 hash 对应的用户授权。
   * @returns 操作回执。
   */
  applyCanonicalSource(plan: CanonicalSourceMutationPlan, consent: UserConsent): Promise<CanonicalSourceMutationReceipt> {
    return this.#withTransactionLock(() => applyCanonicalSourceMutationPlan({ manifestStore: this.manifestStore }, plan, consent))
  }

  /** 列出已完成事务。 */
  history(): Promise<SkillsBatchReceipt[]> {
    return listSkillsReceipts(this.context.dataDir)
  }

  /** 为一个完整 Skills 批次生成回滚确认计划。 */
  planRollbackReceipt(receiptId: string): Promise<SkillsRollbackPlan> {
    return createSkillsRollbackPlan(this.context.dataDir, this.manifestStore, receiptId)
  }

  /** 应用经过确认的 Skills 批次回滚计划。 */
  applyRollbackReceipt(plan: SkillsRollbackPlan, consent: UserConsent): Promise<RollbackResult> {
    return this.#withTransactionLock(() => applySkillsRollbackPlan(this.context.dataDir, this.manifestStore, plan, consent))
  }

  /**
   * 回滚一个完整 Skills 批次。
   * @param receiptId 批次回执标识。
   * @returns Core 统一回滚结果。
   */
  rollbackReceipt(receiptId: string): Promise<RollbackResult> {
    return this.#withTransactionLock(() => rollbackSkillsReceipt(this.context.dataDir, this.manifestStore, receiptId))
  }
}

/** 兼容 Core 模块注册表的 Skills 模块入口。 */
export class SkillsModule implements AskXModule {
  /** 模块 ID。 */
  readonly id = 'skills'
  /** 模块名称。 */
  readonly name = 'Skills'

  /** 执行全注册 Agent 平台的只读检测。 */
  async detect(context: ModuleContext): Promise<DetectionReport<SkillsScanReport>> {
    const report = await scanSkills(context.homeDir, context.dataDir)
    const issues = report.groups.flatMap((group) => {
      if (group.status === 'conflict') return [{ code: 'SKILL_CONTENT_CONFLICT', message: `Skill ${group.name} 在不同平台内容不一致。` }]
      if (group.status === 'broken') return [{ code: 'BROKEN_SKILL_LINK', message: `Skill ${group.name} 包含失效软链。` }]
      if (group.status === 'invalid') return [{ code: 'INVALID_SKILL', message: `Skill ${group.name} 的 SKILL.md 无效。` }]
      return []
    })
    return {
      moduleId: this.id,
      status: issues.length ? 'warning' : 'ok',
      observedAt: report.scannedAt,
      fingerprint: report.fingerprint,
      issues,
      data: report,
    }
  }

  /** 为兼容模块契约生成不可直接执行的通用计划。 */
  async plan(action: string, input: unknown): Promise<ActionPlan> {
    return createActionPlan({ moduleId: this.id, action, detectionFingerprint: stableHash(input), input })
  }

  /** 写操作必须通过 SkillsManager 的强类型入口。 */
  async apply(_plan: ActionPlan, _consent: UserConsent): Promise<ActionReceipt> {
    throw new Error('请通过 SkillsManager 应用强类型 Skills 计划。')
  }

  /** 通用模块入口没有可回滚回执。 */
  async rollback(receipt: ActionReceipt): Promise<RollbackResult> {
    return { receiptId: receipt.id, rolledBack: false, restoredPaths: [], warnings: ['请使用 Skills 事务回执执行回滚。'] }
  }
}
