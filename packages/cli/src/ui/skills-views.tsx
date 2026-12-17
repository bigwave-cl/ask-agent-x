import { pathToFileURL } from 'node:url'
import type { AskXLocale, DetectionIssue } from '@askx/core'
import type { SystemSkillRepairPlan, SystemSkillRepairReceipt } from '@askx/module-skills/builtin-skill-manager'
import type {
  CanonicalLinkBackupItem,
  CanonicalSkillsBackup,
  CanonicalSourceMutationPlan,
  CanonicalSourceMutationReceipt,
} from '@askx/module-skills/canonical-source-manager'
import type { SkillStatsReport, SkillUsagePlan, SkillUsageReceipt } from '@askx/module-skills/skill-manager-registry'
import type {
  EndpointLinkPlan,
  EndpointLinkReceipt,
  SkillPlatformId,
  SkillPlatformStatus,
  SkillsBatchPlan,
  SkillsBatchReceipt,
  SkillsBootstrap,
  SkillsScanReport,
} from '@askx/module-skills/skill-types'
import { Box, Text } from 'ink'
import { t } from '../cli-i18n.js'
import { platformLinkResultMessage, summarizeSkillsBatchPlan } from '../skills-command-helpers.js'
import { terminalLink } from '../terminal-link.js'
import { accent, Frame, State } from './common-views.js'

/** CLI 中单个统一接入端软链操作的执行结果。 */
export interface CliEndpointLinkResult {
  /** 目标平台标识。 */
  platform: SkillPlatformId
  /** 平台展示名称。 */
  name: string
  /** 当前执行状态。 */
  status: 'applied' | 'skipped' | 'failed'
  /** 成功或跳过时的模块回执。 */
  receipt?: EndpointLinkReceipt | undefined
  /** 失败时的错误信息。 */
  error?: string | undefined
  /** 因未授权接管而保留了外部软链。 */
  externalPreserved?: boolean | undefined
}

/** 扫描问题列表展示组件。 */
export function IssueList({ issues, locale }: { issues: DetectionIssue[]; locale: AskXLocale }) {
  if (!issues.length) return <Text color="green">{t(locale, 'noIssues')}</Text>
  return (
    <Box flexDirection="column" marginTop={1}>
      {issues.map((issue) => (
        <Text key={`${issue.code}:${issue.path ?? issue.message}`} color="yellow">
          ! {issue.message}{issue.path ? ` (${issue.path})` : ''}
        </Text>
      ))}
    </Box>
  )
}

/** 扫描结果静态概览视图。 */
export function SkillsScanView({
  report,
  issues,
  status,
  locale,
}: {
  report: SkillsScanReport
  issues: DetectionIssue[]
  status: 'ok' | 'warning' | 'blocked'
  locale: AskXLocale
}) {
  const conflicts = report.groups.filter((group) => group.status === 'conflict').length
  const brokenLinks = report.groups.filter((group) => group.status === 'broken').length
  return (
    <Frame title={t(locale, 'skillsScan')}>
      <Box marginBottom={1} gap={1}><Text>{t(locale, 'status')}</Text><State value={status} locale={locale} /></Box>
      {report.platformStatuses.map((platform) => (
        <Box key={platform.id} gap={1}>
          <Text color={platform.skillsDirExists ? 'green' : 'gray'}>{platform.skillsDirExists ? '✓' : '·'}</Text>
          <Text bold>{platform.name.padEnd(20)}</Text>
          <Text dimColor>{platform.skillsDir}</Text>
        </Box>
      ))}
      <Box marginTop={1} gap={2}>
        <Text><Text color={accent}>{report.groups.length}</Text> {t(locale, 'skills')}</Text>
        <Text><Text color={conflicts ? 'yellow' : 'green'}>{conflicts}</Text> {t(locale, 'conflicts')}</Text>
        <Text><Text color={brokenLinks ? 'red' : 'green'}>{brokenLinks}</Text> {t(locale, 'brokenLinks')}</Text>
      </Box>
      <IssueList issues={issues} locale={locale} />
    </Frame>
  )
}

/** 根据接入端操作返回终端可读的动作标签。 */
function formatEndpointOperationLabel(
  action: SkillsBatchPlan['endpointOperations'][number]['action'],
  locale: AskXLocale,
): string {
  if (action === 'keep-external') return locale === 'zh-CN' ? '保留外部软链' : 'keep external'
  if (action === 'takeover') return locale === 'zh-CN' ? '接管外部软链' : 'take over external'
  if (action === 'bind') return t(locale, 'platformActionBind')
  if (action === 'resume') return t(locale, 'platformActionResume')
  if (action === 'suspend') return t(locale, 'platformActionSuspend')
  return t(locale, 'platformActionSkip')
}

