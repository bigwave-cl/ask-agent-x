import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ClearModule } from '@askx/module-skills/canonical-source-manager'
import { detectRegisteredPlatforms } from '@askx/platform-adapters/platform-registry'
import { stopUi } from '@askx/web/server'
import { Command } from 'commander'
import { authorizeWrite, consentFor, type CliRuntime, type CliWriteOptions } from '../cli-context.js'
import { t } from '../cli-i18n.js'
import { createUninstallInvocation, packageManagerFromInstallPath, readInstallRecord } from '../install-manager.js'
import { isInteractiveTerminal, NoticeView, renderStatic } from '../ui/common-views.js'
import { DoctorView } from '../ui/doctor-views.js'
import { chooseBackupName, chooseClearConfiguration } from '../ui/skills-prompts.js'
import { CanonicalClearResultView, CanonicalPlanView } from '../ui/skills-views.js'

/**
 * 注册基础诊断、全局清空与全局卸载命令。
 * @param program Commander 根命令实例。
 * @param runtime CLI 运行时依赖。
 */
export function registerBaseCommands(program: Command, runtime: CliRuntime): void {
  const { locale, skillsManager } = runtime

  program
    .command('doctor')
    .description(t(locale, 'doctorDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .action(async ({ json }: { json?: boolean }) => {
      const detections = await detectRegisteredPlatforms({
        homeDir: skillsManager.context.homeDir,
        dataDir: skillsManager.context.dataDir,
        includeShared: true,
      })
      if (json) console.log(JSON.stringify(detections, null, 2))
      else renderStatic(<DoctorView detections={detections} locale={locale} />)
    })

  program
    .command('clear')
    .description(t(locale, 'clearDescription'))
    .option('--links', t(locale, 'clearLinksDescription'))
    .option('--skills', t(locale, 'clearSkillsDescription'))
    .option('--backup-name <name>', t(locale, 'backupNameDescription'))
    .option('--no-backup', t(locale, 'noBackupDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (options: CliWriteOptions & { links?: boolean; skills?: boolean; backup?: boolean; backupName?: string }) => {
      if (options.backup === false && options.backupName) {
        const message = t(locale, 'backupOptionConflict')
        if (options.json) console.log(JSON.stringify({ error: { code: 'BACKUP_OPTION_CONFLICT', message } }, null, 2))
        else renderStatic(<NoticeView title={t(locale, 'clearConfiguration')} message={message} />)
        process.exitCode = 2
        return
      }
      const hasConfigurationArguments = process.argv.slice(2).some((argument) => ['--links', '--skills', '--backup-name', '--no-backup'].includes(argument) || argument.startsWith('--backup-name='))
      let clearModules: ClearModule[] = options.links || options.skills
        ? [...(options.links ? ['links' as const] : []), ...(options.skills ? ['skills' as const] : [])]
        : ['links' as const, 'skills' as const]
      let createBackup = options.backup !== false
      let backupName = options.backupName
      if (isInteractiveTerminal() && !options.json && !options.yes && !hasConfigurationArguments) {
        const configuration = await chooseClearConfiguration(locale)
        if (!configuration) {
          renderStatic(<NoticeView title={t(locale, 'clearConfiguration')} message={t(locale, 'cancelled')} />)
          return
        }
        clearModules = configuration.clearModules
        createBackup = configuration.createBackup
        if (createBackup) backupName = await chooseBackupName(locale, await skillsManager.suggestCanonicalBackupLabel())
      }
      const plan = await skillsManager.planCanonicalSource('clear', undefined, clearModules, createBackup, backupName)
      if (!options.json) renderStatic(<CanonicalPlanView plan={plan} locale={locale} title={t(locale, 'clearPlan')} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const receipt = await skillsManager.applyCanonicalSource(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(receipt, null, 2))
      else renderStatic(<CanonicalClearResultView receipt={receipt} locale={locale} />)
    })

  program
    .command('uninstall')
    .description(t(locale, 'uninstallDescription'))
    .action(async () => {
      const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
      const installRecord = await readInstallRecord(skillsManager.context.dataDir)
      const recordedPackageManager = installRecord && resolve(installRecord.packageDirectory) === packageDirectory
        ? installRecord.packageManager
        : undefined
      const packageManager = recordedPackageManager ?? packageManagerFromInstallPath(packageDirectory)
      if (!packageManager) throw new Error(t(locale, 'uninstallSourceOnly'))
      await stopUi()
      const invocation = createUninstallInvocation(packageManager)
      const child = spawn(invocation.command, invocation.args, {
        stdio: 'inherit',
        windowsHide: true,
      })
      const [code] = await once(child, 'exit')
      if (code !== 0) throw new Error(`${t(locale, 'uninstallFailed')} (${code ?? 1})`)
    })
}
