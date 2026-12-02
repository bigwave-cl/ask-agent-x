import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireOpenClawTakeover, releaseOpenClawTakeover, recoverOpenClawTakeover } from './openclaw-takeover.js'

const mock = vi.hoisted(() => ({
  call: vi.fn(),
  port: vi.fn(),
  inspect: vi.fn(),
  appId: vi.fn(),
  lock: vi.fn(),
}))
vi.mock('./openclaw-receiver.js', () => ({
  callLocalOpenClaw: mock.call,
  getLocalOpenClawPort: mock.port,
  inspectOpenClawReceiver: mock.inspect,
  resolveReceiverAppId: mock.appId,
}))
vi.mock('@askx/core/bridge-thread-lock', () => ({ acquireBridgeThreadLock: mock.lock }))

const feishu = { source: 'openclaw' as const, appId: 'cli_relay' }
const configPath = join(homedir(), '.openclaw', 'openclaw.json')

/** 使用真实临时回执和模拟网关配置，不触碰用户配置。 */
describe('OpenClaw Feishu 接管', () => {
  let directory: string
  let enabled: boolean | undefined
  let active: boolean
  let matches: boolean
  let named: boolean

  beforeEach(async () => {
    vi.resetAllMocks()
    directory = await mkdtemp(join(tmpdir(), 'askx-openclaw-takeover-'))
    enabled = undefined
    active = true
    named = false
    matches = true
    mock.port.mockResolvedValue(18789)
    mock.appId.mockResolvedValue(feishu.appId)
    mock.lock.mockResolvedValue(vi.fn())
    mock.inspect.mockImplementation(async () => active ? { status: 'conflict', accountId: named ? 'relay' : 'default' } : { status: 'clear' })
    mock.call.mockImplementation(async (_port, method, params) => {
      if (method === 'config.get') {
        const account = { appId: matches ? feishu.appId : 'cli_changed', enabled, appSecret: 'test-only-secret' }
        return {
          path: configPath,
          hash: 'authored-hash',
          valid: true,
          parsed: { channels: { feishu: named ? { accounts: { relay: account, other: { appId: 'cli_other' } } } : account } },
        }
      }
      expect(params.baseHash).toBe('authored-hash')
      const patch = JSON.parse(params.raw).channels.feishu
      enabled = (named ? patch.accounts.relay.enabled : patch.enabled) ?? undefined
      active = enabled !== false
      return { ok: true }
    })
  })

  afterEach(async () => rm(directory, { recursive: true, force: true }))

  it('CAS 暂停目标并在恢复时删除原来缺失的 enabled', async () => {
    named = true
    await acquireOpenClawTakeover(feishu, directory)
    expect(active).toBe(false)
    expect(JSON.parse(mock.call.mock.calls.find(call => call[1] === 'config.patch')![2].raw)).toEqual({
      channels: { feishu: { accounts: { relay: { enabled: false } } } },
    })
    const file = join(directory, 'openclaw-receiver.json')
    expect(await readFile(file, 'utf8')).not.toContain('test-only-secret')
    await releaseOpenClawTakeover(directory, feishu.appId)
    expect(enabled).toBeUndefined()
    expect(active).toBe(true)
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('进程退出后使用同一 App 锁恢复原先明确启用的账户', async () => {
    enabled = true
    await acquireOpenClawTakeover(feishu, directory)
    await recoverOpenClawTakeover(directory)
    expect(mock.lock).toHaveBeenCalledWith(expect.any(String), feishu.appId, { timeoutMs: 500 })
    expect(enabled).toBe(true)
  })

  it('应用身份变化时保留回执，避免改写替换账号', async () => {
    await acquireOpenClawTakeover(feishu, directory)
    matches = false
    await expect(releaseOpenClawTakeover(directory, feishu.appId)).rejects.toThrow('safely isolate')
    expect(mock.call.mock.calls.filter(call => call[1] === 'config.patch')).toHaveLength(1)
    await expect(readFile(join(directory, 'openclaw-receiver.json'))).resolves.toBeDefined()
  })

  it('检测结果不明时阻止启动且不写入配置', async () => {
    mock.inspect.mockResolvedValue({ status: 'unknown' })
    await expect(acquireOpenClawTakeover(feishu, directory)).rejects.toThrow('Could not verify')
    expect(mock.call).not.toHaveBeenCalled()
  })

  it('启动新 App 失败后，不用新 App 的锁归还旧 App 的回执', async () => {
    await acquireOpenClawTakeover(feishu, directory)
    mock.appId.mockResolvedValue('cli_other')
    await expect(acquireOpenClawTakeover(feishu, directory)).rejects.toThrow('still needs recovery')
    await expect(releaseOpenClawTakeover(directory, 'cli_other')).rejects.toThrow('belongs to another Feishu application')
    expect(active).toBe(false)
    expect(mock.call.mock.calls.filter(call => call[1] === 'config.patch')).toHaveLength(1)
    await recoverOpenClawTakeover(directory)
    expect(active).toBe(true)
  })

  it('暂停超时且初始配置未变时保留回执，延迟写入后可恢复', async () => {
    const gateway = mock.call.getMockImplementation()!
    mock.call.mockImplementation(async (...args: Parameters<typeof gateway>) => {
      if (args[1] === 'config.patch') throw new Error('RPC timeout')
      return gateway(...args)
    })
    await expect(acquireOpenClawTakeover(feishu, directory)).rejects.toThrow('has not been confirmed')
    expect(active).toBe(true)
    await expect(readFile(join(directory, 'openclaw-receiver.json'))).resolves.toBeDefined()
    enabled = false
    active = false
    mock.call.mockImplementation(gateway)
    await recoverOpenClawTakeover(directory)
    expect(active).toBe(true)
  })

  it('恢复写入成功但响应丢失时可重试归还', async () => {
    await acquireOpenClawTakeover(feishu, directory)
    const gateway = mock.call.getMockImplementation()!
    mock.call.mockImplementation(async (...args: Parameters<typeof gateway>) => {
      const result = await gateway(...args)
      if (args[1] === 'config.patch') throw new Error('RPC timeout')
      return result
    })
    await expect(releaseOpenClawTakeover(directory, feishu.appId)).rejects.toThrow('RPC timeout')
    expect(active).toBe(true)
    mock.call.mockImplementation(gateway)
    await recoverOpenClawTakeover(directory)
    expect(mock.call.mock.calls.filter(call => call[1] === 'config.patch')).toHaveLength(2)
    await expect(readFile(join(directory, 'openclaw-receiver.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
