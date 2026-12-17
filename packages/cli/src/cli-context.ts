import { resolve } from 'node:path'
import { defaultContext, SettingsStore, type AskXLocale, type UserConsent } from '@askx/core'
import { SkillsManager } from '@askx/module-skills'
import type { SkillPlatformId, SkillPlatformStatus } from '@askx/module-skills/skill-types'
import { t, type MessageKey } from './cli-i18n.js'
import { confirmWrite, isInteractiveTerminal } from './ui/common-views.js'

/** CLI 写命令通用参数。 */
export interface CliWriteOptions {
  /** 是否输出机器可读 JSON。 */
  json?: boolean
  /** 非交互模式下显式跳过交互确认。 */
  yes?: boolean
}

/** CLI 各子命令共享的运行时依赖。 */
export interface CliRuntime {
  /** 当前界面语言。 */
  locale: AskXLocale
  /** AskX 共享设置存储。 */
  settingsStore: SettingsStore
  /** Skills 生命周期核心管理实例。 */
  skillsManager: SkillsManager
}

/**
 * 创建隔离且遵循 ASKX_DATA_DIR / HOME 的 CLI 运行时。
 * @param locale 当前会话界面语言。
 * @returns 运行时依赖集合。
 */
export function createCliRuntime(locale: AskXLocale): CliRuntime {
  const ctx = defaultContext()
  return {
    locale,
    settingsStore: new SettingsStore(ctx.dataDir),
    skillsManager: new SkillsManager(ctx),
  }
}

/**
 * 为不可变计划生成带当前时间戳的用户授权凭证。
 * @param plan 包含稳定 hash 的执行计划。
 * @returns Core 校验用 UserConsent。
 */
export function consentFor(plan: { hash: string }): UserConsent {
  return { planHash: plan.hash, confirmedAt: new Date().toISOString() }
}

/** 收集重复传入或逗号分隔的平台标识参数。 */
export function collectPlatform(value: string, previous: string[]): string[] {
  return [...previous, ...value.split(',').map((entry) => entry.trim()).filter(Boolean)]
}

/** 收集重复传入的目录参数。 */
export function collectDirectory(value: string, previous: string[]): string[] {
  return [...previous, value]
}

/**
 * 校验 CLI 传入的平台参数均已在双层注册表中登记。
 * @param values 用户传入的平台参数列表。
 * @param runtime CLI 运行时。
 * @returns 去重后的合法平台标识列表。
 */
export async function parseRegisteredPlatforms(values: string[], runtime: CliRuntime): Promise<SkillPlatformId[]> {
  const { platforms } = await runtime.skillsManager.listPlatforms()
  const registeredIds = new Set(platforms.map((entry) => entry.id))
  const unique = [...new Set(values.map((entry) => entry.trim()).filter(Boolean))]
  if (!unique.length) {
    throw new Error(t(runtime.locale, 'platformRequired'))
  }
  const unknown = unique.find((value) => !registeredIds.has(value))
  if (unknown) {
    throw new Error(t(runtime.locale, 'platformsError').replace('{id}', unknown))
  }
  return unique
}

/**
 * 把命令行遗留 `-d <path>` 参数映射到已注册平台 ID；遇到未注册目录时给出注册引导。
 * @param directories 目录路径列表。
 * @param registered 已注册平台列表。
 * @param locale 当前语言。
 * @returns 匹配到的平台 ID 列表。
 */
export function resolveDirectoriesToPlatformIds(
  directories: string[],
  registered: SkillPlatformStatus[],
  locale: AskXLocale,
): SkillPlatformId[] {
  const byResolvedPath = new Map(registered.map((entry) => [resolve(entry.skillsDir), entry.id]))
  const matched: SkillPlatformId[] = []
  for (const directory of directories) {
    const resolvedPath = resolve(directory)
    const id = byResolvedPath.get(resolvedPath)
    if (!id) {
      throw new Error(t(locale, 'legacyDirectoryRedirectHint').replaceAll('{path}', resolvedPath))
    }
    matched.push(id)
  }
  return [...new Set(matched)]
}

/**
 * 校验当前 CLI 写操作是否取得用户明确授权（交互确认或 --yes）。
 * @param runtime CLI 运行时。
 * @param options 命令写参数（json / yes）。
 * @param planPayload 当需阻断并返回计划时输出给调用方的完整计划。
 * @param messageKey 交互确认时显示的文案键。
 * @returns 是否允许继续执行写入。
 */
export async function authorizeWrite(
  runtime: CliRuntime,
  options: CliWriteOptions,
  planPayload: unknown,
  messageKey: MessageKey = 'confirmApply',
): Promise<boolean> {
  if (options.yes) return true
  if (options.json || !isInteractiveTerminal()) {
    console.log(JSON.stringify({
      error: { code: 'CONFIRMATION_REQUIRED', message: t(runtime.locale, 'confirmationRequired') },
      plan: planPayload,
    }, null, 2))
    process.exitCode = 2
    return false
  }
  return confirmWrite(runtime.locale, messageKey)
}
