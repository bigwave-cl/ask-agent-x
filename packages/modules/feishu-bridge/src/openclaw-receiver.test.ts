import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getOpenClawReceiverStatus, inspectOpenClawReceiver } from './openclaw-receiver.js'

const mocks = vi.hoisted(() => ({ execute: vi.fn(), read: vi.fn(), accounts: vi.fn() }))
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  Object.defineProperty(mocks.execute, promisify.custom, { value: async (...args: unknown[]) => new Promise(resolve => {
    mocks.execute(...args, (_error: Error | null, stdout: string) => resolve({ stdout }))
  }) })
  return { execFile: mocks.execute }
})
vi.mock('node:fs/promises', () => ({ readFile: mocks.read }))
vi.mock('@askx/core/bridge-credentials', () => ({ getFeishuImportAccounts: mocks.accounts }))

/** 构造网关状态数据，不访问实际配置或运行中的网关。 */
function reply(data: unknown) {
  vi.mocked(execFile).mockImplementation((...args: unknown[]) => {
    const callback = args.at(-1) as (error: Error | null, result: string, stderr: string) => void
    callback(null, JSON.stringify(data), '')
    return null as never
  })
}

describe('OpenClaw receiver status', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(readFile).mockResolvedValue(JSON.stringify({ gateway: { mode: 'local', port: 18789 } }))
  })

  it('同应用重连中的账号仍占用接收端', async () => {
    reply({ channels: {}, channelAccounts: { feishu: [
      { appId: 'cli_test', accountId: 'main', running: true, connected: false },
    ] } })
    await expect(inspectOpenClawReceiver(18789, 'cli_test')).resolves.toEqual({ status: 'conflict', accountId: 'main' })
    expect(mocks.execute).toHaveBeenCalledWith(
      'openclaw',
      expect.arrayContaining(['--timeout', '4000']),
      expect.objectContaining({ timeout: 10_000 }),
      expect.any(Function),
    )
    await expect(inspectOpenClawReceiver(18789, 'cli_other')).resolves.toEqual({ status: 'clear' })
  })

  it('已配置但缺失应用身份的运行账号无法判定', async () => {
    reply({ channels: {}, channelAccounts: { feishu: [{ accountId: 'default', configured: true, running: true }] } })
    await expect(inspectOpenClawReceiver(18789, 'cli_test')).resolves.toEqual({ status: 'unknown' })
  })

  it('已停用但仍保留配置及原重启标记的账户不占用接收端', async () => {
    reply({ channels: { feishu: { configured: true } }, channelAccounts: { feishu: [
      { appId: 'cli_test', accountId: 'default', enabled: false, configured: true, running: false, restartPending: true },
    ] } })
    await expect(inspectOpenClawReceiver(18789, 'cli_test')).resolves.toEqual({ status: 'clear' })
  })

  it('仅将确认回环连接被拒绝的网关视为已停止', async () => {
    reply({ error: { type: 'gateway_transport_error', kind: 'closed', reason: 'connect ECONNREFUSED 127.0.0.1:18789' }, gateway: { urlSource: 'local loopback' } })
    await expect(inspectOpenClawReceiver(18789, 'cli_test')).resolves.toEqual({ status: 'clear' })
    reply({ error: { type: 'gateway_transport_error', kind: 'closed', reason: 'authentication failed' }, gateway: { urlSource: 'local loopback' } })
    await expect(inspectOpenClawReceiver(18789, 'cli_test')).resolves.toEqual({ status: 'unknown' })
  })

  it('合并同应用状态查询并支持绕过缓存', async () => {
    const feishu = { source: 'openclaw' as const, appId: 'cli_cache' }
    reply({ channels: {}, channelAccounts: {} })
    await expect(Promise.all([getOpenClawReceiverStatus(feishu), getOpenClawReceiverStatus(feishu)])).resolves.toEqual(['clear', 'clear'])
    expect(mocks.execute).toHaveBeenCalledTimes(1)
    reply({ channels: {}, channelAccounts: { feishu: [{ accountId: 'default', appId: feishu.appId, running: true }] } })
    await expect(getOpenClawReceiverStatus(feishu, { fresh: true })).resolves.toBe('conflict')
  })
})
