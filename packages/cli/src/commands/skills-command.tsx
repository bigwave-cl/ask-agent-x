import type { AskXLocale, DetectionIssue, RollbackResult } from '@askx/core'
import type { CanonicalSourceMutationReceipt } from '@askx/module-skills/canonical-source-manager'
import type { LocalSkillMigrationPlan } from '@askx/module-skills/local-skill-manager'
import type { SkillDirectoryAccessError } from '@askx/module-skills/scanner'
import type {
  EndpointLinkAction,
  SkillPlatformId,
  SkillPlatformStatus,
  SkillsBatchReceipt,
  SkillsConfigurationStrategy,
  SkillsScanReport,
} from '@askx/module-skills/skill-types'
import { Command } from 'commander'
import {
  authorizeWrite,
  collectDirectory,
  collectPlatform,
  consentFor,
  parseRegisteredPlatforms,
  resolveDirectoriesToPlatformIds,
  type CliRuntime,
  type CliWriteOptions,
} from '../cli-context.js'
import { t } from '../cli-i18n.js'
import { createSelectedSyncDecisions } from '../skills-command-helpers.js'
import { resolveSkillsScanInvocationMode } from '../skills-scan-mode.js'
import { confirmWrite, isInteractiveTerminal, NoticeView, renderInteractive, renderStatic, unmountActiveInk } from '../ui/common-views.js'
import { choosePlatforms, chooseSkills, requestMacPrivacyRetry, resolveSkillConflicts } from '../ui/skills-prompts.js'
import {
  CanonicalBackupsView,
  CanonicalPlanView,
  EndpointLinkPlanView,
  EndpointLinkResultsView,
  ExternalLinkConflictView,
  ManagedSkillListView,
  RootLinkPlanView,
  SkillsBatchPlanView,
  SkillsHistoryView,
  SkillsScanView,
  SkillStatsView,
  SkillUsagePlanView,
  SkillUsageReceiptView,
  StatusView,
  SystemSkillRepairPlanView,
  SystemSkillRepairReceiptView,
  type CliEndpointLinkResult,
} from '../ui/skills-views.js'

/** Skills link 命令选项。 */
interface SkillsLinkOptions extends CliWriteOptions {
  /** 要绑定或恢复的平台标识参数。 */
  platform: string[]
  /** 匹配已注册平台目录的路径参数。 */
  directory: string[]
  /** 明确允许接管检测到的外部软链。 */
  takeoverExternalLink?: boolean
}

/** Skills unlink 命令选项。 */
interface SkillsUnlinkOptions extends CliWriteOptions {
  /** 要停用软链的平台标识参数。 */
  platform: string[]
  /** 匹配已注册平台目录的路径参数。 */
  directory: string[]
}

/** 已有 Skill 范围迁移选项。 */
interface SkillsScopeOptions extends CliWriteOptions {
  /** 是否迁移到本地专属范围。 */
  local?: boolean
  /** 是否迁移到共享范围。 */
  shared?: boolean
}

/** 从扫描报告提取拓扑告警问题。 */
function scanIssues(report: SkillsScanReport, locale: AskXLocale): DetectionIssue[] {
  return report.groups.flatMap((group) => {
    if (group.status === 'conflict') return [{ code: 'SKILL_CONTENT_CONFLICT', message: t(locale, 'skillConflict').replace('{name}', group.name) }]
    if (group.status === 'broken') return [{ code: 'BROKEN_SKILL_LINK', message: t(locale, 'skillBroken').replace('{name}', group.name) }]
    if (group.status === 'invalid') return [{ code: 'INVALID_SKILL', message: t(locale, 'skillInvalid').replace('{name}', group.name) }]
    return []
  })
}

/**
 * 逐个确认是否接管接入端已有的外部软链。
 * @param runtime CLI 运行时依赖。
 * @param platforms 本次选择的软链平台标识列表。
 * @returns 用户明确同意接管的平台标识列表。
 */
