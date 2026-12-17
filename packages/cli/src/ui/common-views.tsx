import type { AskXLocale, SettingsStore } from '@askx/core'
import { Box, render as inkRender, Text, useInput } from 'ink'
import { useState, type ReactNode } from 'react'
import { t, type MessageKey } from '../cli-i18n.js'
import { resolveConfirmationInput } from '../confirmation-key.js'

/** AskX 终端主题高亮色。 */
export const accent = '#d7ff3f'

/** 当前终端中尚未卸载的 Ink 实例。 */
let activeInkInstance: ReturnType<typeof inkRender> | undefined

/**
 * 判断当前是否运行在完整交互式 TTY 终端中。
 * @returns stdin 与 stdout 均连接真实终端时返回 true。
 */
export function isInteractiveTerminal(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY)
}

/**
 * 卸载当前活动的 Ink 渲染实例并释放键盘输入监听。
 */
export function unmountActiveInk(): void {
  activeInkInstance?.unmount()
  activeInkInstance = undefined
}

/**
 * 渲染交互式 Ink 视图并在切换前清理上一实例。
 * @param node 要展示的 React 节点。
 * @returns 当前活动的 Ink 实例。
 */
export function renderInteractive(node: ReactNode): ReturnType<typeof inkRender> {
  unmountActiveInk()
  activeInkInstance = inkRender(node)
  return activeInkInstance
}

/**
 * 渲染一次性静态视图并在输出刷新后立即卸载，防止非交互模式进程挂起。
 * @param node 要输出到终端的 React 节点。
 */
export function renderStatic(node: ReactNode): void {
  unmountActiveInk()
  const instance = inkRender(node)
  instance.unmount()
}

/** 统一带边框的 AskAgent X 终端框架组件。 */
export function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="bold" borderColor={accent} paddingX={1} marginBottom={1}>
        <Text bold color={accent}>ASKAGENT X</Text>
        <Text dimColor>  /  {title.toUpperCase()}</Text>
      </Box>
      {children}
    </Box>
  )
}

/** 状态圆点与双语文案指示器。 */
export function State({ value, locale }: { value: 'ready' | 'blocked' | 'not found' | 'ok' | 'warning'; locale: AskXLocale }) {
  const color = value === 'ready' || value === 'ok' ? 'green' : value === 'blocked' || value === 'warning' ? 'yellow' : 'gray'
  const key = value === 'not found' ? 'notFound' : value
  return <Text color={color}>● {t(locale, key)}</Text>
}

/** 高对比度多选标记组件。 */
export function CheckboxMark({ checked }: { checked: boolean }) {
  return checked
    ? <Text backgroundColor={accent} color="black" bold> ✓ </Text>
    : <Text dimColor> □ </Text>
}

/** 通用单条通知视图。 */
export function NoticeView({ title, message }: { title: string; message: string }) {
  return <Frame title={title}><Text color="yellow">◆ {message}</Text></Frame>
}

/** 交互式写计划确认界面属性。 */
interface ConfirmationPromptProps {
  /** 当前界面语言。 */
  locale: AskXLocale
  /** 确认提示文案键。 */
  messageKey: MessageKey
  /** 用户按键决定后的回调。 */
  onComplete: (confirmed: boolean) => void
}

/** Skills / 平台写操作确认界面。 */
export function ConfirmationPrompt({ locale, messageKey, onComplete }: ConfirmationPromptProps) {
  useInput((input, key) => {
    const confirmed = resolveConfirmationInput(input, { return: key.return, escape: key.escape })
    if (confirmed !== undefined) onComplete(confirmed)
  })
  return (
    <Frame title={t(locale, messageKey)}>
      <Text>{t(locale, messageKey)}</Text>
      <Text dimColor>{t(locale, 'confirmKeys')}</Text>
    </Frame>
  )
}

/** 等待用户在交互式终端确认当前计划。 */
export function confirmWrite(locale: AskXLocale, messageKey: MessageKey = 'confirmApply'): Promise<boolean> {
  return new Promise((resolve) => {
    renderInteractive(<ConfirmationPrompt locale={locale} messageKey={messageKey} onComplete={resolve} />)
  })
}

/** 首次启动语言选择界面。 */
function InitialLanguagePrompt({ onComplete }: { onComplete: (locale: AskXLocale | null) => void }) {
  const options: Array<{ id: AskXLocale; label: string }> = [
    { id: 'zh-CN', label: '简体中文' },
    { id: 'en', label: 'English' },
  ]
  const [cursor, setCursor] = useState(0)
  useInput((input, key) => {
    if (input.toLocaleLowerCase() === 'q' || key.escape) return onComplete(null)
    if (key.upArrow) setCursor((current) => (current + options.length - 1) % options.length)
    if (key.downArrow) setCursor((current) => (current + 1) % options.length)
    if (key.return) onComplete(options[cursor]!.id)
  })
  return (
    <Frame title="LANGUAGE / 语言">
      <Text dimColor>请选择语言 / Choose your language · Enter 确认 / Confirm · Esc/Q 取消 / Cancel</Text>
      <Box flexDirection="column" marginTop={1}>
        {options.map((option, index) => (
          <Text key={option.id} {...(index === cursor ? { color: accent, bold: true } : {})}>
            {index === cursor ? '›' : ' '} {option.label}
          </Text>
        ))}
      </Box>
    </Frame>
  )
}

/** 交互选择首次 CLI 界面语言。 */
function chooseInitialLanguage(): Promise<AskXLocale | null> {
  return new Promise((resolve) => renderInteractive(<InitialLanguagePrompt onComplete={resolve} />))
}

/**
 * 解析当前 CLI 生效语言；首次交互式运行时提示用户选择并写入共享设置。
 * @param settingsStore 共享设置存储。
 * @returns 用户使用的语言；取消首次选择时返回 null。
 */
export async function resolveActiveLocale(settingsStore: SettingsStore): Promise<AskXLocale | null> {
  const settings = await settingsStore.read()
  if (settings.cliLocale) return settings.cliLocale
  if (!isInteractiveTerminal() || process.argv.includes('--json')) return 'zh-CN'
  const selected = await chooseInitialLanguage()
  if (!selected) return null
  await settingsStore.update({ cliLocale: selected }, { source: 'cli', expectedRevision: settings.revision })
  unmountActiveInk()
  return selected
}
