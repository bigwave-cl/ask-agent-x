import { readFile } from 'node:fs/promises'
import { Command } from 'commander'
import { bridgeConfigSchema, defaultBridgeConfig, ModuleRegistry, type AskXConfig, type AskXLocale, type SettingsPatch, SettingsStore } from '@askx/core'
import { createFeishuBridgeModule } from '@askx/module-feishu-bridge'
import { BridgeServiceManager, type BridgeServiceStatus } from '@askx/module-feishu-bridge/service-manager'

/** 简体中文和英文的飞书收发状态。 */
const messagingLabels = {
  unknown: ['状态未知', 'Status unknown'],
  connecting: ['正在连接', 'Connecting'],
  reconnecting: ['正在重连', 'Reconnecting'],
  unverified: ['已连接，等待验证收发', 'Connected, messaging not yet verified'],
  verified: ['消息收发已验证', 'Messaging verified'],
  send_failed: ['消息发送失败', 'Message failed to send'],
  failed: ['连接失败', 'Connection failed'],
  conflict: ['消息接收端冲突', 'Receiver conflict'],
  ownership_unknown: ['暂时无法检查接收端', 'Receiver check unavailable'],
} satisfies Record<BridgeServiceStatus['messagingStatus'], [string, string]>

/** 注册 bridge 独立模块的 CLI 命令树。 */
export function registerBridgeCommands(program: Command, settingsStore: SettingsStore, locale: AskXLocale): ModuleRegistry {
  const manager = new BridgeServiceManager({ read: () => settingsStore.read() })
  const moduleRegistry = new ModuleRegistry()
  const bridgeModule = createFeishuBridgeModule(manager)
  moduleRegistry.register(bridgeModule)
  const bridge = program.command('bridge').description(locale === 'zh-CN' ? '管理 Feishu-Codex 桥接模块' : 'Manage the Feishu-Codex bridge module')
  const output = (value: unknown, json: boolean): void => {
    if (json) console.log(JSON.stringify(value, null, 2))
    else console.log(renderHuman(value, locale))
  }
  const requireConfirmation = (yes: boolean | undefined): void => {
    if (!yes) throw new Error(locale === 'zh-CN' ? '桥接写操作需要 --yes 明确确认。' : 'Bridge write actions require explicit --yes confirmation.')
  }

  const service = bridge.command('service').description(locale === 'zh-CN' ? '控制桥接服务生命周期' : 'Control bridge service lifecycle')
  /** 输出同一份后端状态，按需附上终端可读文案。 */
  const outputStatus = async (json: boolean | undefined): Promise<void> => {
    /** 本次读取的进程和收发快照。 */
    const status = await manager.status()
    if (json) return output(status, true)
    /** 双语文案对应的索引。 */
    const language = locale === 'zh-CN' ? 0 : 1
    /** 现有进程状态摘要。 */
    const runtime = `${language === 0 ? '桥接状态' : 'Bridge status'}: ${status.runtimeStatus}${status.lastError ? ` · ${status.lastError}` : ''}`
    console.log(`${runtime}\n${language === 0 ? '飞书收发' : 'Feishu messaging'}: ${messagingLabels[status.messagingStatus][language]}`)
  }
  service.command('status').option('--json').action(({ json }: { json?: boolean }) => outputStatus(json))
  for (const action of ['start', 'stop', 'restart', 'update'] as const) {
    service.command(action).option('--json').option('--yes').action(async ({ json, yes }: { json?: boolean; yes?: boolean }) => {
      requireConfirmation(yes)
      const current = await settingsStore.read()
      const plan = await bridgeModule.plan(action, { expectedRevision: current.revision })
      await bridgeModule.apply(plan, { planHash: plan.hash, confirmedAt: new Date().toISOString() })
      await outputStatus(json)
    })
  }
  service.command('logs').option('--json').option('--tail <lines>').action(async ({ json, tail }: { json?: boolean; tail?: string }) => {
    const config = await settingsStore.read()
    const file = `${config.bridge.paths.stateDir}/bridge.log`
    let lines: string[] = []
    try { lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const count = Math.min(Math.max(Number.parseInt(tail ?? '40', 10) || 40, 1), 500)
    output({ file, lines: lines.slice(-count) }, Boolean(json))
  })

  const config = bridge.command('config').description(locale === 'zh-CN' ? '读取和更新桥接配置' : 'Read and update bridge configuration')
  config.command('show').option('--json').action(async ({ json }: { json?: boolean }) => {
    const current = await settingsStore.read()
    output({ revision: current.revision, bridge: current.bridge }, Boolean(json))
  })
  config.command('validate').option('--json').action(async ({ json }: { json?: boolean }) => {
    const current = await settingsStore.read()
    output({ valid: true, revision: current.revision, bridge: current.bridge }, Boolean(json))
  })
  config.command('set').requiredOption('--patch <json>').option('--revision <revision>').option('--json').option('--yes').action(async ({ patch, revision, json, yes }: { patch: string; revision?: string; json?: boolean; yes?: boolean }) => {
    requireConfirmation(yes)
    const current = await settingsStore.read()
    const parsed = JSON.parse(patch) as SettingsPatch['bridge']
    const updated = await settingsStore.update({ bridge: parsed } as SettingsPatch, { source: 'cli', expectedRevision: revision === undefined ? current.revision : Number(revision) })
    output({ revision: updated.revision, bridge: updated.bridge }, Boolean(json))
  })
  config.command('import').requiredOption('--file <path>').option('--json').option('--yes').action(async ({ file, json, yes }: { file: string; json?: boolean; yes?: boolean }) => {
    requireConfirmation(yes)
    const imported = JSON.parse(await readFile(file, 'utf8')) as Partial<AskXConfig> & { bridge?: SettingsPatch['bridge'] }
    const current = await settingsStore.read()
    const patch = imported.bridge ? bridgeConfigSchema.parse(imported.bridge) : legacyBridgePatch(imported)
    const updated = await settingsStore.update({ bridge: patch } as SettingsPatch, { source: 'cli', expectedRevision: current.revision })
    output({ revision: updated.revision, bridge: updated.bridge }, Boolean(json))
  })

  const workTime = bridge.command('work-time').description(locale === 'zh-CN' ? '设置桥接工作时间' : 'Configure bridge work time')
  workTime.command('show').option('--json').action(async ({ json }: { json?: boolean }) => {
    const current = await settingsStore.read()
    output({ revision: current.revision, workTime: current.bridge.workTime }, Boolean(json))
  })
  workTime.command('set').requiredOption('--mode <mode>').option('--window <window>').option('--revision <revision>').option('--json').option('--yes').action(async ({ mode, window, revision, json, yes }: { mode: 'windows' | 'always'; window?: string; revision?: string; json?: boolean; yes?: boolean }) => {
    requireConfirmation(yes)
    if (mode !== 'windows' && mode !== 'always') throw new Error('mode must be windows or always')
    const current = await settingsStore.read()
    const windowValue = window ?? '09:00-19:00'
    const parsedWindow = (() => {
      if (mode === 'always') return undefined
      const value = windowValue
      const [start, end] = value.split('-')
      if (!start || !end) throw new Error(`Invalid work time window: ${value}`)
      return { start, end }
    })()
    const updated = await settingsStore.update({ bridge: { workTime: { mode, window: parsedWindow, outsideWindow: 'stop-service' } } } as SettingsPatch, { source: 'cli', expectedRevision: revision === undefined ? current.revision : Number(revision) })
    output({ revision: updated.revision, workTime: updated.bridge.workTime }, Boolean(json))
  })
  return moduleRegistry
}

/** 将旧 bundle 的 config.json 归一化为 Core bridge 配置补丁。 */
function legacyBridgePatch(imported: Partial<AskXConfig> & Record<string, unknown>): SettingsPatch['bridge'] {
  const defaults = defaultBridgeConfig()
  const paths = imported.paths && typeof imported.paths === 'object' ? imported.paths as Record<string, unknown> : {}
  return bridgeConfigSchema.parse({
    service: defaults.service,
    workTime: defaults.workTime,
    feishu: {
      source: defaults.feishu.source,
      botAppId: imported.botAppId,
      registrationOwnerOpenId: imported.registrationOwnerOpenId,
    },
    paths: {
      codexBinary: typeof imported.codexBinary === 'string' ? imported.codexBinary : typeof paths.codexBinary === 'string' ? paths.codexBinary : defaults.paths.codexBinary,
      stateDir: typeof imported.stateDir === 'string' ? imported.stateDir : typeof paths.stateDir === 'string' ? paths.stateDir : defaults.paths.stateDir,
      codexHome: typeof imported.codexHome === 'string' ? imported.codexHome : typeof paths.codexHome === 'string' ? paths.codexHome : defaults.paths.codexHome,
    },
  })
}

function renderHuman(value: unknown, locale: AskXLocale): string {
  if (typeof value !== 'object' || value === null) return String(value)
  const record = value as Record<string, unknown>
  if ('workTime' in record) return `${locale === 'zh-CN' ? '工作时间' : 'Work time'}: ${JSON.stringify(record.workTime)}`
  if ('bridge' in record) return `${locale === 'zh-CN' ? '配置版本' : 'Config revision'}: ${String(record.revision)}`
  if ('lines' in record) return (record.lines as string[]).join('\n')
  return JSON.stringify(value, null, 2)
}

/** 提供 CLI 测试使用的默认 bridge 配置。 */
export function defaultBridgePatch(): SettingsPatch['bridge'] {
  return defaultBridgeConfig()
}