/** Skills 同步或接入批量计划的终端展示视图。 */
export function SkillsBatchPlanView({
  plan,
  report,
  locale,
  title,
}: {
  plan: SkillsBatchPlan
  report: SkillsScanReport
  locale: AskXLocale
  title: string
}) {
  const summary = summarizeSkillsBatchPlan(plan, report)
  return (
    <Frame title={title}>
      <Text dimColor>{t(locale, 'planHash')}  {plan.hash}</Text>
      <Box marginTop={1} gap={2}>
        <Text>{t(locale, 'skills')} <Text color={accent}>{summary.total}</Text></Text>
        <Text>{t(locale, 'adopt')} <Text color="green">{summary.adopt}</Text></Text>
        <Text>{t(locale, 'merge')} <Text color="green">{summary.merge}</Text></Text>
        <Text>{t(locale, 'keep')} <Text color={summary.keep ? 'yellow' : 'green'}>{summary.keep}</Text></Text>
        <Text>{t(locale, 'builtinLinksLabel')} <Text color={accent}>{summary.builtinLinks}</Text></Text>
        <Text>{t(locale, 'userLinksLabel')} <Text color={accent}>{summary.userLinks}</Text></Text>
      </Box>
      {summary.conflicts ? <Text color="yellow">! {t(locale, 'conflictKept')} ({summary.conflicts})</Text> : null}
      <Box flexDirection="column" marginTop={1}>
        {plan.units.map((unit) => (
          <Text key={unit.id} dimColor>
            · {unit.skillName}  [{t(locale, unit.decision.kind === 'adopt' ? 'adopt' : unit.decision.kind === 'merge' ? 'merge' : 'keep')}]
          </Text>
        ))}
        {plan.endpointOperations.map((operation) => (
          <Text key={operation.platform} color={operation.action === 'takeover' ? 'yellow' : accent}>
            → {operation.name} ({operation.platform})  [{formatEndpointOperationLabel(operation.action, locale)}]  {operation.path}
            {operation.externalLinkTarget ? `  ${operation.externalLinkTarget} → ${operation.target}` : ''}
          </Text>
        ))}
      </Box>
    </Frame>
  )
}

/** 只展示接入端根目录软链操作的计划视图。 */
export function RootLinkPlanView({ plan, locale }: { plan: SkillsBatchPlan; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'linkPlan')}>
      <Text>{t(locale, 'planHash')}  <Text dimColor>{plan.hash}</Text></Text>
      {plan.endpointOperations.map((operation) => (
        <Text key={operation.platform} color={operation.action === 'takeover' ? 'yellow' : accent}>
          → {operation.name} ({operation.platform})  [{operation.action}]  {operation.path}  →  {operation.action === 'keep-external' ? operation.externalLinkTarget : operation.target}
        </Text>
      ))}
    </Frame>
  )
}

/** 外部软链接管前的终端提示视图。 */
export function ExternalLinkConflictView({
  platform,
  canonicalRoot,
  locale,
}: {
  platform: SkillPlatformStatus
  canonicalRoot: string
  locale: AskXLocale
}) {
  return (
    <Frame title={locale === 'zh-CN' ? '检测到外部软链' : 'External symlink detected'}>
      <Text>{locale === 'zh-CN' ? '平台' : 'Platform'}  <Text color={accent}>{platform.name} ({platform.id})</Text></Text>
      <Text>{locale === 'zh-CN' ? '软链地址' : 'Link path'}  {platform.skillsDir}</Text>
      <Text>{locale === 'zh-CN' ? '当前目标' : 'Current target'}  <Text color="yellow">{platform.linkTarget}</Text></Text>
      <Text>{locale === 'zh-CN' ? '变更后目标' : 'New target'}  <Text color={accent}>{canonicalRoot}</Text></Text>
      <Text dimColor>{locale === 'zh-CN' ? '无法仅凭软链可靠识别创建软件。默认保留；接管时会备份原软链，取消 AskX 软链后可恢复。' : 'The creating application cannot be identified reliably from a symlink alone. Keep it by default; takeover backs it up for restoration.'}</Text>
    </Frame>
  )
}

