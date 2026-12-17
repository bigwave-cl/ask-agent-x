import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline/promises'
import type { AskXLocale } from '@askx/core'
import type { ClearModule } from '@askx/module-skills/canonical-source-manager'
import type {
  SkillDecision,
  SkillPlatformId,
  SkillPlatformStatus,
  SkillsScanReport,
} from '@askx/module-skills/skill-types'
import { Box, Text, useInput } from 'ink'
import { useState } from 'react'
import { t } from '../cli-i18n.js'
import { resolveConfirmationInput } from '../confirmation-key.js'
import { createSafeSyncDecisions } from '../skills-command-helpers.js'
import { accent, CheckboxMark, Frame, renderInteractive, unmountActiveInk } from './common-views.js'

/** 交互式平台选择属性。 */
interface PlatformPromptProps {
  /** 当前界面语言。 */
  locale: AskXLocale
  /** 全部供选择的已注册 Agent 平台列表。 */
  platforms: SkillPlatformStatus[]
  /** 完成选择时回传平台 ID 列表。 */
  onComplete: (platforms: SkillPlatformId[] | null) => void
  /** 当前选择用于扫描来源还是建立软链。 */
  mode?: 'scan' | 'link'
  /** 是否允许不选择任何平台继续。 */
  allowEmpty?: boolean
  /** 界面初次打开时默认勾选的平台。 */
  initialSelected?: SkillPlatformId[]
}

/** 基于双层注册表的动态 Ink 平台多选界面。 */
function PlatformPrompt({
  locale,
  platforms,
  onComplete,
  mode = 'scan',
  allowEmpty = false,
  initialSelected,
}: PlatformPromptProps) {
  const options = platforms.map((platform) => ({
    id: platform.id,
    label: platform.overridden
      ? `${platform.name} (${t(locale, 'platformSourceOverride')})`
      : platform.source === 'user'
        ? `${platform.name} (${t(locale, 'platformSourceUser')})`
        : platform.name,
  }))
  const [cursor, setCursor] = useState(0)
  const [selected, setSelected] = useState<SkillPlatformId[]>(() => {
    if (initialSelected) return initialSelected.filter((id) => options.some((opt) => opt.id === id))
    // 默认勾选目录已存在的平台；全部不存在时至少预选全部内置项或全部选项。
    const existing = platforms.filter((entry) => entry.skillsDirExists).map((entry) => entry.id)
    return existing.length ? existing : options.map((option) => option.id)
  })
  const [warning, setWarning] = useState('')

  useInput((input, key) => {
    if (input.toLocaleLowerCase() === 'q' || key.escape) {
      onComplete(null)
      return
    }
    if (!options.length) {
      if (key.return) onComplete(allowEmpty ? [] : null)
      return
    }
    if (key.upArrow) setCursor((current) => (current + options.length - 1) % options.length)
    if (key.downArrow) setCursor((current) => (current + 1) % options.length)
    if (input === ' ') {
      const id = options[cursor]!.id
      setSelected((current) => current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id])
      setWarning('')
    }
    if (key.return) {
      if (!allowEmpty && !selected.length) {
        setWarning(t(locale, 'platformRequired'))
        return
      }
      onComplete(selected)
    }
  })

  return (
    <Frame title={t(locale, mode === 'link' ? 'chooseLinkPlatforms' : 'choosePlatforms')}>
      <Text dimColor>{t(locale, mode === 'link' ? 'linkOnlySelected' : 'scanOnlySelected')}</Text>
      <Box flexDirection="column" marginTop={1}>
        {options.map((option, index) => (
          <Box key={option.id}>
            <Text {...(index === cursor ? { color: accent } : {})}>{index === cursor ? '›' : ' '} </Text>
            <CheckboxMark checked={selected.includes(option.id)} />
            <Text {...(index === cursor ? { color: accent, bold: true } : {})}> {option.label}</Text>
          </Box>
        ))}
      </Box>
      {warning ? <Text color="yellow">! {warning}</Text> : null}
    </Frame>
  )
}