async function chooseExternalLinkTakeovers(runtime: CliRuntime, platforms: SkillPlatformId[]): Promise<SkillPlatformId[]> {
  const bootstrap = await runtime.skillsManager.bootstrap()
  const bindings = new Map(bootstrap.endpointBindings.map((binding) => [binding.platform, binding]))
  const conflicts = bootstrap.platforms.filter((platform) => platforms.includes(platform.id) && (!bindings.has(platform.id) || Boolean(bindings.get(platform.id)?.suspendedAt)) && platform.skillsPathKind === 'symlink' && platform.linkTarget)
  const selected: SkillPlatformId[] = []
  for (const platform of conflicts) {
    renderInteractive(<ExternalLinkConflictView platform={platform} canonicalRoot={bootstrap.canonicalSkillsDir} locale={runtime.locale} />)
    if (await confirmWrite(runtime.locale, 'externalTakeoverConfirm')) selected.push(platform.id)
  }
  return selected
}

/**
 * 在交互终端中执行扫描，并在触发 macOS 隐私目录拒绝后原地请求权限重试。
 * @param runtime CLI 运行时依赖。
 * @param platforms 本次要扫描的平台标识列表。
 * @returns 扫描报告；用户放弃授权时返回 null。
 */
async function scanWithMacPrivacyRecovery(runtime: CliRuntime, platforms?: SkillPlatformId[]): Promise<SkillsScanReport | null> {
  let permissionAttempts = 0
  while (true) {
    try {
      return await runtime.skillsManager.scan(platforms)
    } catch (error) {
      const accessError = error as Partial<SkillDirectoryAccessError>
      const macPrivacyDenied = process.platform === 'darwin'
        && accessError.name === 'SkillDirectoryAccessError'
        && accessError.causeCode === 'EPERM'
        && typeof accessError.path === 'string'
      if (!macPrivacyDenied || !isInteractiveTerminal()) throw error
      if (!await requestMacPrivacyRetry(accessError.path!, runtime.locale, permissionAttempts > 0)) return null
      permissionAttempts += 1
    }
  }
}

/**
 * 运行完整的交互式扫描、Skill 选择、软链目标配置与授权写入向导。
 * @param runtime CLI 运行时依赖。
 * @param platforms 本次扫描的平台列表。
 * @param allPlatforms 已注册的全部可选平台。
 * @param configurationStrategy 已有配置合并策略。
 */
async function runSkillsSetupWizard(
  runtime: CliRuntime,
  platforms: SkillPlatformId[],
  allPlatforms: SkillPlatformStatus[],
  configurationStrategy: SkillsConfigurationStrategy = 'replace',
): Promise<void> {
  const { locale, settingsStore, skillsManager } = runtime
  const wizardKeepAlive = setInterval(() => undefined, 1_000)
  try {
    const settings = await settingsStore.read()
    const report = await scanWithMacPrivacyRecovery(runtime, platforms)
    if (!report) {
      renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
      return
    }
    const issues = scanIssues(report, locale)
    renderStatic(<SkillsScanView report={report} issues={issues} status={issues.length ? 'warning' : 'ok'} locale={locale} />)

    const skillSelection = await chooseSkills(report, locale)
    if (!skillSelection) {
      renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
      return
    }
    const conflictDecisions = await resolveSkillConflicts(report, locale)
    if (!conflictDecisions) {
      renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
      return
    }
    const linkablePlatforms = configurationStrategy === 'merge'
      ? allPlatforms.filter((entry) => platforms.includes(entry.id))
      : allPlatforms
    const linkPlatforms = linkablePlatforms.length
      ? await choosePlatforms(locale, linkablePlatforms, 'link', true, platforms)
      : []
    if (!linkPlatforms) {
      renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
      return
    }
    const takeoverPlatforms = await chooseExternalLinkTakeovers(runtime, linkPlatforms)
    const plan = await skillsManager.planOnboarding({
      platforms,
      detectionFingerprint: report.fingerprint,
      settingsRevision: settings.revision,
      decisions: createSelectedSyncDecisions(report, skillSelection.groupIds, conflictDecisions).map((decision) => {
        if (!('sourceLocationId' in decision)) return decision
        const group = report.groups.find((entry) => entry.locations.some((location) => location.id === decision.sourceLocationId))
        return { ...decision, scope: group && skillSelection.localGroupIds.includes(group.id) ? 'local' as const : 'shared' as const }
      }),
      managementChoices: [],
      mode: 'connect',
      configurationStrategy,
      linkPlatforms,
      takeoverPlatforms,
    })
    renderStatic(<SkillsBatchPlanView plan={plan} report={report} locale={locale} title={t(locale, 'scanPlan')} />)
    if (!await authorizeWrite(runtime, {}, plan)) {
      renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
      return
    }
    await skillsManager.applyOnboarding(plan, settings.revision, consentFor(plan))
    renderStatic(<ManagedSkillListView bootstrap={await skillsManager.bootstrap()} locale={locale} />)
  } finally {
    unmountActiveInk()
    clearInterval(wizardKeepAlive)
  }
}

