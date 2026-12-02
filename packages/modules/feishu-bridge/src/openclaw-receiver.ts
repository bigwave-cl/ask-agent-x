import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { BridgeConfig } from '@askx/core'
import { getFeishuImportAccounts } from '@askx/core/bridge-credentials'
import { z } from 'zod'

/** 本机 OpenClaw 对相同应用的接收状态。 */
export type OpenClawReceiverStatus = 'conflict' | 'clear' | 'unknown'

/** 默认 OpenClaw 配置文件。 */
const configPath = join(homedir(), '.openclaw', 'openclaw.json')
/** 仅在本机默认网关上执行查询和接管。 */
const gatewayConfig = z.object({ gateway: z.object({ mode: z.literal('local').optional(), port: z.number().int().min(1).max(65535).default(18789) }).default({}) })
/** 网关探测结果中的飞书账户。 */
const accountSchema = z.object({
  accountId: z.string().min(1),
  appId: z.string().optional(),
  enabled: z.boolean().optional(),
  running: z.boolean().optional(),
  connected: z.boolean().optional(),
  restartPending: z.boolean().optional(),
  configured: z.boolean().optional(),
})
/** 网关状态协议。 */
const channelsStatusSchema = z.object({
  channelAccounts: z.object({ feishu: z.array(accountSchema).optional() }),
  channels: z.object({ feishu: z.object({ configured: z.boolean().optional() }).optional() }),
})
/** 网关端口关闭的协议响应。 */
const closedGatewaySchema = z.object({
  error: z.object({ type: z.literal('gateway_transport_error'), kind: z.literal('closed'), reason: z.string() }),
  gateway: z.object({ urlSource: z.literal('local loopback') }),
})
/** 读状态时避免频繁启动 OpenClaw CLI。 */
const ttl = 10_000
/** 供状态轮询共享的已完成探测和在途探测。 */
const probes = new Map<string, { expires: number, result: Promise<OpenClawReceiverStatus> }>()
/** 调用 CLI 时限制捕获的输出，且不传递外部错误正文。 */
const execute = promisify(execFile)

/** 根据 Relay 现有规则读取非敏感应用标识。 */
export async function resolveReceiverAppId(feishu: BridgeConfig['feishu']): Promise<string | null> {
  if (feishu.appId) return feishu.appId
  if (feishu.source !== 'openclaw') return null
  const accounts = await getFeishuImportAccounts().catch(() => [])
  return accounts.length === 1 ? accounts[0]!.appId : null
}

/** 读取本机默认网关的已配置端口。 */
export async function getLocalOpenClawPort(): Promise<number | null> {
  if (['OPENCLAW_CONFIG_PATH', 'OPENCLAW_STATE_DIR', 'OPENCLAW_PROFILE', 'OPENCLAW_HOME', 'OPENCLAW_GATEWAY_URL', 'OPENCLAW_GATEWAY_PORT'].some(name => process.env[name]?.trim())) {
    throw new Error('The OpenClaw gateway profile cannot be confirmed as local and default')
  }
  try {
    const config = gatewayConfig.safeParse(JSON.parse(await readFile(configPath, 'utf8')))
    if (!config.success) throw new Error('The OpenClaw gateway profile cannot be confirmed as local and default')
    return config.data.gateway.port
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('Could not verify the local OpenClaw configuration')
  }
}

/** 经本机 OpenClaw CLI 调用固定白名单内的网关 RPC。 */
export async function callLocalOpenClaw(
  port: number,
  method: 'channels.status' | 'config.get' | 'config.patch',
  params: Record<string, unknown> = {},
): Promise<unknown> {
  /** 网关 RPC 超时与 CLI 启动开销分别计时。 */
  const timeout = method === 'config.patch' ? 8_000 : method === 'channels.status' ? 4_000 : 2_000
  const args = ['gateway', 'call', method, '--port', String(port), '--json', '--timeout', String(timeout), '--params', JSON.stringify(params)]
  const env = { ...process.env, PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':') }
  /** 状态查询的本机 CLI 冷启动实测可超过 6 秒，留足进程级余量。 */
  const processTimeout = timeout + (method === 'channels.status' ? 6_000 : 2_000)
  let stdout: string
  try {
    ({ stdout } = await execute('openclaw', args, { env, maxBuffer: 4 * 1024 * 1024, timeout: processTimeout }))
  } catch (error) {
    const output = (error as { stdout?: string }).stdout
    if (!output) throw new Error('Could not query the local OpenClaw gateway')
    stdout = output
  }
  try {
    return JSON.parse(stdout)
  } catch {
    throw new Error('The local OpenClaw gateway returned an invalid response')
  }
}

/** 用网关报告的账户身份和生命周期判断长连接占用。 */
export async function inspectOpenClawReceiver(port: number, appId: string): Promise<{ status: OpenClawReceiverStatus, accountId?: string }> {
  const result = await callLocalOpenClaw(port, 'channels.status', { probe: false })
  const closed = closedGatewaySchema.safeParse(result)
  if (closed.success && new RegExp(`\\bECONNREFUSED (?:127\\.0\\.0\\.1|::1):${port}\\b`).test(closed.data.error.reason)) return { status: 'clear' }
  const parsed = channelsStatusSchema.safeParse(result)
  if (!parsed.success) return { status: 'unknown' }
  const accounts = parsed.data.channelAccounts.feishu
  if (!accounts) return { status: parsed.data.channels.feishu ? 'unknown' : 'clear' }
  const matching = accounts.filter(account => account.appId === appId)
  if (matching.length > 1) return { status: 'unknown' }
  // 已停用账号仍可显示已配置，待重启标记也可能来自停用前的状态。
  const active = matching.find(account => account.running || account.connected ||
    (account.enabled !== false && account.restartPending))
  if (active) return { status: 'conflict', accountId: active.accountId }
  const unresolved = accounts.some(account =>
    account.enabled !== false && account.configured !== false &&
    (!account.appId || (account.appId === appId && account.running !== false)),
  )
  return { status: unresolved ? 'unknown' : 'clear' }
}

/** 查询同一飞书应用是否由本机 OpenClaw 接收。 */
export async function getOpenClawReceiverStatus(feishu: BridgeConfig['feishu'], options: { fresh?: boolean } = {}): Promise<OpenClawReceiverStatus> {
  const appId = await resolveReceiverAppId(feishu)
  if (!appId) return 'unknown'
  const cached = probes.get(appId)
  if (!options.fresh && cached && cached.expires > Date.now()) return cached.result
  const result = getLocalOpenClawPort()
    .then(async port => port === null ? 'clear' as const : (await inspectOpenClawReceiver(port, appId)).status)
    .catch(() => 'unknown' as const)
  probes.set(appId, { expires: Date.now() + ttl, result })
  return result
}
