import type { AskXLocale } from '@askx/core'
import type { PlatformMutationPlan, PlatformMutationReceipt } from '@askx/module-skills/platform-config-manager'
import type { SkillPlatformStatus } from '@askx/module-skills/skill-types'
import type { PlatformDetection } from '@askx/platform-adapters'
import { Box, Text } from 'ink'
import { t } from '../cli-i18n.js'
import { accent, Frame, State } from './common-views.js'

/** 返回平台来源对应的本地化标签。 */
function formatSourceTag(locale: AskXLocale, entry: { source: 'builtin' | 'user'; overridden?: boolean | undefined }): string {
  if (entry.overridden) return t(locale, 'platformSourceOverride')
  return t(locale, entry.source === 'user' ? 'platformSourceUser' : 'platformSourceBuiltin')
}

/** `askx doctor` 命令的终端诊断视图（展示内建共享目录、内建 Agent 与用户自定义平台）。 */
export function DoctorView({ detections, locale }: { detections: PlatformDetection[]; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'doctor')}>
      {detections.map((platform) => {
        const state = platform.linkSupported ? 'ready' : 'blocked'
        return (
          <Box key={platform.id} flexDirection="column" marginBottom={1}>
            <Box gap={2}>
              <Text bold>{platform.name.padEnd(20)}</Text>
              <Text dimColor>[{formatSourceTag(locale, platform)}]</Text>
              <State value={state} locale={locale} />
              <Text dimColor>{platform.installed ? platform.version ?? '' : t(locale, 'notFound')}</Text>
            </Box>
            <Text dimColor>  {platform.id} · {platform.skillsDir}</Text>
            {platform.notes.map((note) => <Text key={note} color="yellow">  ↳ {note}</Text>)}
          </Box>
        )
      })}
    </Frame>
  )
}

/** `askx platforms list` 命令的已注册平台列表视图。 */
export function PlatformsListView({
  platforms,
  revision,
  locale,
}: {
  platforms: SkillPlatformStatus[]
  revision: number
  locale: AskXLocale
}) {
  return (
    <Frame title={t(locale, 'platforms')}>
      <Text dimColor>{t(locale, 'revision')}  #{revision}</Text>
      <Box flexDirection="column" marginTop={1}>
        {platforms.map((platform) => (
          <Box key={platform.id} flexDirection="column" marginBottom={1}>
            <Box gap={2}>
              <Text color={accent} bold>{platform.id.padEnd(18)}</Text>
              <Text bold>{platform.name}</Text>
              <Text dimColor>[{formatSourceTag(locale, platform)} · {platform.layout}]</Text>
              <State value={platform.linkSupported ? 'ready' : 'blocked'} locale={locale} />
            </Box>
            <Text dimColor>  {platform.skillsDir}  ({platform.skillsPathKind})</Text>
          </Box>
        ))}
      </Box>
    </Frame>
  )
}

/** `askx platforms` 写计划确认前的终端预览视图。 */
export function PlatformMutationPlanView({ plan, locale }: { plan: PlatformMutationPlan; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'platformMutationPlanTitle')}>
      <Text dimColor>{t(locale, 'planHash')}  {plan.hash}</Text>
      <Text>{t(locale, 'operations')}  <Text color="yellow">{plan.action}</Text></Text>
      <Box flexDirection="column" marginTop={1}>
        {plan.changes.map((change) => (
          <Box key={change.id} flexDirection="column" marginBottom={1}>
            <Text>
              → <Text color={accent} bold>{change.id}</Text>  {change.name}  <Text dimColor>[{change.kind} · {change.layout}]</Text>
            </Text>
            <Text dimColor>    {change.skillsDir}  ({t(locale, 'platformDiscoveredSkills')}: {change.discoveredSkillCount})</Text>
          </Box>
        ))}
      </Box>
    </Frame>
  )
}

/** `askx platforms` 执行完成后的回执视图。 */
export function PlatformMutationReceiptView({ receipt, locale }: { receipt: PlatformMutationReceipt; locale: AskXLocale }) {
  return (
    <Frame title={t(locale, 'platformMutationResultTitle')}>
      <Text color="green">✓ {receipt.action}  ·  {t(locale, 'revision')} #{receipt.userPlatformsRevision}</Text>
      <Box flexDirection="column" marginTop={1}>
        {receipt.changes.map((change) => (
          <Text key={change.id}>· {change.id}  ({change.name})  →  <Text dimColor>{change.skillsDir}</Text></Text>
        ))}
      </Box>
    </Frame>
  )
}