/** 单个接入端软链计划执行结果。 */
interface EndpointLinkExecution {
  /** 用户是否取消操作。 */
  cancelled: boolean
  /** 执行结果。 */
  result?: CliEndpointLinkResult
}

/** 生成、展示并执行单个统一接入端的暂停或恢复软链计划。 */
async function executeEndpointLinkAction(
  runtime: CliRuntime,
  platform: SkillPlatformStatus,
  action: Exclude<EndpointLinkAction, 'delete'>,
  options: CliWriteOptions,
): Promise<EndpointLinkExecution> {
  const { locale, skillsManager } = runtime
  try {
    const plan = await skillsManager.planEndpointLink(platform.id, action)
    if (!options.json) {
      renderStatic(<EndpointLinkPlanView plan={plan} locale={locale} title={t(locale, action === 'resume' ? 'linkPlan' : 'unlinkPlan')} />)
    }
    if (plan.operations.length > 0 && !await authorizeWrite(runtime, options, plan, action === 'suspend' ? 'unlinkConfirm' : 'linkConfirm')) {
      if (!options.json && isInteractiveTerminal()) renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
      return { cancelled: true }
    }
    const receipt = await skillsManager.applyEndpointLink(plan, consentFor(plan))
    return {
      cancelled: false,
      result: { platform: platform.id, name: platform.name, status: receipt.status, receipt },
    }
  } catch (error) {
    return {
      cancelled: false,
      result: { platform: platform.id, name: platform.name, status: 'failed', error: (error as Error).message },
    }
  }
}

/**
 * 注册 `askx skills` 命令及全部子命令。
 * @param program Commander 根命令实例。
 * @param runtime CLI 运行时依赖。
 */
