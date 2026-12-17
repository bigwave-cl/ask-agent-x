#!/usr/bin/env node
import { defaultContext, SettingsStore } from '@askx/core'
import { Command } from 'commander'
import { registerBridgeCommands } from './bridge-command.js'
import { t } from './cli-i18n.js'
import { createCliRuntime } from './cli-context.js'
import { registerBaseCommands } from './commands/base-command.js'
import { registerPlatformsCommands } from './commands/platforms-command.js'
import { registerSkillsCommands } from './commands/skills-command.js'
import { registerUiCommands } from './commands/ui-command.js'
import { resolveActiveLocale } from './ui/common-views.js'

/** 当前 AskAgent X 发布版本，格式为“年.月日.当日次数”。 */
const ASKX_VERSION = '26.812.1'

/** CLI 主入口。 */
async function main(): Promise<void> {
  const initialSettingsStore = new SettingsStore(defaultContext().dataDir)
  const locale = await resolveActiveLocale(initialSettingsStore)
  if (!locale) return

  const runtime = createCliRuntime(locale)
  const program = new Command()
  program.name('askx').description(t(locale, 'appDescription')).version(ASKX_VERSION)

  registerBaseCommands(program, runtime)
  registerPlatformsCommands(program, runtime)
  registerSkillsCommands(program, runtime)
  registerUiCommands(program, runtime)
  registerBridgeCommands(program, runtime.settingsStore, locale)

  await program.parseAsync()
}

await main()