/** 单个统一接入端软链计划视图。 */
export function EndpointLinkPlanView({ plan, locale, title }: { plan: EndpointLinkPlan; locale: AskXLocale; title: string }) {
  return (
    <Frame title={title}>
      <Text dimColor>{t(locale, 'planHash')}  {plan.hash}</Text>
      <Text>{t(locale, 'platforms')}  <Text color={accent}>{plan.name} ({plan.platform})</Text></Text>
      <Text>{t(locale, 'source')}  {plan.path}</Text>
      <Text>{t(locale, 'linkTarget')}  {plan.target}</Text>
      <Text>{t(locale, 'operations')}  <Text color={plan.operations.length ? 'yellow' : 'green'}>{plan.operations.length}</Text></Text>
    </Frame>
  )
}

/** 统一接入端软链结果汇总视图。 */
export function EndpointLinkResultsView({
  results,
  locale,
  title,
  action,
}: {
  results: CliEndpointLinkResult[]
  locale: AskXLocale
  title: string
  action: 'link' | 'unlink'
}) {
  const messageKeyByResult = {
    'already-linked-no-action': 'alreadyLinkedNoAction',
    failed: 'failed',
    'link-applied': 'linkApplied',
    skipped: 'skipped',
    'unlink-applied': 'unlinkApplied',
    'unlink-no-data': 'unlinkNoData',
  } as const
  return (
    <Frame title={title}>
      {results.map((result) => {
        const messageKey = result.externalPreserved ? 'externalLinkPreserved' : messageKeyByResult[platformLinkResultMessage(result.status, action)]
        return (
          <Text key={result.platform} color={result.status === 'applied' ? 'green' : result.status === 'failed' ? 'red' : 'yellow'}>
            {result.status === 'applied' ? '✓' : result.status === 'failed' ? '×' : '·'} {result.name} ({result.platform})  {t(locale, messageKey)}{result.error ? `  ${result.error}` : ''}
          </Text>
        )
      })}
    </Frame>
  )
}

/** `askx skills status` 状态视图。 */
export function StatusView({
  status,
  issues,
  fingerprint,
  locale,
}: {
  status: 'ok' | 'warning' | 'blocked'
  issues: DetectionIssue[]
  fingerprint: string
  locale: AskXLocale
}) {
  return (
    <Frame title={t(locale, 'skillsStatus')}>
      <Box gap={1}><Text>{t(locale, 'status')}</Text><State value={status} locale={locale} /></Box>
      <Text dimColor>{t(locale, 'fingerprint')}  {fingerprint.slice(0, 16)}…</Text>
      <IssueList issues={issues} locale={locale} />
    </Frame>
  )
}

/** Skills 事务历史视图。 */
export function SkillsHistoryView({ receipts, locale }: { receipts: SkillsBatchReceipt[]; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'historyTitle')}>
      {!receipts.length ? <Text dimColor>{t(locale, 'noTransactions')}</Text> : receipts.map((receipt, index) => (
        <Text key={receipt.id} {...(index === 0 ? { color: accent } : {})}>
          {index === 0 ? '●' : '·'} {receipt.appliedAt}  {receipt.id}  {t(locale, 'applied')} {receipt.results.filter((result) => result.status === 'applied').length}
        </Text>
      ))}
    </Frame>
  )
}

/** 统一源备份列表视图。 */
export function CanonicalBackupsView({ backups, locale }: { backups: CanonicalSkillsBackup[]; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'manageBackups')}>
      {!backups.length ? <Text dimColor>{t(locale, 'noBackups')}</Text> : backups.map((backup) => (
        <Text key={backup.version} color={backup.valid ? 'green' : 'red'}>
          {backup.valid ? '✓' : '×'} {backup.label}  <Text dimColor>{backup.version}</Text>  {t(locale, backup.valid ? 'valid' : 'invalid')}  {backup.skillCount ?? 0} {t(locale, 'skills')}{backup.issue ? `  ${backup.issue}` : ''}
        </Text>
      ))}
    </Frame>
  )
}