/**
 * 在交互终端中让用户从已注册平台列表中多选目标平台。
 * @param locale 当前语言。
 * @param platforms 可选平台列表。
 * @param mode 扫描还是软链用途。
 * @param allowEmpty 是否允许空选。
 * @param initialSelected 初始默认勾选平台。
 * @returns 用户选择的平台 ID 列表，放弃时返回 null。
 */
export function choosePlatforms(
  locale: AskXLocale,
  platforms: SkillPlatformStatus[],
  mode: 'scan' | 'link' = 'scan',
  allowEmpty = false,
  initialSelected?: SkillPlatformId[],
): Promise<SkillPlatformId[] | null> {
  return new Promise((resolve) => {
    renderInteractive(
      <PlatformPrompt
        locale={locale}
        platforms={platforms}
        mode={mode}
        allowEmpty={allowEmpty}
        {...(initialSelected ? { initialSelected } : {})}
        onComplete={resolve}
      />,
    )
  })
}

/** 交互式 Skill 同步选择属性。 */
interface SkillSyncPromptProps {
  /** 最新只读扫描结果。 */
  report: SkillsScanReport
  /** 当前界面语言。 */
  locale: AskXLocale
  /** 完成选择时回传扫描分组及本地范围。 */
  onComplete: (result: { groupIds: string[]; localGroupIds: string[] } | null) => void
}

/** 扫描完成后的 Skill 多选界面。 */
function SkillSyncPrompt({ report, locale, onComplete }: SkillSyncPromptProps) {
  const safeGroupIds = createSafeSyncDecisions(report).flatMap((decision, index) => decision.kind === 'keep' ? [] : [report.groups[index]!.id])
  const [cursor, setCursor] = useState(0)
  const [selected, setSelected] = useState<string[]>(safeGroupIds)
  const [localGroupIds, setLocalGroupIds] = useState<string[]>(
    report.groups.filter((group) => group.locations.some((location) => location.importScope === 'local')).map((group) => group.id),
  )
  useInput((input, key) => {
    if (input.toLocaleLowerCase() === 'q' || key.escape) {
      onComplete(null)
      return
    }
    if (!report.groups.length) {
      if (key.return) onComplete({ groupIds: [], localGroupIds: [] })
      return
    }
    if (key.upArrow) setCursor((current) => (current + report.groups.length - 1) % report.groups.length)
    if (key.downArrow) setCursor((current) => (current + 1) % report.groups.length)
    if (input === ' ') {
      const group = report.groups[cursor]!
      if (!safeGroupIds.includes(group.id)) return
      setSelected((current) => current.includes(group.id) ? current.filter((id) => id !== group.id) : [...current, group.id])
    }
    if (input.toLocaleLowerCase() === 'l') {
      const group = report.groups[cursor]!
      setLocalGroupIds((current) => current.includes(group.id) ? current.filter((id) => id !== group.id) : [...current, group.id])
    }
    if (key.return) {
      onComplete({ groupIds: selected, localGroupIds })
    }
  })
  return (
    <Frame title={t(locale, 'chooseSkills')}>
      <Text dimColor>{t(locale, 'chooseSkillsHint')}</Text>
      <Box flexDirection="column" marginTop={1}>
        {report.groups.map((group, index) => {
          const safe = safeGroupIds.includes(group.id)
          return (
            <Box key={group.id}>
              <Text {...(index === cursor ? { color: accent } : {})} dimColor={!safe}>{index === cursor ? '›' : ' '} </Text>
              <CheckboxMark checked={selected.includes(group.id)} />
              <Text {...(index === cursor ? { color: accent, bold: true } : {})} dimColor={!safe}>
                {' '}
                {group.name}  [{t(locale, localGroupIds.includes(group.id) ? 'localScope' : 'sharedScope')}]
                {safe ? '' : `  (${t(locale, 'unsafeSkill')})`}
              </Text>
            </Box>
          )
        })}
        {!report.groups.length ? <Text dimColor>—</Text> : null}
      </Box>
    </Frame>
  )
}

/** 等待用户选择本次需要同步的 Skill。 */
export function chooseSkills(report: SkillsScanReport, locale: AskXLocale): Promise<{ groupIds: string[]; localGroupIds: string[] } | null> {
  return new Promise((resolve) => {
    renderInteractive(<SkillSyncPrompt report={report} locale={locale} onComplete={resolve} />)
  })
}

