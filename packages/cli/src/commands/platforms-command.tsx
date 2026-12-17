import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { PlatformLayout } from '@askx/platform-adapters'
import { userPlatformLayoutSchema } from '@askx/platform-adapters/user-platforms-store'
import { Command } from 'commander'
import { z } from 'zod'
import { authorizeWrite, consentFor, type CliRuntime, type CliWriteOptions } from '../cli-context.js'
import { t } from '../cli-i18n.js'
import { renderStatic } from '../ui/common-views.js'
import { PlatformMutationPlanView, PlatformMutationReceiptView, PlatformsListView } from '../ui/doctor-views.js'

/** CLI 单条导入平台 JSON 项 schema。 */
const cliImportEntrySchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  skillsDir: z.string().min(1),
  layout: userPlatformLayoutSchema.optional(),
})

/** 解析可选的目录布局参数。 */
function parseOptionalLayout(layout?: string): PlatformLayout | undefined {
  if (layout === undefined) return undefined
  return userPlatformLayoutSchema.parse(layout)
}

/**
 * 注册 `askx platforms` 双层平台注册表管理命令。
 * @param program Commander 根命令实例。
 * @param runtime CLI 运行时依赖。
 */
export function registerPlatformsCommands(program: Command, runtime: CliRuntime): void {
  const { locale, skillsManager } = runtime
  const platforms = program.command('platforms').description(t(locale, 'platformsDescription'))

  platforms
    .command('list')
    .description(t(locale, 'platformsListDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .action(async ({ json }: { json?: boolean }) => {
      const snapshot = await skillsManager.listPlatforms()
      if (json) console.log(JSON.stringify(snapshot, null, 2))
      else renderStatic(<PlatformsListView platforms={snapshot.platforms} revision={snapshot.revision} locale={locale} />)
    })

  platforms
    .command('add')
    .description(t(locale, 'platformsAddDescription'))
    .requiredOption('--name <name>', t(locale, 'platformNameOption'))
    .requiredOption('--dir <path>', t(locale, 'platformDirOption'))
    .option('--id <id>', t(locale, 'platformIdOption'))
    .option('--layout <layout>', t(locale, 'platformLayoutOption'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (options: CliWriteOptions & { name: string; dir: string; id?: string; layout?: string }) => {
      const layout = parseOptionalLayout(options.layout)
      const plan = await skillsManager.planUpsertPlatform({
        ...(options.id ? { id: options.id } : {}),
        name: options.name,
        skillsDir: options.dir,
        ...(layout ? { layout } : {}),
      })
      if (!options.json) renderStatic(<PlatformMutationPlanView plan={plan} locale={locale} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const receipt = await skillsManager.applyPlatformMutation(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(receipt, null, 2))
      else renderStatic(<PlatformMutationReceiptView receipt={receipt} locale={locale} />)
    })

  platforms
    .command('edit')
    .description(t(locale, 'platformsEditDescription'))
    .argument('<id>', t(locale, 'platformIdOption'))
    .option('--name <name>', t(locale, 'platformNameOption'))
    .option('--dir <path>', t(locale, 'platformDirOption'))
    .option('--layout <layout>', t(locale, 'platformLayoutOption'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (id: string, options: CliWriteOptions & { name?: string; dir?: string; layout?: string }) => {
      if (options.name === undefined && options.dir === undefined && options.layout === undefined) {
        throw new Error(t(locale, 'platformEditMissingFields'))
      }
      const { platforms: catalog } = await skillsManager.listPlatforms()
      const existing = catalog.find((entry) => entry.id === id)
      const nextName = options.name ?? existing?.name
      const nextDir = options.dir ?? existing?.skillsDir
      if (!nextName || !nextDir) {
        throw new Error(t(locale, 'platformsError').replace('{id}', id))
      }
      const layout = parseOptionalLayout(options.layout) ?? existing?.layout
      const plan = await skillsManager.planUpsertPlatform({
        id,
        name: nextName,
        skillsDir: nextDir,
        ...(layout ? { layout } : {}),
      })
      if (!options.json) renderStatic(<PlatformMutationPlanView plan={plan} locale={locale} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const receipt = await skillsManager.applyPlatformMutation(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(receipt, null, 2))
      else renderStatic(<PlatformMutationReceiptView receipt={receipt} locale={locale} />)
    })

  platforms
    .command('remove')
    .description(t(locale, 'platformsRemoveDescription'))
    .argument('<id>', t(locale, 'platformIdOption'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (id: string, options: CliWriteOptions) => {
      const plan = await skillsManager.planRemovePlatform(id)
      if (!options.json) renderStatic(<PlatformMutationPlanView plan={plan} locale={locale} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const receipt = await skillsManager.applyPlatformMutation(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(receipt, null, 2))
      else renderStatic(<PlatformMutationReceiptView receipt={receipt} locale={locale} />)
    })

  platforms
    .command('reset')
    .description(t(locale, 'platformsResetDescription'))
    .argument('<id>', t(locale, 'platformIdOption'))
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (id: string, options: CliWriteOptions) => {
      const plan = await skillsManager.planRemovePlatform(id)
      if (!options.json) renderStatic(<PlatformMutationPlanView plan={plan} locale={locale} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const receipt = await skillsManager.applyPlatformMutation(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(receipt, null, 2))
      else renderStatic(<PlatformMutationReceiptView receipt={receipt} locale={locale} />)
    })

  platforms
    .command('import')
    .description(t(locale, 'platformsImportDescription'))
    .argument('<file>')
    .option('--json', t(locale, 'jsonDescription'))
    .option('-y, --yes', t(locale, 'yesDescription'))
    .action(async (filePath: string, options: CliWriteOptions) => {
      const parsedJson: unknown = JSON.parse(await readFile(resolve(filePath), 'utf8'))
      const rawEntries = Array.isArray(parsedJson)
        ? parsedJson
        : parsedJson && typeof parsedJson === 'object' && Array.isArray((parsedJson as { platforms?: unknown }).platforms)
          ? (parsedJson as { platforms: unknown[] }).platforms
          : null
      if (!rawEntries) {
        throw new Error(t(locale, 'platformImportInvalidJson'))
      }
      const entries = z.array(cliImportEntrySchema).parse(rawEntries)
      const plan = await skillsManager.planImportPlatforms(entries)
      if (!options.json) renderStatic(<PlatformMutationPlanView plan={plan} locale={locale} />)
      if (!await authorizeWrite(runtime, options, plan)) return
      const receipt = await skillsManager.applyPlatformMutation(plan, consentFor(plan))
      if (options.json) console.log(JSON.stringify(receipt, null, 2))
      else renderStatic(<PlatformMutationReceiptView receipt={receipt} locale={locale} />)
    })
}