/** 统一源变更计划视图。 */
export function CanonicalPlanView({ plan, locale, title }: { plan: CanonicalSourceMutationPlan; locale: AskXLocale; title: string }) {
  const clearScope = plan.clearModules.map((module) => t(locale, module === 'links' ? 'clearModuleLinks' : 'clearModuleSkills')).join('、')
  return (
    <Frame title={title}>
      <Text>{t(locale, 'operations')}  <Text color="yellow">{plan.action}</Text></Text>
      <Text>{t(locale, 'backup')}  <Text color={accent}>{plan.backupRequired ? t(locale, 'clearBackupOption') : t(locale, 'notBackedUp')}</Text></Text>
      {plan.backupLabel ? <Text>{t(locale, 'backupName')}  <Text color={accent}>{plan.backupLabel}</Text></Text> : null}
      {plan.backupVersion ? <Text>{t(locale, 'backupIdentifier')}  <Text color={accent}>{plan.backupVersion}</Text></Text> : null}
      {plan.backupPath ? <Text>{t(locale, 'backupPath')}  <Text color={accent}>{plan.backupPath}</Text></Text> : null}
      <Text>{t(locale, 'skills')}  {plan.currentSkillCount}</Text>
      {plan.action === 'clear' && <Text>{t(locale, 'clearScope')}  <Text color={accent}>{clearScope}</Text></Text>}
      <Text dimColor>{t(locale, 'planHash')}  {plan.hash}</Text>
    </Frame>
  )
}

/** 清空完成回执视图。 */
export function CanonicalClearResultView({ receipt, locale }: { receipt: CanonicalSourceMutationReceipt; locale: AskXLocale }) {
  const summary = receipt.clearBackupSummary
  const linkNames = (links: CanonicalLinkBackupItem[]): string => links.map((link) => link.name).join('、') || t(locale, 'noData')
  const linkedBackupPath = summary?.backupPath ? terminalLink(pathToFileURL(summary.backupPath).href, summary.backupPath) : undefined
  return (
    <Frame title={t(locale, 'clearResult')}>
      <Text bold>{t(locale, 'skillBackup')}:</Text>
      <Text>
        {t(locale, 'cleared')}  <Text color="green">{summary?.skills.cleared ?? 0}</Text>  {t(locale, 'notCleared')}  <Text color="yellow">{summary?.skills.notCleared ?? 0}</Text>  {t(locale, 'backedUp')}  <Text color="green">{summary?.skills.backedUp ?? 0}</Text>  {t(locale, 'notBackedUp')}  <Text color="yellow">{summary?.skills.notBackedUp ?? 0}</Text>
      </Text>
      <Box flexDirection="column" marginTop={1}>
        <Text bold>{t(locale, 'linkBindings')}:</Text>
        <Text>{t(locale, 'cleared')}  <Text color="green">{summary ? linkNames(summary.linkSummary.cleared) : t(locale, 'noData')}</Text></Text>
        <Text>{t(locale, 'notCleared')}  <Text color="yellow">{summary ? linkNames(summary.linkSummary.notCleared) : t(locale, 'noData')}</Text></Text>
        <Text>{t(locale, 'backedUp')}  <Text color="green">{summary ? linkNames(summary.linkSummary.backedUp) : t(locale, 'noData')}</Text></Text>
        <Text>{t(locale, 'notBackedUp')}  <Text color="yellow">{summary ? linkNames(summary.linkSummary.notBackedUp) : t(locale, 'noData')}</Text></Text>
      </Box>
      {summary?.backupVersion && <Text>{t(locale, 'backupIdentifier')}:  <Text color={accent}>{summary.backupVersion}</Text></Text>}
      {summary?.backupLabel && <Text>{t(locale, 'backupName')}:  <Text color={accent}>{summary.backupLabel}</Text></Text>}
      {linkedBackupPath && <Text>{t(locale, 'backupPath')}:  {linkedBackupPath}</Text>}
    </Frame>
  )
}

/** Skill 统计视图。 */
export function SkillStatsView({ report, locale }: { report: SkillStatsReport; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'statsTitle')}>
      <Box gap={2}>
        <Text>{t(locale, 'skills')} <Text color={accent}>{report.totalSkills}</Text></Text>
        <Text>{t(locale, 'totalUsage')} <Text color={accent}>{report.totalUsage}</Text></Text>
        <Text>{t(locale, 'totalTargets')} <Text color={accent}>{report.totalTargets}</Text></Text>
        <Text>{t(locale, 'issueTargets')} <Text color={report.issueTargets ? 'yellow' : 'green'}>{report.issueTargets}</Text></Text>
      </Box>
      <Text dimColor>{t(locale, 'registryRevision')}  #{report.revision}</Text>
      <Box flexDirection="column" marginTop={1}>
        {report.items.map((item) => (
          <Text key={item.skillId}>· <Text bold>{item.name}</Text>  {item.version || '-'}  {t(locale, 'usageCount')} {item.usageCount}  {t(locale, 'totalTargets')} {item.targetCount}</Text>
        ))}
      </Box>
    </Frame>
  )
}