/** 冲突向导当前可选的处理方式。 */
type ConflictAction = 'keep' | 'replace' | 'rename'

/** 交互式冲突处理属性。 */
interface ConflictResolutionPromptProps {
  /** 最新只读扫描结果。 */
  report: SkillsScanReport
  /** 当前界面语言。 */
  locale: AskXLocale
  /** 完成全部冲突决策时回传结果。 */
  onComplete: (decisions: SkillDecision[] | null) => void
}

/** 逐项收集冲突处理决策，退出时放弃整次命令。 */
function ConflictResolutionPrompt({ report, locale, onComplete }: ConflictResolutionPromptProps) {
  const conflicts = report.groups.filter((group) => group.status === 'conflict')
  const actions: Array<{ id: ConflictAction; label: string }> = [
    { id: 'keep', label: t(locale, 'conflictKeep') },
    { id: 'replace', label: t(locale, 'conflictReplace') },
    { id: 'rename', label: t(locale, 'conflictRename') },
  ]
  const [conflictIndex, setConflictIndex] = useState(0)
  const [stage, setStage] = useState<'action' | 'source' | 'rename' | 'summary'>('action')
  const [actionCursor, setActionCursor] = useState(0)
  const [sourceCursor, setSourceCursor] = useState(0)
  const [pendingAction, setPendingAction] = useState<Exclude<ConflictAction, 'keep'>>('replace')
  const [renameValue, setRenameValue] = useState('')
  const [renameWarning, setRenameWarning] = useState('')
  const [decisions, setDecisions] = useState<SkillDecision[]>([])
  const group = conflicts[conflictIndex]
  const sources = group?.locations.filter((location) => location.metadata.valid && !location.broken && location.contentHash) ?? []

  const commitDecision = (decision: SkillDecision) => {
    const next = [...decisions, decision]
    setDecisions(next)
    if (conflictIndex + 1 >= conflicts.length) {
      setStage('summary')
      return
    }
    setConflictIndex((current) => current + 1)
    setActionCursor(0)
    setSourceCursor(0)
    setRenameValue('')
    setRenameWarning('')
    setStage('action')
  }

  useInput((input, key) => {
    if (input.toLocaleLowerCase() === 'q' || key.escape) {
      onComplete(null)
      return
    }
    if (stage === 'summary') {
      if (key.return) onComplete(decisions)
      return
    }
    if (!group) {
      onComplete([])
      return
    }
    if (stage === 'action') {
      if (key.upArrow) setActionCursor((current) => (current + actions.length - 1) % actions.length)
      if (key.downArrow) setActionCursor((current) => (current + 1) % actions.length)
      if (!key.return) return
      const action = actions[actionCursor]!.id
      if (action === 'keep') {
        commitDecision({ kind: 'keep', groupId: group.id })
        return
      }
      setPendingAction(action)
      setSourceCursor(0)
      setStage('source')
      return
    }
    if (stage === 'source') {
      if (input.toLocaleLowerCase() === 'b') {
        setStage('action')
        return
      }
      if (key.upArrow && sources.length) setSourceCursor((current) => (current + sources.length - 1) % sources.length)
      if (key.downArrow && sources.length) setSourceCursor((current) => (current + 1) % sources.length)
      if (!key.return || !sources[sourceCursor]) return
      const source = sources[sourceCursor]!
      if (pendingAction === 'replace') {
        const targetLocationIds = group.locations
          .filter((location) => location.id !== source.id && !location.isRootSkill)
          .map((location) => location.id)
        commitDecision(targetLocationIds.length
          ? { kind: 'replace', sourceLocationId: source.id, targetLocationIds }
          : { kind: 'adopt', sourceLocationId: source.id })
        return
      }
      setRenameValue(`${group.name}-imported`)
      setRenameWarning('')
      setStage('rename')
      return
    }
    if (stage === 'rename') {
      if (input.toLocaleLowerCase() === 'b' && !renameValue) {
        setStage('source')
        return
      }
      if (key.backspace || key.delete) {
        setRenameValue((current) => current.slice(0, -1))
        setRenameWarning('')
        return
      }
      if (key.return) {
        const name = renameValue.trim()
        const valid = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
          && !report.locations.some((location) => location.name === name)
        if (!valid) {
          setRenameWarning(t(locale, 'conflictRenameInvalid'))
          return
        }
        commitDecision({ kind: 'rename-and-adopt', sourceLocationId: sources[sourceCursor]!.id, newName: name })
        return
      }
      if (input && !key.ctrl && !key.meta) {
        setRenameValue((current) => `${current}${input}`)
        setRenameWarning('')
      }
    }
  })

  if (stage === 'summary') {
    return (
      <Frame title={t(locale, 'conflictSummary')}>
        <Text dimColor>{t(locale, 'conflictSourceHint')}</Text>
        <Box flexDirection="column" marginTop={1}>
          {decisions.map((decision, index) => {
            const conflict = conflicts[index]!
            if (decision.kind === 'keep' || decision.kind === 'archive') return <Text key={conflict.id}>✓ {conflict.name}: {t(locale, 'conflictDecisionKeep')}</Text>
            const source = report.locations.find((location) => location.id === decision.sourceLocationId)!
            const sourceLabel = `${source.platform} · ${source.path}`
            const message = decision.kind === 'rename-and-adopt'
              ? t(locale, 'conflictDecisionRename').replace('{source}', sourceLabel).replace('{name}', decision.newName)
              : t(locale, 'conflictDecisionReplace').replace('{source}', sourceLabel)
            return <Text key={conflict.id}>✓ {conflict.name}: {message}</Text>
          })}
        </Box>
      </Frame>
    )
  }

  return (
    <Frame title={t(locale, stage === 'action' ? 'conflictResolution' : 'conflictChooseSource')}>
      <Text bold>{t(locale, 'conflictProgress').replace('{current}', String(conflictIndex + 1)).replace('{total}', String(conflicts.length))} · {group?.name}</Text>
      <Text dimColor>{t(locale, stage === 'action' ? 'conflictActionHint' : 'conflictSourceHint')}</Text>
      {stage === 'action' ? (
        <Box flexDirection="column" marginTop={1}>
          {actions.map((action, index) => <Text key={action.id} {...(index === actionCursor ? { color: accent, bold: true } : {})}>{index === actionCursor ? '›' : ' '} {action.label}</Text>)}
        </Box>
      ) : stage === 'source' ? (
        <Box flexDirection="column" marginTop={1}>
          {sources.map((source, index) => (
            <Box key={source.id} flexDirection="column">
              <Text {...(index === sourceCursor ? { color: accent, bold: true } : {})}>{index === sourceCursor ? '›' : ' '} {source.platform} · {source.metadata.version ?? '—'}</Text>
              <Text dimColor>    {source.path}</Text>
            </Box>
          ))}
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          <Text>{t(locale, 'conflictRenamePrompt')}</Text>
          <Text color={accent}>› {renameValue}█</Text>
          {renameWarning ? <Text color="yellow">! {renameWarning}</Text> : null}
        </Box>
      )}
    </Frame>
  )
}

