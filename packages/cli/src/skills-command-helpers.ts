import type { SkillDecision, SkillsBatchPlan, SkillsScanReport } from '@askx/module-skills/skill-types'

/** CLI 展示的 Skills 批量计划摘要。 */
export interface SkillsBatchPlanSummary {
  /** 扫描到的 Skill 总数。 */
  total: number
  /** 将接管到统一源的数量。 */
  adopt: number
  /** 将按相同内容合并的数量。 */
  merge: number
  /** 保留现状的数量。 */
  keep: number
  /** 因内容冲突而保留现状的数量。 */
  conflicts: number
  /** 将处理的内置平台根目录绑定数量。 */
  builtinLinks: number
  /** 将处理的用户自定义平台根目录绑定数量。 */
  userLinks: number
  /** 全部接入端根目录操作总数量。 */
  endpointLinks: number
}

/** CLI 软链结果对应的用户语义。 */
export type PlatformLinkResultMessage = 'already-linked-no-action' | 'failed' | 'link-applied' | 'skipped' | 'unlink-applied' | 'unlink-no-data'

/**
 * 把模块执行状态转换成符合当前软链动作的用户语义。
 * @param status Core 返回的稳定执行状态。
 * @param action 用户执行的是关联还是取消软链。
 * @returns 供中英文文案层映射的结果语义。
 */
export function platformLinkResultMessage(status: 'applied' | 'skipped' | 'failed', action: 'link' | 'unlink'): PlatformLinkResultMessage {
  if (status === 'skipped' && action === 'link') return 'already-linked-no-action'
  if (status === 'skipped' && action === 'unlink') return 'unlink-no-data'
  if (status === 'applied' && action === 'link') return 'link-applied'
  if (status === 'applied' && action === 'unlink') return 'unlink-applied'
  return status === 'failed' ? 'failed' : 'skipped'
}

/**
 * 为 CLI 同步流程生成与 Web 一致的安全默认决策。
 * @param report 最新只读扫描报告。
 * @returns 完整覆盖所有扫描分组的决策。
 */
export function createSafeSyncDecisions(report: SkillsScanReport): SkillDecision[] {
  return report.groups.map((group) => {
    const source = group.locations.find((location) => location.metadata.valid && !location.broken)
    if (group.recommendedAction === 'adopt' && source) return { kind: 'adopt', sourceLocationId: source.id }
    if (group.recommendedAction === 'merge' && source) return { kind: 'merge', sourceLocationId: source.id }
    return { kind: 'keep', groupId: group.id }
  })
}

/**
 * 按用户在交互向导中勾选的分组生成安全同步决策。
 * @param report 最新只读扫描报告。
 * @param selectedGroupIds 用户明确选择同步的扫描分组 ID。
 * @param conflictDecisions 用户已选择的冲突处理决策。
 * @returns 完整覆盖所有扫描分组的决策；未选择或不安全的分组保持现状。
 */
export function createSelectedSyncDecisions(report: SkillsScanReport, selectedGroupIds: readonly string[], conflictDecisions: readonly SkillDecision[] = []): SkillDecision[] {
  const selected = new Set(selectedGroupIds)
  const conflicts = new Map(conflictDecisions.map((decision) => {
    const group = decision.kind === 'keep'
      ? report.groups.find((entry) => entry.id === decision.groupId)
      : report.groups.find((entry) => entry.locations.some((location) => location.id === ('sourceLocationId' in decision ? decision.sourceLocationId : decision.locationIds[0])))
    return [group?.id, decision] as const
  }).filter((entry): entry is readonly [string, SkillDecision] => Boolean(entry[0])))
  return createSafeSyncDecisions(report).map((decision, index) => {
    const group = report.groups[index]!
    const conflictDecision = conflicts.get(group.id)
    if (conflictDecision) return conflictDecision
    if (!selected.has(group.id)) return { kind: 'keep', groupId: group.id }
    return decision
  })
}

/**
 * 为只建立软链的流程生成不改动 Skill 内容的决策。
 * @param report 最新只读扫描报告。
 * @returns 全部保留现状的决策。
 */
export function createKeepDecisions(report: SkillsScanReport): SkillDecision[] {
  return report.groups.map((group) => ({ kind: 'keep', groupId: group.id }))
}

/**
 * 汇总一个 Skills 批量计划，供人类终端确认。
 * @param plan 已生成且尚未授权的计划。
 * @param report 生成该计划时使用的扫描报告。
 * @returns 可稳定展示的计划数量摘要。
 */
export function summarizeSkillsBatchPlan(plan: SkillsBatchPlan, report: SkillsScanReport): SkillsBatchPlanSummary {
  const conflicts = new Set(report.groups.filter((group) => group.status === 'conflict').map((group) => group.id))
  const builtinLinks = plan.endpointOperations.filter((operation) => operation.source === 'builtin').length
  const userLinks = plan.endpointOperations.filter((operation) => operation.source === 'user').length
  return {
    total: plan.units.length,
    adopt: plan.units.filter((unit) => unit.decision.kind === 'adopt').length,
    merge: plan.units.filter((unit) => unit.decision.kind === 'merge').length,
    keep: plan.units.filter((unit) => unit.decision.kind === 'keep').length,
    conflicts: plan.units.filter((unit) => unit.decision.kind === 'keep' && conflicts.has(unit.decision.groupId)).length,
    builtinLinks,
    userLinks,
    endpointLinks: plan.endpointOperations.length,
  }
}