/** 当前受管 Skill 列表与接入端绑定视图。 */
export function ManagedSkillListView({ bootstrap, locale }: { bootstrap: SkillsBootstrap; locale: AskXLocale }) {
  const connected = bootstrap.endpointBindings.filter((binding) => !binding.suspendedAt).map((binding) => binding.name || binding.platform)
  const listedSkills = [
    ...bootstrap.managedSkills.map((skill) => ({ ...skill, scope: 'shared' as const, path: skill.canonicalPath })),
    ...bootstrap.localSkills.map((skill) => ({ ...skill, scope: 'local' as const, path: skill.localPath })),
  ]
  return (
    <Frame title={t(locale, 'skillListTitle')}>
      <Text>{t(locale, 'canonicalFolder')}  <Text color={accent}>{bootstrap.canonicalSkillsDir}</Text></Text>
      <Text>{t(locale, 'connectedPlatforms')}  <Text color={connected.length ? 'green' : 'yellow'}>{connected.join(' · ') || '-'}</Text></Text>
      <Box flexDirection="column" marginTop={1}>
        {listedSkills.length
          ? listedSkills.map((skill, index) => (
            <Text key={`${skill.scope}:${skill.id}`}>
              {String(index + 1).padStart(2, '0')}  <Text bold>{skill.name}</Text>  <Text color={skill.scope === 'local' ? 'yellow' : accent}>[{t(locale, skill.scope === 'local' ? 'localScope' : 'sharedScope')}]</Text>  <Text dimColor>{skill.path}</Text>
            </Text>
          ))
          : <Text dimColor>{t(locale, 'noManagedSkills')}</Text>}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>{t(locale, 'statsHint')}:  askx skills stats</Text>
        <Text dimColor>{t(locale, 'manageHint')}:  askx skills scan / askx skills link / askx platforms list</Text>
      </Box>
    </Frame>
  )
}

/** usage 记录计划视图。 */
export function SkillUsagePlanView({ plan, locale }: { plan: SkillUsagePlan; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'usagePlan')}>
      <Text>{t(locale, 'skillName')}  <Text color={accent}>{plan.skillName}</Text></Text>
      <Text>{t(locale, 'registryRevision')}  #{plan.registryRevision}</Text>
      <Text dimColor>{t(locale, 'planHash')}  {plan.hash}</Text>
    </Frame>
  )
}

/** usage 记录回执视图。 */
export function SkillUsageReceiptView({ receipt, locale }: { receipt: SkillUsageReceipt; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'usageResult')}>
      <Text>{t(locale, 'usageCount')}  <Text color="green">{receipt.usageCount}</Text></Text>
      <Text>{t(locale, 'registryRevision')}  #{receipt.registryRevision}</Text>
    </Frame>
  )
}

/** 系统内置 Skill 修复计划视图。 */
export function SystemSkillRepairPlanView({ plan, locale }: { plan: SystemSkillRepairPlan; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'managerRepairPlan')}>
      <Text>{t(locale, 'systemHealth')}  <Text color="yellow">{plan.health}</Text></Text>
      <Text>{t(locale, 'preserveRegistry')}  <Text color={plan.preserveRegistry ? 'green' : 'yellow'}>{plan.preserveRegistry ? 'YES' : 'NO'}</Text></Text>
      {plan.registryRevision !== undefined && <Text>{t(locale, 'registryRevision')}  #{plan.registryRevision}</Text>}
      <Text dimColor>{t(locale, 'planHash')}  {plan.hash}</Text>
    </Frame>
  )
}

/** 系统内置 Skill 修复回执视图。 */
export function SystemSkillRepairReceiptView({ receipt, locale }: { receipt: SystemSkillRepairReceipt; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'managerRepairResult')}>
      <Text color="green">✓ {receipt.previousHealth}</Text>
      <Text>{t(locale, 'registryRevision')}  #{receipt.manifestRevision}</Text>
      {receipt.warnings.map((warning) => <Text key={warning} color="yellow">! {warning}</Text>)}
    </Frame>
  )
}

/** 本地 Web UI 运行地址视图。 */
export function UiView({ url, locale }: { url: string; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'localUi')}>
      <Text color="green">● {t(locale, 'serverReady')}</Text>
      <Text>{url}</Text>
      <Text dimColor>{t(locale, 'stop')}</Text>
    </Frame>
  )
}