/** 等待用户逐项解决扫描报告中的内容冲突。 */
export function resolveSkillConflicts(report: SkillsScanReport, locale: AskXLocale): Promise<SkillDecision[] | null> {
  if (!report.groups.some((group) => group.status === 'conflict')) return Promise.resolve([])
  return new Promise((resolve) => {
    renderInteractive(<ConflictResolutionPrompt report={report} locale={locale} onComplete={resolve} />)
  })
}

/** CLI 一键清空的交互配置。 */
export interface ClearConfiguration {
  /** 本次需要清空的模块。 */
  clearModules: ClearModule[]
  /** 清空前是否创建长期备份。 */
  createBackup: boolean
}

/** 一键清空配置选择组件。 */
function ClearConfigurationPrompt({ locale, onComplete }: { locale: AskXLocale; onComplete: (configuration: ClearConfiguration | null) => void }) {
  const options: Array<{ id: ClearModule | 'backup'; label: string }> = [
    { id: 'links', label: t(locale, 'clearModuleLinks') },
    { id: 'skills', label: t(locale, 'clearModuleSkills') },
    { id: 'backup', label: t(locale, 'clearBackupOption') },
  ]
  const [cursor, setCursor] = useState(0)
  const [selected, setSelected] = useState<Array<ClearModule | 'backup'>>(['links', 'skills', 'backup'])
  const [warning, setWarning] = useState('')
  useInput((input, key) => {
    if (input.toLocaleLowerCase() === 'q' || key.escape) return onComplete(null)
    if (key.upArrow) setCursor((current) => (current + options.length - 1) % options.length)
    if (key.downArrow) setCursor((current) => (current + 1) % options.length)
    if (input === ' ') {
      const id = options[cursor]!.id
      setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id])
      setWarning('')
    }
    if (key.return) {
      const clearModules = selected.filter((value): value is ClearModule => value !== 'backup')
      if (!clearModules.length) {
        setWarning(t(locale, 'clearSelectionRequired'))
        return
      }
      onComplete({ clearModules, createBackup: selected.includes('backup') })
    }
  })
  return (
    <Frame title={t(locale, 'clearConfiguration')}>
      <Text dimColor>{t(locale, 'clearConfigurationHint')}</Text>
      <Box flexDirection="column" marginTop={1}>
        {options.map((option, index) => (
          <Box key={option.id}>
            <Text {...(index === cursor ? { color: accent, bold: true } : {})}>{index === cursor ? '›' : ' '} </Text>
            <CheckboxMark checked={selected.includes(option.id)} />
            <Text {...(index === cursor ? { color: accent, bold: true } : {})}> {option.label}</Text>
          </Box>
        ))}
      </Box>
      {warning ? <Text color="yellow">! {warning}</Text> : null}
    </Frame>
  )
}