export function registerSkillsCommands(program: Command, runtime: CliRuntime): void {
  const { locale, settingsStore, skillsManager } = runtime
  const skills = program.command('skills').description(t(locale, 'skillsDescription'))

  /** 裸 `askx skills` 命令：已初始化则直接展示列表，未初始化时在交互终端发起首次扫描。 */
  skills.action(async () => {
    const bootstrap = await skillsManager.bootstrap()
    if (bootstrap.initialized) {
      renderStatic(<ManagedSkillListView bootstrap={bootstrap} locale={locale} />)
      return
    }
    if (!isInteractiveTerminal()) {
      renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'platformSelectionRequired')} />)
      process.exitCode = 2
      return
    }
    const platforms = await choosePlatforms(locale, bootstrap.platforms, 'scan', false)
    if (!platforms) {
      renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
      return
    }
    if (!platforms.length) {
      renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'sourceRequired')} />)
      return
    }
    await runSkillsSetupWizard(runtime, platforms, bootstrap.platforms, 'replace')
  })

  skills
    .command('scan')
    .description(t(locale, 'scanDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-p, --platform <platform>', t(locale, 'platformsArgument'), collectPlatform, [])
    .option('-d, --directory <path>', t(locale, 'directoryDescription'), collectDirectory, [])
    .action(async ({ json, platform, directory }: { json?: boolean; platform: string[]; directory: string[] }) => {
      try {
        const interactive = isInteractiveTerminal()
        const [bootstrap, { platforms: registeredPlatforms }] = await Promise.all([
          skillsManager.bootstrap(),
          skillsManager.listPlatforms(),
        ])
        const registeredIds = new Set(registeredPlatforms.map((entry) => entry.id))
        const dirPlatforms = directory.length
          ? resolveDirectoriesToPlatformIds(directory, registeredPlatforms, locale)
          : []
        const explicitPlatforms = platform.length || dirPlatforms.length
          ? [...new Set([
            ...(platform.length ? await parseRegisteredPlatforms(platform, runtime) : []),
            ...dirPlatforms,
          ])]
          : []

        const invocationMode = resolveSkillsScanInvocationMode({
          json: Boolean(json),
          interactive,
          platforms: explicitPlatforms,
          directories: [],
        })

        if (invocationMode === 'read-only') {
          const validEnabled = bootstrap.enabledPlatforms.filter((id) => registeredIds.has(id))
          const scanTarget = explicitPlatforms.length
            ? explicitPlatforms
            : (bootstrap.initialized && validEnabled.length ? validEnabled : undefined)
          const report = await skillsManager.scan(scanTarget)
          const issues = scanIssues(report, locale)
          if (json) console.log(JSON.stringify(report, null, 2))
          else renderStatic(<SkillsScanView report={report} issues={issues} status={issues.length ? 'warning' : 'ok'} locale={locale} />)
          return
        }

        const selectedPlatforms = invocationMode === 'full-reconcile'
          ? await choosePlatforms(locale, registeredPlatforms, 'scan', false)
          : explicitPlatforms
        if (!selectedPlatforms) {
          renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
          return
        }
        if (!selectedPlatforms.length) {
          renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'sourceRequired')} />)
          return
        }
        await runSkillsSetupWizard(
          runtime,
          selectedPlatforms,
          registeredPlatforms,
          invocationMode === 'targeted-import' ? 'merge' : 'replace',
        )
      } catch (error) {
        const message = (error as Error).message
        if (json) console.log(JSON.stringify({ error: { code: 'SKILLS_SCAN_FAILED', message } }, null, 2))
        else if (isInteractiveTerminal()) renderStatic(<NoticeView title={t(locale, 'skillsScan')} message={message} />)
        else console.error(message)
        process.exitCode = 1
      }
    })

  skills
    .command('link')
    .description(t(locale, 'linkDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .option('-p, --platform <platform>', t(locale, 'platformsArgument'), collectPlatform, [])
    .option('-d, --directory <path>', t(locale, 'linkDirectoryDescription'), collectDirectory, [])
    .option('--takeover-external-link', '明确备份并接管检测到的外部软链 / Explicitly back up and take over external symlinks')
    .action(async (options: SkillsLinkOptions) => {
      let bootstrap = await skillsManager.bootstrap()
      if (!bootstrap.initialized) throw new Error(t(locale, 'skillsNotInitialized'))

      const dirPlatforms = options.directory.length
        ? resolveDirectoriesToPlatformIds(options.directory, bootstrap.platforms, locale)
        : []
      let selectedPlatforms: SkillPlatformId[] = []
      if (options.platform.length || dirPlatforms.length) {
        selectedPlatforms = [...new Set([
          ...(options.platform.length ? await parseRegisteredPlatforms(options.platform, runtime) : []),
          ...dirPlatforms,
        ])]
      } else if (isInteractiveTerminal() && !options.json) {
        const prompted = await choosePlatforms(locale, bootstrap.platforms, 'link')
        if (!prompted) {
          renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
          return
        }
        selectedPlatforms = prompted
      } else {
        throw new Error(t(locale, 'platformWriteRequired'))
      }

      const results: CliEndpointLinkResult[] = []
      const bindings = new Map(bootstrap.endpointBindings.map((binding) => [binding.platform, binding]))
      const platformStatuses = new Map(bootstrap.platforms.map((platform) => [platform.id, platform]))
      const suspendedExternalPlatforms = new Set(
        selectedPlatforms.filter((id) => bindings.get(id)?.suspendedAt && platformStatuses.get(id)?.skillsPathKind === 'symlink'),
      )
      const suspendedPlatforms = selectedPlatforms.filter((id) => bindings.get(id)?.suspendedAt && !suspendedExternalPlatforms.has(id))
      const activePlatforms = selectedPlatforms.filter((id) => bindings.has(id) && !bindings.get(id)?.suspendedAt)
      const newPlatforms = selectedPlatforms.filter((id) => !bindings.has(id) || suspendedExternalPlatforms.has(id))

      for (const id of suspendedPlatforms) {
        const status = platformStatuses.get(id)!
        const execution = await executeEndpointLinkAction(runtime, status, 'resume', options)
        if (execution.cancelled) return
        if (execution.result) results.push(execution.result)
      }
      results.push(...activePlatforms.map((id) => ({
        platform: id,
        name: platformStatuses.get(id)?.name ?? id,
        status: 'skipped' as const,
      })))

      let batchReceipt: SkillsBatchReceipt | undefined
      if (newPlatforms.length) {
        bootstrap = await skillsManager.bootstrap()
        const settings = await settingsStore.read()
        const report = await skillsManager.scan([])
        const takeoverPlatforms = options.takeoverExternalLink
          ? newPlatforms
          : options.json || options.yes || !isInteractiveTerminal()
            ? []
            : await chooseExternalLinkTakeovers(runtime, newPlatforms)
        const plan = await skillsManager.planOnboarding({
          platforms: [],
          detectionFingerprint: report.fingerprint,
          settingsRevision: settings.revision,
          decisions: [],
          mode: 'connect',
          configurationStrategy: 'preserve',
          linkPlatforms: newPlatforms,
          takeoverPlatforms,
        })
        if (!options.json) renderStatic(<RootLinkPlanView plan={plan} locale={locale} />)
        if (!await authorizeWrite(runtime, options, plan, 'linkConfirm')) {
          if (!options.json && isInteractiveTerminal()) renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
          return
        }
        const latestSettings = await settingsStore.read()
        batchReceipt = await skillsManager.applyOnboarding(plan, latestSettings.revision, consentFor(plan))
        results.push(...batchReceipt.endpointResults.map((result) => ({
          platform: result.platform,
          name: result.name,
          status: result.status === 'rolled-back' ? 'failed' as const : result.status,
          ...(plan.endpointOperations.find((op) => op.platform === result.platform)?.action === 'keep-external' ? { externalPreserved: true } : {}),
          ...(result.warnings.length ? { error: result.warnings.join('; ') } : {}),
        })))
      }

      const payload = { results, ...(batchReceipt ? { batchReceipt } : {}) }
      if (options.json) console.log(JSON.stringify(payload, null, 2))
      else renderStatic(<EndpointLinkResultsView results={results} locale={locale} title={t(locale, 'linkResult')} action="link" />)
    })

  skills
    .command('unlink')
    .description(t(locale, 'unlinkDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .option('-p, --platform <platform>', t(locale, 'platformsArgument'), collectPlatform, [])
    .option('-d, --directory <path>', t(locale, 'linkDirectoryDescription'), collectDirectory, [])
    .action(async (options: SkillsUnlinkOptions) => {
      const bootstrap = await skillsManager.bootstrap()
      if (!bootstrap.initialized) throw new Error(t(locale, 'skillsNotInitialized'))

      const dirPlatforms = options.directory.length
        ? resolveDirectoriesToPlatformIds(options.directory, bootstrap.platforms, locale)
        : []
      let platforms: SkillPlatformId[]
      if (options.platform.length || dirPlatforms.length) {
        platforms = [...new Set([
          ...(options.platform.length ? await parseRegisteredPlatforms(options.platform, runtime) : []),
          ...dirPlatforms,
        ])]
      } else if (isInteractiveTerminal() && !options.json) {
        const prompted = await choosePlatforms(locale, bootstrap.platforms, 'link')
        if (!prompted) {
          renderStatic(<NoticeView title={t(locale, 'skillsTitle')} message={t(locale, 'cancelled')} />)
          return
        }
        platforms = prompted
      } else {
        throw new Error(t(locale, 'platformWriteRequired'))
      }

      const platformStatuses = new Map(bootstrap.platforms.map((platform) => [platform.id, platform]))
      const results: CliEndpointLinkResult[] = []
      for (const id of platforms) {
        const status = platformStatuses.get(id)!
        const execution = await executeEndpointLinkAction(runtime, status, 'suspend', options)
        if (execution.cancelled) return
        if (execution.result) results.push(execution.result)
      }
      if (options.json) console.log(JSON.stringify({ results }, null, 2))
      else renderStatic(<EndpointLinkResultsView results={results} locale={locale} title={t(locale, 'unlinkResult')} action="unlink" />)
    })

  skills
    .command('status')
    .description(t(locale, 'statusDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .action(async ({ json }: { json?: boolean }) => {
      const bootstrap = await skillsManager.bootstrap()
      const registeredIds = new Set(bootstrap.platforms.map((entry) => entry.id))
      const platforms = bootstrap.enabledPlatforms.filter((id) => registeredIds.has(id))
      const report = await skillsManager.scan(platforms.length ? platforms : undefined)
      const issues = scanIssues(report, locale)
      const payload = { status: issues.length ? 'warning' : 'ok', issues, report, bootstrap }
      if (json) console.log(JSON.stringify(payload, null, 2))
      else renderStatic(<StatusView status={issues.length ? 'warning' : 'ok'} issues={issues} fingerprint={report.fingerprint} locale={locale} />)
    })

  const history = skills.command('history').description(t(locale, 'historyDescription'))
  history.command('list').option('--json', t(locale, 'jsonDescription')).action(async ({ json }: { json?: boolean }) => {
    const receipts = await skillsManager.history()
    if (json) console.log(JSON.stringify(receipts, null, 2))
    else renderStatic(<SkillsHistoryView receipts={receipts} locale={locale} />)
  })

  skills
    .command('rollback')
    .argument('<receipt-id>', t(locale, 'receiptArgument'))
    .description(t(locale, 'rollbackDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (receiptId: string, options: CliWriteOptions) => {
      const plan = await skillsManager.planRollbackReceipt(receiptId)
      if (!options.json) renderStatic(<NoticeView title={t(locale, 'rollbackPlan')} message={`${plan.receiptId}  ${t(locale, 'planHash')} ${plan.hash}`} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const result: RollbackResult = await skillsManager.applyRollbackReceipt(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(result, null, 2))
      else renderStatic(<NoticeView title={t(locale, 'rollbackResult')} message={result.rolledBack ? `${t(locale, 'restored')}: ${result.restoredPaths.join(', ') || '-'}` : `${t(locale, 'rollbackRejected')}: ${result.warnings.join('; ')}`} />)
    })

  skills
    .command('stats')
    .description(t(locale, 'statsDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .action(async ({ json }: { json?: boolean }) => {
      const report = await skillsManager.stats()
      if (json) console.log(JSON.stringify(report, null, 2))
      else renderStatic(<SkillStatsView report={report} locale={locale} />)
    })

  skills
    .command('scope')
    .argument('<skill-name>')
    .description(t(locale, 'scopeDescription'))
    .option('--local', t(locale, 'scopeLocalDescription'))
    .option('--shared', t(locale, 'scopeSharedDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (skillName: string, options: SkillsScopeOptions) => {
      if (Boolean(options.local) === Boolean(options.shared)) throw new Error(t(locale, 'scopeRequired'))
      const bootstrap = await skillsManager.bootstrap()
      const targetScope = options.local ? 'local' as const : 'shared' as const
      const record = targetScope === 'local'
        ? bootstrap.managedSkills.find((skill) => skill.kind !== 'system' && skill.name === skillName)
        : bootstrap.localSkills.find((skill) => skill.name === skillName)
      if (!record) throw new Error(`${skillName}: ${t(locale, targetScope === 'local' ? 'scopeLocalDescription' : 'scopeSharedDescription')}`)
      const plan: LocalSkillMigrationPlan = await skillsManager.planLocalSkillMigration(record.id, targetScope)
      if (!options.json) renderStatic(<NoticeView title={t(locale, 'scopePlan')} message={`${plan.sourcePath} → ${plan.destinationPath}\n${t(locale, 'planHash')} ${plan.hash}`} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const receipt = await skillsManager.applyLocalSkillMigration(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(receipt, null, 2))
      else renderStatic(<NoticeView title={t(locale, 'scopeResult')} message={`${skillName} → ${targetScope === 'local' ? t(locale, 'localScope') : t(locale, 'sharedScope')}`} />)
    })

  const usage = skills.command('usage').description(t(locale, 'usageDescription'))
  usage
    .command('record')
    .argument('<name-or-id>')
    .description(t(locale, 'usageRecordDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (nameOrId: string, options: CliWriteOptions) => {
      const plan = await skillsManager.planUsage(nameOrId)
      if (!options.json) renderStatic(<SkillUsagePlanView plan={plan} locale={locale} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const receipt = await skillsManager.applyUsage(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(receipt, null, 2))
      else renderStatic(<SkillUsageReceiptView receipt={receipt} locale={locale} />)
    })

  const manager = skills.command('manager').description(t(locale, 'managerDescription'))
  manager
    .command('repair')
    .description(t(locale, 'managerRepairDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (options: CliWriteOptions) => {
      const plan = await skillsManager.planSystemSkillRepair()
      if (!options.json) renderStatic(<SystemSkillRepairPlanView plan={plan} locale={locale} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const receipt = await skillsManager.applySystemSkillRepair(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(receipt, null, 2))
      else renderStatic(<SystemSkillRepairReceiptView receipt={receipt} locale={locale} />)
    })

  const backups = skills.command('backups').description(t(locale, 'manageBackups'))
  backups.command('list').description(t(locale, 'backupListDescription')).option('--json', t(locale, 'jsonDescription')).action(async ({ json }: { json?: boolean }) => {
    const values = await skillsManager.canonicalBackups()
    if (json) console.log(JSON.stringify(values, null, 2))
    else renderStatic(<CanonicalBackupsView backups={values} locale={locale} />)
  })

  const registerCanonicalBackupMutation = (commandName: 'restore' | 'remove', action: 'restore' | 'delete-backup'): void => {
    const restoring = commandName === 'restore'
    backups
      .command(commandName)
      .argument('<backup-version>', t(locale, 'backupVersionArgument'))
      .description(t(locale, restoring ? 'backupRestoreDescription' : 'backupRemoveDescription'))
      .option('--json', t(locale, 'jsonDescription'))
      .option('-y, --yes', t(locale, 'yesDescription'))
      .action(async (backupVersion: string, options: CliWriteOptions) => {
        const plan = await skillsManager.planCanonicalSource(action, backupVersion)
        if (!options.json) renderStatic(<CanonicalPlanView plan={plan} locale={locale} title={t(locale, restoring ? 'backupRestorePlan' : 'backupRemovePlan')} />)
        if (!await authorizeWrite(runtime, options, plan)) return
        const receipt: CanonicalSourceMutationReceipt = await skillsManager.applyCanonicalSource(plan, consentFor(plan))
        if (options.json) console.log(JSON.stringify(receipt, null, 2))
        else renderStatic(<NoticeView title={t(locale, restoring ? 'backupRestoreResult' : 'backupRemoveResult')} message={receipt.restoredBackupVersion ?? receipt.deletedBackupVersion ?? receipt.createdBackup?.version ?? receipt.status} />)
      })
  }

  registerCanonicalBackupMutation('restore', 'restore')
  registerCanonicalBackupMutation('remove', 'delete-backup')
}
