import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { stableHash } from '@askx/core'
import {
  skillDecisionSchema,
  skillsBatchPlanSchema,
  type ManagedEndpointBinding,
  type SkillBindEndpointOperation,
  type SkillDecision,
  type SkillManagementChoice,
  type SkillPlanOperation,
  type SkillPlanUnit,
  type SkillPlatformId,
  type SkillPlatformStatus,
  type SkillsBatchMode,
  type SkillsBatchPlan,
  type SkillsConfigurationStrategy,
  type SkillsScanReport,
} from './skill-types.js'

/** 计划输入。 */
export interface CreateSkillsPlanInput {
  /** 最新扫描报告。 */
  report: SkillsScanReport
  /** 当前共享设置版本。 */
  settingsRevision: number
  /** 当前 manifest 版本。 */
  manifestRevision: number
  /** 当前 registry 版本。 */
  registryRevision: number
  /** 批量计划模式。 */
  mode: SkillsBatchMode
  /** 本批次如何更新已有配置。 */
  configurationStrategy: SkillsConfigurationStrategy
  /** 用户明确选择接入软链的平台；为空时只同步统一源。 */
  linkPlatforms?: SkillPlatformId[]
  /** 用户明确授权接管外部软链的平台。 */
  takeoverPlatforms?: SkillPlatformId[]
  /** AskX 已注册的全部 Agent 平台状态（内置 + 用户自定义）。 */
  linkPlatformStatuses: SkillPlatformStatus[]
  /** manifest 中已有的接入端绑定，用于生成跳过、恢复或暂停动作。 */
  endpointBindings?: ManagedEndpointBinding[]
  /** 用户决策。 */
  decisions: SkillDecision[]
  /** 用户明确选择的版本管理动作。 */
  managementChoices?: SkillManagementChoice[]
  /** AskX 数据目录。 */
  dataDir: string
}

/**
 * 查找决策涉及的分组。
 * @param report 扫描报告。
 * @param decision 用户决策。
 * @returns 对应分组。
 */
function resolveDecisionGroup(report: SkillsScanReport, decision: SkillDecision) {
  if (decision.kind === 'keep') return report.groups.find((group) => group.id === decision.groupId)
  const locationId = decision.kind === 'archive' ? decision.locationIds[0] : decision.sourceLocationId
  return report.groups.find((group) => group.locations.some((location) => location.id === locationId))
}

/**
 * 将一个决策转为可解释的事务单元。
 * @param input 计划上下文。
 * @param decision 用户决策。
 * @returns 单个 Skill 事务单元。
 */