/** 等待用户完成一键清空第一步配置。 */
export function chooseClearConfiguration(locale: AskXLocale): Promise<ClearConfiguration | null> {
  return new Promise((resolve) => renderInteractive(<ClearConfigurationPrompt locale={locale} onComplete={resolve} />))
}

/**
 * 读取备份名称，直接回车时使用默认名称。
 * @param locale 当前终端语言。
 * @param defaultName 共享层生成的默认名称。
 * @returns 用户确认的备份名称。
 */
export async function chooseBackupName(locale: AskXLocale, defaultName: string): Promise<string> {
  unmountActiveInk()
  process.stdin.resume()
  const inputKeepAlive = setInterval(() => undefined, 1_000)
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const value = (await prompt.question(`${t(locale, 'backupNamePrompt')} (${defaultName}): `)).trim()
    return value || defaultName
  } finally {
    prompt.close()
    clearInterval(inputKeepAlive)
  }
}

/** 将路径编码为 POSIX shell 参数。 */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/** macOS 受保护目录授权提示组件。 */
function MacPrivacyRetryPrompt({
  locale,
  path,
  repeated,
  onComplete,
}: {
  locale: AskXLocale
  path: string
  repeated: boolean
  onComplete: (retry: boolean) => void
}) {
  useInput((input, key) => {
    const confirmed = resolveConfirmationInput(input, { return: key.return, escape: key.escape })
    if (confirmed !== undefined) onComplete(confirmed)
  })
  return (
    <Frame title={t(locale, 'macPrivacyTitle')}>
      <Text color="yellow">! {t(locale, 'macPrivacyDenied').replace('{path}', path)}</Text>
      <Text>{t(locale, repeated ? 'macPrivacyStillDenied' : 'macPrivacyInstructions')}</Text>
      <Text>{t(locale, 'macPrivacyLocalRetry')}</Text>
      <Text color="cyan">askx platforms add --name &quot;My Skills&quot; --dir {shellQuote(path)}</Text>
      <Text dimColor>{t(locale, 'macPrivacyRetry')}</Text>
    </Frame>
  )
}

/** 打开 macOS 系统隐私设置并在终端中询问是否重试。 */
export async function requestMacPrivacyRetry(path: string, locale: AskXLocale, repeated: boolean): Promise<boolean> {
  if (!repeated) {
    const child = spawn('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'], {
      stdio: 'ignore',
    })
    await Promise.race([once(child, 'exit'), once(child, 'error')])
  }
  return new Promise((resolve) => {
    renderInteractive(<MacPrivacyRetryPrompt path={path} locale={locale} repeated={repeated} onComplete={resolve} />)
  })
}
