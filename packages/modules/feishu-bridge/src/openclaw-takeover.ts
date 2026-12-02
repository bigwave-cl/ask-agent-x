import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { BridgeConfig } from '@askx/core'
import { acquireBridgeThreadLock } from '@askx/core/bridge-thread-lock'
import { z } from 'zod'
import { callLocalOpenClaw, getLocalOpenClawPort, inspectOpenClawReceiver, resolveReceiverAppId } from './openclaw-receiver.js'

/** 流程恢复所需的最小记录，不持久化完整配置或凭据。 */
const receiptSchema = z.object({
  appId: z.string().min(1),
  accountId: z.string().min(1),
  scope: z.enum(['channel', 'account']),
  port: z.number().int().min(1).max(65535),
  originalEnabled: z.literal(true).nullable(),
  configPath: z.string().min(1),
  baseHash: z.string().min(1),
  phase: z.enum(['pausing', 'restoring']),
})

/** 接管回执。 */
type TakeoverReceipt = z.infer<typeof receiptSchema>

/** 网关配置中用于定位账号和读取单个受管字段的结构。 */
const accountSchema = z.object({
  appId: z.string().optional(),
  enabled: z.boolean().optional(),
  connectionMode: z.enum(['websocket', 'webhook']).optional(),
})

/** 保留配置原始字段是否存在，同时验证 RPC 的目标文件。 */
const snapshotSchema = z.object({
  path: z.string(),
  hash: z.string().min(1),
  valid: z.literal(true),
  parsed: z.object({
    channels: z.object({
      feishu: accountSchema.extend({ accounts: z.record(accountSchema).optional() }),
    }),
  }),
  configRevisionHash: z.string().nullable().optional(),
  appliedConfigHash: z.string().nullable().optional(),
})

/** 已校验的网关配置快照。 */
type GatewaySnapshot = z.infer<typeof snapshotSchema>

/** 接管已使用的接收端时，对同一 App 进行跨进程互斥。 */
export async function acquireFeishuReceiverLock(appId: string): Promise<() => Promise<void>> {
  try {
    return await acquireBridgeThreadLock(join(homedir(), '.askx', 'bridge-receivers'), appId, { timeoutMs: 500 })
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Thread is busy')) {
      throw Object.assign(new Error('Another Relay instance owns this Feishu receiver'), { code: 'receiver_conflict' })
    }
    throw error
  }
}

/** 以单原子写入保存接管回执。 */
async function persistReceipt(file: string, receipt: TakeoverReceipt): Promise<void> {
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, JSON.stringify(receipt), { mode: 0o600, flag: 'wx' })
    await rename(temporary, file)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

/** 读取回执，损坏的内容要求保留现场。 */
async function readReceipt(file: string): Promise<TakeoverReceipt | null> {
  try {
    return receiptSchema.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('Could not read the OpenClaw takeover receipt')
  }
}

/** 验证正在操作预期的本机默认配置。 */
async function readSnapshot(port: number): Promise<GatewaySnapshot> {
  const snapshot = snapshotSchema.safeParse(await callLocalOpenClaw(port, 'config.get'))
  if (!snapshot.success || snapshot.data.path !== join(homedir(), '.openclaw', 'openclaw.json')) {
    throw new Error('Could not verify the local OpenClaw Feishu config snapshot')
  }
  return snapshot.data
}

/** 匹配的顶层账号只能在没有其他命名账号时接管。 */
function findTarget(snapshot: GatewaySnapshot, appId: string, accountId: string, scope?: TakeoverReceipt['scope']) {
  const channel = snapshot.parsed.channels.feishu
  const accounts = channel.accounts ?? {}
  const account = Object.hasOwn(accounts, accountId) ? accounts[accountId] : undefined
  if (scope !== 'channel' && account && (account.appId ?? channel.appId) === appId &&
    (account.connectionMode ?? channel.connectionMode ?? 'websocket') === 'websocket') {
    return { scope: 'account' as const, enabled: account.enabled }
  }
  if (scope !== 'account' && accountId === 'default' && !Object.keys(accounts).length &&
    channel.appId === appId && (channel.connectionMode ?? 'websocket') === 'websocket') {
    return { scope: 'channel' as const, enabled: channel.enabled }
  }
  throw new Error('Could not safely isolate the matching OpenClaw Feishu account')
}

/** 使用配置版本比较更新单个 enabled 字段，null 恢复字段缺失。 */
async function patchEnabled(receipt: TakeoverReceipt, hash: string, enabled: boolean | null): Promise<boolean> {
  const patch = receipt.scope === 'channel'
    ? { enabled } : { accounts: { [receipt.accountId]: { enabled } } }
  const response = await callLocalOpenClaw(receipt.port, 'config.patch', {
    raw: JSON.stringify({ channels: { feishu: patch } }),
    baseHash: hash,
    restartDelayMs: 0,
  })
  if (z.object({ ok: z.literal(true) }).safeParse(response).success) return true
  // 仅当服务端明确拒绝请求时，才能排除请求仍可能在网关中执行。
  if (z.object({ error: z.object({ code: z.literal('INVALID_REQUEST') }) }).safeParse(response).success) return false
  throw new Error('OpenClaw did not confirm the Feishu account update')
}