function createUnit(input: CreateSkillsPlanInput, decision: SkillDecision): SkillPlanUnit {
  const group = resolveDecisionGroup(input.report, decision)
  if (!group) throw new Error('决策引用了不存在的 Skill。')
  const locations = input.report.locations
  const location = (id: string) => {
    const resolved = locations.find((entry) => entry.id === id)
    if (!resolved) throw new Error(`无效的 Skill 位置：${id}`)
    return resolved
  }
  const operations: SkillPlanOperation[] = []
  const warnings: string[] = []
  const management = input.managementChoices?.find((choice) => choice.groupId === group.id)?.action ?? 'preserve'
  const source = decision.kind === 'keep' || decision.kind === 'archive'
    ? undefined
    : location(decision.sourceLocationId)
  const explicitScope = 'scope' in decision ? decision.scope : undefined
  const scope = source ? explicitScope ?? source.importScope ?? (source.managerMetadata?.localOnly ? 'local' : 'shared') : 'shared'
  if (management === 'initialize' && source?.managerState !== 'unmanaged') throw new Error(`Skill ${group.name} 不能重复初始化版本管理。`)
  if (management === 'migrate-bobo' && source?.managerState !== 'bobo-managed') throw new Error(`Skill ${group.name} 不存在可迁移的 bobo manager 身份。`)
  if (management === 'refresh' && source?.managerState !== 'metadata-stale') throw new Error(`Skill ${group.name} 没有需要刷新的版本元数据。`)
  if (management !== 'preserve' && !source) throw new Error(`Skill ${group.name} 没有可改造的统一来源。`)

  if (decision.kind === 'keep') operations.push({ kind: 'keep' })
  if (decision.kind === 'archive') {
    if (input.mode === 'sync') throw new Error('单平台同步不能归档或修改平台原目录。')
    for (const id of decision.locationIds) {
      const target = location(id)
      if (!group.locations.some((entry) => entry.id === target.id)) throw new Error(`Skill ${group.name} 的归档目标跨越了其他分组。`)
      if (target.platform === 'askx' || target.isRootSkill) {
        throw new Error(`单 Skill 根目录和 AskX 统一源不能按子目录归档或标记为平台备份：${target.path}`)
      }
      operations.push({ kind: 'archive', path: target.path })
    }
  }
  if (decision.kind === 'adopt' || decision.kind === 'merge') {
    const resolvedSource = location(decision.sourceLocationId)
    if (!resolvedSource.metadata.valid || !resolvedSource.contentHash || resolvedSource.broken) {
      throw new Error(`Skill ${resolvedSource.name} 无法作为接管来源。`)
    }
    if (decision.kind === 'merge' && group.status !== 'identical') throw new Error(`Skill ${group.name} 的内容不一致，不能合并。`)
    operations.push({
      kind: 'copy-canonical',
      sourcePath: resolvedSource.path,
      targetPath: join(input.dataDir, scope === 'local' ? 'local-skills' : 'skills', resolvedSource.name),
    })
  }
  if (decision.kind === 'replace') {
    const resolvedSource = location(decision.sourceLocationId)
    if (!resolvedSource.metadata.valid || !resolvedSource.contentHash || resolvedSource.broken) {
      throw new Error(`Skill ${resolvedSource.name} 无法作为覆盖来源。`)
    }
    if (decision.targetLocationIds.includes(resolvedSource.id)) throw new Error(`Skill ${group.name} 的统一源不能同时作为覆盖目标。`)
    for (const id of decision.targetLocationIds) {
      const target = location(id)
      if (!group.locations.some((entry) => entry.id === id)) throw new Error(`Skill ${group.name} 的覆盖目标跨越了其他分组。`)
      if (target.isRootSkill) throw new Error(`单 Skill 根目录只能作为统一版本来源，不能按子目录覆盖：${target.path}`)
    }
    operations.push({ kind: 'select-source', sourcePath: resolvedSource.path })
    if (input.mode === 'connect') {
      for (const id of decision.targetLocationIds) operations.push({ kind: 'replace', path: location(id).path })
    }
  }
  if (decision.kind === 'rename-and-adopt') {
    const resolvedSource = location(decision.sourceLocationId)
    if (!resolvedSource.metadata.valid || !resolvedSource.contentHash || resolvedSource.broken) {
      throw new Error(`Skill ${resolvedSource.name} 无法重命名接管。`)
    }
    if (input.report.locations.some((entry) => entry.name === decision.newName)) throw new Error(`Skill 名称已存在：${decision.newName}`)
    operations.push({ kind: 'write-renamed', name: decision.newName })
  }
  return { id: randomUUID(), skillName: group.name, decision, scope, management, operations, warnings }
}

/**
 * 校验决策完整覆盖扫描分组，且不会生成重复统一源。
 * @param report 最新扫描报告。
 * @param decisions 用户提交的全部决策。
 * @returns 决策对应的分组 ID。
 */
function validateDecisionSet(report: SkillsScanReport, decisions: SkillDecision[]): string[] {
  const decisionGroups = decisions.map((decision) => resolveDecisionGroup(report, decision))
  if (decisionGroups.some((group) => !group)) throw new Error('决策引用了不存在的 Skill。')
  const groupIds = decisionGroups.map((group) => group!.id)
  if (groupIds.length !== report.groups.length || new Set(groupIds).size !== report.groups.length) {
    throw new Error('每个扫描分组必须且只能提交一项决策。')
  }
  const canonicalNames = decisions.flatMap((decision) => {
    if (decision.kind === 'keep' || decision.kind === 'archive') return []
    if (decision.kind === 'rename-and-adopt') return [decision.newName]
    const source = report.locations.find((location) => location.id === decision.sourceLocationId)
    return source ? [source.name] : []
  })
  if (new Set(canonicalNames).size !== canonicalNames.length) throw new Error('批次中存在重复的统一源名称。')
  return groupIds
}

/**
 * 创建带稳定授权指纹的统一批量计划。
 * @param input 当前扫描、版本和用户决策。
 * @returns 可展示并授权的批量计划。
 */
export function createSkillsBatchPlan(input: CreateSkillsPlanInput): SkillsBatchPlan {
  const decisions = input.decisions.map((decision) => skillDecisionSchema.parse(decision))
  validateDecisionSet(input.report, decisions)
  const managementChoices = input.managementChoices ?? []
  if (new Set(managementChoices.map((choice) => choice.groupId)).size !== managementChoices.length) {
    throw new Error('同一个 Skill 不能重复提交版本管理选择。')
  }
  if (managementChoices.some((choice) => !input.report.groups.some((group) => group.id === choice.groupId))) {
    throw new Error('版本管理选择引用了不存在的 Skill。')
  }

  const canonicalRoot = join(input.dataDir, 'skills')
  const takeoverPlatforms = new Set(input.takeoverPlatforms ?? [])
  const linkPlatforms = input.mode === 'connect' ? [...new Set(input.linkPlatforms ?? input.report.platforms)] : []

  const selectedStatuses = linkPlatforms.map((platform) => {
    const status = input.linkPlatformStatuses.find((entry) => entry.id === platform)
    if (!status) throw new Error(`找不到软链接入平台：${platform}`)
    if (!status.linkSupported) throw new Error(`平台 ${status.name} 当前不支持建立软链。`)
    return status
  })

  const selectedOperations: SkillBindEndpointOperation[] = selectedStatuses.map((platform) => {
    const binding = input.endpointBindings?.find((entry) => entry.platform === platform.id)
    if (binding && !binding.suspendedAt) {
      return {
        kind: 'bind-endpoint',
        action: 'skip',
        platform: platform.id,
        source: platform.source,
        name: platform.name,
        path: platform.skillsDir,
        target: canonicalRoot,
      }
    }
    if (binding?.suspendedAt && platform.skillsPathKind !== 'symlink') {
      return {
        kind: 'bind-endpoint',
        action: 'resume',
        platform: platform.id,
        source: platform.source,
        name: platform.name,
        path: platform.skillsDir,
        target: canonicalRoot,
      }
    }
    if (platform.skillsPathKind === 'symlink' && platform.linkTarget) {
      const suspectedOwnerPlatform = input.linkPlatformStatuses.find((entry) => entry.id !== platform.id && entry.skillsDir === platform.linkTarget)?.id
      return {
        kind: 'bind-endpoint',
        action: takeoverPlatforms.has(platform.id) ? 'takeover' : 'keep-external',
        platform: platform.id,
        source: platform.source,
        name: platform.name,
        path: platform.skillsDir,
        target: canonicalRoot,
        externalLinkTarget: platform.linkTarget,
        ...(suspectedOwnerPlatform ? { suspectedOwnerPlatform } : {}),
      }
    }
    return {
      kind: 'bind-endpoint',
      action: 'bind',
      platform: platform.id,
      source: platform.source,
      name: platform.name,
      path: platform.skillsDir,
      target: canonicalRoot,
    }
  })

  const selectedPlatformIds = new Set(selectedStatuses.map((platform) => platform.id))
  const suspendedOperations: SkillBindEndpointOperation[] = input.configurationStrategy === 'replace'
    ? (input.endpointBindings ?? [])
        .filter((binding) => !binding.suspendedAt && !selectedPlatformIds.has(binding.platform))
        .map((binding) => ({
          kind: 'bind-endpoint',
          action: 'suspend',
          platform: binding.platform,
          source: binding.source,
          name: binding.name,
          path: binding.path,
          target: binding.target,
        }))
    : []

  const endpointOperations = [...selectedOperations, ...suspendedOperations]
  const unsigned = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    detectionFingerprint: input.report.fingerprint,
    settingsRevision: input.settingsRevision,
    manifestRevision: input.manifestRevision,
    registryRevision: input.registryRevision,
    systemSkillAction: input.manifestRevision === 0 ? 'install' as const : 'none' as const,
    mode: input.mode,
    configurationStrategy: input.configurationStrategy,
    platforms: input.report.platforms,
    units: decisions.map((decision) => createUnit({ ...input, managementChoices }, decision)),
    endpointOperations,
  }
  return { ...unsigned, hash: stableHash(unsigned) }
}