/** 验证网关已应用相同配置，并在接管时确认没有活动接收端。 */
async function verifyAccount(receipt: TakeoverReceipt, enabled: boolean | undefined, requireClear: boolean): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await delay(300)
    try {
      const snapshot = await readSnapshot(receipt.port)
      const target = findTarget(snapshot, receipt.appId, receipt.accountId, receipt.scope)
      if (target.enabled !== enabled) continue
      if (snapshot.configRevisionHash && snapshot.appliedConfigHash && snapshot.configRevisionHash !== snapshot.appliedConfigHash) continue
      if (!requireClear || (await inspectOpenClawReceiver(receipt.port, receipt.appId)).status === 'clear') return
    } catch {
      // 网关配置热更新期间可能断开，保留回执以支持恢复。
    }
  }
  throw new Error('Could not verify that OpenClaw applied the Feishu account update')
}

/** 在持有 App 锁的情况下，将同一 App 的本机长连接移交给 Relay。 */
export async function acquireOpenClawTakeover(feishu: BridgeConfig['feishu'], stateDir: string): Promise<void> {
  const appId = await resolveReceiverAppId(feishu)
  if (!appId) throw new Error('Could not resolve the Feishu application for Relay takeover')
  const file = join(stateDir, 'openclaw-receiver.json')
  const prior = await readReceipt(file)
  if (prior && prior.appId !== appId) throw new Error('A previous OpenClaw account transfer still needs recovery')
  if (prior) await releaseOpenClawTakeover(stateDir, appId)
  const port = await getLocalOpenClawPort()
  if (port === null) return
  const receiver = await inspectOpenClawReceiver(port, appId)
  if (receiver.status === 'clear') return
  if (receiver.status !== 'conflict' || !receiver.accountId) throw new Error('Could not verify whether OpenClaw owns the Feishu receiver')
  const snapshot = await readSnapshot(port)
  const target = findTarget(snapshot, appId, receiver.accountId)
  if (target.enabled === false) throw new Error('OpenClaw is still applying a previous Feishu account update')
  const receipt: TakeoverReceipt = { appId, accountId: receiver.accountId, scope: target.scope, port, originalEnabled: target.enabled ?? null, configPath: snapshot.path, baseHash: snapshot.hash, phase: 'pausing' }
  await persistReceipt(file, receipt)
  try {
    if (!await patchEnabled(receipt, snapshot.hash, false)) {
      await unlink(file)
      throw new Error('OpenClaw rejected the Feishu account update')
    }
    await verifyAccount(receipt, false, true)
  } catch (error) {
    await releaseOpenClawTakeover(stateDir, appId)
    throw error
  }
}

/** 在持有 App 锁的情况下恢复接管前的字段，不覆盖新账号的配置。 */
export async function releaseOpenClawTakeover(stateDir: string, appId: string): Promise<void> {
  const file = join(stateDir, 'openclaw-receiver.json')
  const receipt = await readReceipt(file)
  if (!receipt) return
  if (receipt.appId !== appId) throw new Error('The OpenClaw takeover receipt belongs to another Feishu application')
  if (await getLocalOpenClawPort() !== receipt.port) throw new Error('The OpenClaw gateway changed before Feishu account restoration')
  const snapshot = await readSnapshot(receipt.port)
  if (snapshot.path !== receipt.configPath) throw new Error('The OpenClaw config path changed before Feishu account restoration')
  const target = findTarget(snapshot, receipt.appId, receipt.accountId, receipt.scope)
  if (receipt.phase === 'pausing' && target.enabled !== false && snapshot.hash === receipt.baseHash) {
    throw new Error('The initial OpenClaw Feishu update has not been confirmed')
  }
  if (target.enabled === false) {
    await persistReceipt(file, { ...receipt, phase: 'restoring' })
    if (!await patchEnabled(receipt, snapshot.hash, receipt.originalEnabled)) {
      throw new Error('OpenClaw rejected the Feishu account restoration')
    }
  }
  await verifyAccount(receipt, target.enabled === false ? receipt.originalEnabled ?? undefined : target.enabled, false)
  await unlink(file)
}

/** 受管子进程退出后，重获同一 App 的锁并恢复可能留下的回执。 */
export async function recoverOpenClawTakeover(stateDir: string): Promise<void> {
  const receipt = await readReceipt(join(stateDir, 'openclaw-receiver.json'))
  if (!receipt) return
  const release = await acquireFeishuReceiverLock(receipt.appId)
  try {
    const current = await readReceipt(join(stateDir, 'openclaw-receiver.json'))
    if (current?.appId !== receipt.appId) return
    await releaseOpenClawTakeover(stateDir, receipt.appId)
  } finally {
    await release()
  }
}