/**
 * 验证批量计划未被调用方修改。
 * @param plan 待应用计划。
 */
export function assertSkillsBatchPlan(plan: SkillsBatchPlan): void {
  skillsBatchPlanSchema.parse(plan)
  const { hash, ...unsigned } = plan
  if (stableHash(unsigned) !== hash) throw new Error('Skills 计划 hash 校验失败。')
}

/**
 * 在执行前校验计划单元仍完整对应最新扫描结果。
 * @param plan 已获用户授权的计划。
 * @param report 执行前重新生成的只读扫描报告。
 * @param dataDir AskX 数据目录。
 * @param platformStatuses 当前全部已注册平台探测结果。
 */
export function assertSkillsPlanScope(
  plan: SkillsBatchPlan,
  report: SkillsScanReport,
  dataDir: string,
  platformStatuses: SkillPlatformStatus[],
): void {
  if (plan.platforms.join(',') !== report.platforms.join(',')) throw new Error('Skills 计划平台范围已经变化。')
  if (new Set(plan.units.map((unit) => unit.id)).size !== plan.units.length) throw new Error('Skills 计划包含重复事务单元。')
  const decisions = plan.units.map((unit) => skillDecisionSchema.parse(unit.decision))
  const groupIds = validateDecisionSet(report, decisions)
  plan.units.forEach((unit, index) => {
    const group = report.groups.find((entry) => entry.id === groupIds[index])
    if (!group || unit.skillName !== group.name) throw new Error('Skills 计划单元与扫描分组不匹配。')
    const recreated = createUnit({
      report,
      settingsRevision: plan.settingsRevision,
      manifestRevision: plan.manifestRevision,
      registryRevision: plan.registryRevision,
      mode: plan.mode,
      configurationStrategy: plan.configurationStrategy,
      decisions,
      dataDir: '',
      linkPlatformStatuses: platformStatuses,
      managementChoices: [{ groupId: group.id, action: unit.management }],
    }, unit.decision)
    if (recreated.management !== unit.management) throw new Error('Skills 版本管理选择已经变化。')
  })

  const canonicalRoot = join(dataDir, 'skills')
  const seenPlatforms = new Set<SkillPlatformId>()
  for (const operation of plan.endpointOperations) {
    if (seenPlatforms.has(operation.platform)) throw new Error('Skills 计划包含重复的接入端根目录绑定。')
    seenPlatforms.add(operation.platform)
    const current = platformStatuses.find((platform) => platform.id === operation.platform)
    if (!current || !current.linkSupported || operation.path !== current.skillsDir || operation.target !== canonicalRoot) {
      throw new Error('Skills 计划的接入端根目录绑定范围已经变化。')
    }
    if ((operation.action === 'keep-external' || operation.action === 'takeover')
      && (current.skillsPathKind !== 'symlink' || current.linkTarget !== operation.externalLinkTarget)) {
      throw new Error(`平台 ${operation.platform} 的外部软链已经变化，请重新生成计划。`)
    }
  }
}
