import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { spawn, type ChildProcess, execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { resolveBridgeRuntimeEntry } from './runtime-path.js'
import type { AskXConfig, BridgeConfig } from '@askx/core'
import { resolveFeishuCredentials } from '@askx/core/bridge-credentials'
import { BridgeStateStore, type BridgeStateRecord } from './state.js'
import { z } from 'zod'
import { acquireBridgeThreadLock } from '@askx/core/bridge-thread-lock'
import { getOpenClawReceiverStatus } from './openclaw-receiver.js'
import { recoverOpenClawTakeover } from './openclaw-takeover.js'
import { getWorkTimeStatus } from './work-time.js'

/** 由当前运行进程原子发布的消息健康证据。 */
const healthSchema = z.object({
  runId: z.string().uuid(), pid: z.number().int().positive(),
  connection: z.enum(['connecting', 'connected', 'reconnecting', 'failed']),
  lastReceivedAt: z.string().datetime().nullable(), lastSentAt: z.string().datetime().nullable(),
  sendFailed: z.boolean(), ownershipUnknown: z.boolean().optional(), updatedAt: z.string().datetime(),
})

/** 对外暴露的桥接服务状态。 */
export interface BridgeServiceStatus extends BridgeStateRecord {
  /** 当前模块配置 revision。 */
  configRevision: number
  /** 当前工作时间是否允许运行。 */
  insideWindow: boolean
  /** 当前服务健康状态。 */
  healthy: boolean
  /** 本次连接的收发能力和本机接收端占用情况。 */
  messagingStatus: 'unknown' | 'connecting' | 'reconnecting' | 'unverified' | 'verified' | 'send_failed' | 'failed' | 'conflict' | 'ownership_unknown'
  /** 本次连接最近一次成功接收群消息的时间。 */
  lastReceivedAt: string | null
  /** 本次连接最近一次成功发送消息的时间。 */
  lastSentAt: string | null
}

/** 配置读写能力，避免 service manager 依赖 CLI 或 Web。 */
export interface BridgeConfigStore {
  read(): Promise<AskXConfig>
}

/** 负责 bridge runtime 启停、更新和调度的唯一 owner。 */
export class BridgeServiceManager {
  private child: ChildProcess | null = null
  private operation: Promise<unknown> = Promise.resolve()
  private readonly stoppingChildren = new WeakSet<ChildProcess>()
  private scheduleTimer: NodeJS.Timeout | null = null
  private readonly providedState: BridgeStateStore | undefined
  private stateStore: BridgeStateStore | null

  constructor(private readonly configStore: BridgeConfigStore, state?: BridgeStateStore, private readonly runtimeEntryPath = resolveBridgeRuntimeEntry(import.meta.url)) {
    this.providedState = state
    this.stateStore = state ?? null
  }

  /** 返回当前服务状态，不修改配置或 runtime。 */
  async status(): Promise<BridgeServiceStatus> {
    const config = await this.configStore.read()
    const stateStore = this.stateFor(config)
    const state = await stateStore.load()
    const schedule = getWorkTimeStatus(config.bridge.workTime)
    this.scheduleNextTransition(schedule.nextTransitionAt)
    const running = this.child?.exitCode === null && this.child?.pid !== undefined || await this.isManagedProcessRunning(state.pid)
    const transitioning = state.runtimeStatus === 'starting' || state.runtimeStatus === 'stopping' || state.runtimeStatus === 'updating'
    const runtimeStatus = transitioning
      ? state.runtimeStatus
      : running
        ? 'running'
        : state.desiredState === 'disabled'
          ? 'stopped'
          : state.runtimeStatus === 'failed'
            ? 'failed'
            : !schedule.insideWindow
              ? 'scheduled_off'
              : 'stopped'
    const messaging = await this.messagingHealth(config.bridge, state, runtimeStatus === 'running')
    return { ...state, runtimeStatus, configRevision: config.revision, insideWindow: schedule.insideWindow, healthy: messaging.messagingStatus === 'verified', ...messaging }
  }

  /** 仅消费与当前启动身份匹配的最新快照，兼容升级前已在运行的进程。 */
  private async messagingHealth(config: BridgeConfig, state: BridgeStateRecord, running: boolean): Promise<Pick<BridgeServiceStatus, 'messagingStatus' | 'lastReceivedAt' | 'lastSentAt'>> {
    const empty = { lastReceivedAt: null, lastSentAt: null }
    if (!running) {
      const messagingStatus = state.lastError === 'receiver_conflict' ? 'conflict' : state.lastError === 'receiver_ownership_unknown' ? 'ownership_unknown' : 'unknown'
      return { ...empty, messagingStatus }
    }
    const owner = await getOpenClawReceiverStatus(config.feishu)
    if (owner !== 'clear') return { ...empty, messagingStatus: owner === 'conflict' ? 'conflict' : 'ownership_unknown' }
    if (!state.pid || !state.runId) return { ...empty, messagingStatus: 'unknown' }
    try {
      const file = join(config.paths.stateDir, `bridge-health-${state.pid}.json`)
      const sample = healthSchema.parse(JSON.parse(await readFile(file, 'utf8')))
      const age = Date.now() - Date.parse(sample.updatedAt)
      if (sample.pid !== state.pid || sample.runId !== state.runId || age < 0 || age > 45_000) return { ...empty, messagingStatus: 'unknown' }
      if (sample.ownershipUnknown) return { ...empty, messagingStatus: 'ownership_unknown' }
      const messagingStatus = sample.connection !== 'connected' ? sample.connection : sample.sendFailed ? 'send_failed' : sample.lastReceivedAt && sample.lastSentAt ? 'verified' : 'unverified'
      return { messagingStatus, lastReceivedAt: sample.lastReceivedAt, lastSentAt: sample.lastSentAt }
    } catch {
      return { ...empty, messagingStatus: 'unknown' }
    }
  }

  /** 启用并按工作时间启动 runtime。 */
  async start(expectedRevision?: number): Promise<BridgeServiceStatus> {
    return this.enqueue(async () => {
      const config = await this.configStore.read()
      if (expectedRevision !== undefined && config.revision !== expectedRevision) throw new Error(`Settings changed at revision ${config.revision}`)
      const state = this.stateFor(config)
      await state.update({ desiredState: 'enabled', operationId: randomUUID(), lastError: null })
      const schedule = getWorkTimeStatus(config.bridge.workTime)
      try {
        if (!schedule.insideWindow) {
          await this.stopRuntime(config.bridge.service.gracefulStopMs)
          await state.update({ runtimeStatus: 'scheduled_off', pid: null, runId: null, nextTransitionAt: schedule.nextTransitionAt })
          return this.status()
        }
        const existing = await state.load()
        if (await this.isManagedProcessRunning(existing.pid) && (!existing.runId || await getOpenClawReceiverStatus(config.bridge.feishu, { fresh: true }) !== 'clear')) {
          await this.stopRuntime(config.bridge.service.gracefulStopMs)
        }
        await this.spawnRuntime(config.bridge)
      } catch (error) {
        await state.update({ runtimeStatus: 'failed', pid: null, lastError: error instanceof Error ? error.message : String(error) })
        throw error
      }
      return this.status()
    })
  }

  /** 禁用并停止 runtime。 */
  async stop(expectedRevision?: number): Promise<BridgeServiceStatus> {
    return this.enqueue(async () => {
      const config = await this.configStore.read()
      if (expectedRevision !== undefined && config.revision !== expectedRevision) throw new Error(`Settings changed at revision ${config.revision}`)
      const state = this.stateFor(config)
      await state.update({ desiredState: 'disabled', runtimeStatus: 'stopping', operationId: randomUUID() })
      try {
        await this.stopRuntime(config.bridge.service.gracefulStopMs)
      } catch (error) {
        await state.update({ runtimeStatus: 'failed', lastError: 'receiver_ownership_unknown' })
        throw error
      }
      this.clearSchedule()
      await state.update({ runtimeStatus: 'stopped', pid: null, runId: null, lastError: null, nextTransitionAt: null })
      return this.status()
    })
  }

  /** 重新启动当前 desiredState 对应的 runtime。 */
  async restart(expectedRevision?: number): Promise<BridgeServiceStatus> {
    return this.enqueue(async () => {
      const config = await this.configStore.read()
      const state = this.stateFor(config)
      const before = await state.load()
      if (expectedRevision !== undefined && config.revision !== expectedRevision) throw new Error(`Settings changed at revision ${config.revision}`)
      await state.update({ runtimeStatus: 'stopping', operationId: randomUUID() })
      try {
        await this.stopRuntime(config.bridge.service.gracefulStopMs)
        if (before.desiredState !== 'disabled') {
          await state.update({ desiredState: 'enabled' })
          const schedule = getWorkTimeStatus(config.bridge.workTime)
          if (schedule.insideWindow) await this.spawnRuntime(config.bridge)
          else await state.update({ runtimeStatus: 'scheduled_off', nextTransitionAt: schedule.nextTransitionAt })
        } else {
          await state.update({ runtimeStatus: 'stopped', pid: null })
        }
        return this.status()
      } catch (error) {
        await state.update({ runtimeStatus: 'failed', pid: null, lastError: error instanceof Error ? error.message : String(error) })
        throw error
      }
    })
  }

  /** 更新受管配置并在必要时恢复 runtime。 */
  async update(expectedRevision?: number): Promise<BridgeServiceStatus> {
    return this.enqueue(async () => {
      const config = await this.configStore.read()
      if (expectedRevision !== undefined && config.revision !== expectedRevision) throw new Error(`Settings changed at revision ${config.revision}`)
      const state = this.stateFor(config)
      const snapshot = await state.load()
      const operationId = randomUUID()
      await state.update({ runtimeStatus: 'updating', operationId })
      try {
        await this.stopRuntime(config.bridge.service.gracefulStopMs)
        await this.writeLaunchAgent(config.bridge)
        if (snapshot.desiredState === 'enabled') {
          const schedule = getWorkTimeStatus(config.bridge.workTime)
          if (schedule.insideWindow) await this.spawnRuntime(config.bridge)
          else await state.update({ runtimeStatus: 'scheduled_off', nextTransitionAt: schedule.nextTransitionAt })
        } else {
          await state.update({ runtimeStatus: 'stopped', pid: null })
        }
        return this.status()
      } catch (error) {
        await state.update({ desiredState: snapshot.desiredState, pid: null, runId: null, runtimeStatus: 'failed', lastError: error instanceof Error ? error.message : String(error) })
        throw error
      }
    })
  }

  /** 根据当前工作时间自动切换 runtime。 */
  async reconcile(): Promise<BridgeServiceStatus> {
    return this.enqueue(async () => {
      const config = await this.configStore.read()
      const stateStore = this.stateFor(config)
      const state = await stateStore.load()
      const schedule = getWorkTimeStatus(config.bridge.workTime)
      const running = await this.isManagedProcessRunning(state.pid)
      try {
        if (state.desiredState === 'enabled' && schedule.insideWindow && !running) await this.spawnRuntime(config.bridge)
        if (state.desiredState === 'enabled' && !schedule.insideWindow) {
          await this.stopRuntime(config.bridge.service.gracefulStopMs)
          await stateStore.update({ nextTransitionAt: schedule.nextTransitionAt, runtimeStatus: 'scheduled_off', pid: null, runId: null })
        }
      } catch (error) {
        await stateStore.update({ runtimeStatus: 'failed', lastError: error instanceof Error ? error.message : String(error) })
        throw error
      }
      return this.status()
    })
  }

  /** 按下一次工作时间边界安排调度校准，不阻止 CLI 进程退出。 */
  private scheduleNextTransition(nextTransitionAt: string | null): void {
    this.clearSchedule()
    if (!nextTransitionAt) return
    const delay = Math.max(250, new Date(nextTransitionAt).getTime() - Date.now())
    this.scheduleTimer = setTimeout(() => {
      this.scheduleTimer = null
      void this.reconcile().catch(() => undefined)
    }, delay)
    this.scheduleTimer.unref()
  }

  /** 清除当前调度计时器。 */
  private clearSchedule(): void {
    if (!this.scheduleTimer) return
    clearTimeout(this.scheduleTimer)
    this.scheduleTimer = null
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const locked = async () => {
      const config = await this.configStore.read()
      const store = this.stateFor(config)
      const release = await acquireBridgeThreadLock(store.directory, 'service-lifecycle')
      try {
        await store.load()
        return await task()
      } finally { await release() }
    }
    const next = this.operation.then(locked, locked)
    this.operation = next.then(() => undefined, () => undefined)
    return next
  }

  private async spawnRuntime(config: BridgeConfig): Promise<void> {
    if (this.child && this.child.exitCode === null) return
    const existing = await this.stateFor({ bridge: config }).load()
    if (await this.isManagedProcessRunning(existing.pid)) return
    await resolveFeishuCredentials(config.feishu)
    const runtimeEntry = this.runtimeEntryPath
    await access(runtimeEntry)
    await mkdir(config.paths.stateDir, { recursive: true, mode: 0o700 })
    await mkdir(config.paths.codexHome, { recursive: true, mode: 0o700 })
    const logPath = join(config.paths.stateDir, 'bridge.log')
    const runtimeConfigPath = await this.writeRuntimeConfig(config)
    const logHandle = await import('node:fs/promises').then(({ open }) => open(logPath, 'a', 0o600))
    const runId = randomUUID()
    const spawnedChild = spawn(process.execPath, [runtimeEntry], {
      cwd: dirname(runtimeEntry),
      // CLI 完成后由独立进程组继续持有接收权。
      detached: true,
      env: {
        ...process.env,
        ASKX_BRIDGE_RUN_ID: runId,
        ASKX_FEISHU_BRIDGE_CONFIG: runtimeConfigPath,
      },
      stdio: ['ignore', logHandle.fd, logHandle.fd, 'ipc'],
    })
    this.child = spawnedChild
    const pid = spawnedChild.pid ?? null
    const state = this.stateFor({ bridge: config })
    /** 握手在工作进程获得独占权后发出，注册监听必须早于任何 await。 */
    const started = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Bridge startup timed out / 桥接启动超时')), 120_000)
      spawnedChild.on('message', message => {
        if (message && typeof message === 'object' && 'type' in message && message.type === 'bridge-started') { clearTimeout(timer); resolve() }
      })
      spawnedChild.once('error', error => { clearTimeout(timer); reject(error) })
      spawnedChild.once('exit', (code, signal) => {
        clearTimeout(timer)
        const reason = code === 73 ? 'receiver_conflict' : code === 74 ? 'receiver_ownership_unknown' : `runtime exited (${code ?? signal ?? 'unknown'})`
        reject(new Error(reason))
        if (this.child === spawnedChild) this.child = null
        if (this.stoppingChildren.has(spawnedChild)) return
        void this.enqueue(async () => {
          const current = await state.load()
          if (current.runId !== runId) return
          try {
            await recoverOpenClawTakeover(state.directory)
            await state.update({ runtimeStatus: code === 0 ? 'stopped' : 'failed', pid: null, runId: null, lastError: code === 0 ? null : reason })
          } catch {
            await state.update({ runtimeStatus: 'failed', pid: null, runId: null, lastError: 'receiver_ownership_unknown' })
          }
        }).catch(() => undefined)
      })
    })
    void started.catch(() => undefined)
    try {
      await logHandle.close()
      await state.update({ runtimeStatus: 'starting', pid, runId, lastError: null })
      await started
      if (spawnedChild.connected) spawnedChild.disconnect()
      spawnedChild.unref()
      await state.update({ runtimeStatus: 'running' })
    } catch (error) {
      await this.stopRuntime(config.service.gracefulStopMs)
      throw error
    }
  }

  private async stopRuntime(gracefulStopMs: number): Promise<void> {
    const child = this.child
    if (!child || child.exitCode !== null) {
      const config = await this.configStore.read()
      const state = await this.stateFor(config).load()
      if (await this.isManagedProcessRunning(state.pid)) await this.stopExternalProcess(state.pid, gracefulStopMs)
      this.child = null
      await recoverOpenClawTakeover(this.stateFor(config).directory)
      return
    }
    this.stoppingChildren.add(child)
    child.kill('SIGTERM')
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
      }, gracefulStopMs)
      child.once('exit', () => { clearTimeout(timer); resolve() })
      child.once('error', reject)
    })
    this.child = null
    const config = await this.configStore.read()
    await recoverOpenClawTakeover(this.stateFor(config).directory)
  }

  /** 判断状态文件记录的 PID 是否仍对应当前桥接 runtime。 */
  private async isManagedProcessRunning(pid: number | null): Promise<boolean> {
    if (!pid || pid === process.pid) return false
    try {
      const command = await new Promise<string>((resolve, reject) => {
        execFile('ps', ['-p', String(pid), '-o', 'command='], (error, stdout) => error ? reject(error) : resolve(stdout.trim()))
      })
      return command.endsWith(` ${this.runtimeEntryPath}`) || /[/\\](?:feishu-bridge[/\\]dist|bridge-runtime)[/\\]runtime-entry\.js$/.test(command)
    }
    catch {
      return false
    }
  }

  /** 停止由另一个 CLI/Web 进程启动的桥接 runtime。 */
  private async stopExternalProcess(pid: number | null, gracefulStopMs: number): Promise<void> {
    if (!pid || !await this.isManagedProcessRunning(pid)) return
    try { process.kill(pid, 'SIGTERM') } catch { return }
    await new Promise<void>(resolve => {
      let poll: NodeJS.Timeout | undefined
      const timer = setTimeout(() => {
        try { process.kill(pid, 'SIGKILL') } catch { /* 进程已经退出。 */ }
        if (poll) clearInterval(poll)
        resolve()
      }, gracefulStopMs)
      poll = setInterval(async () => {
        if (!await this.isManagedProcessRunning(pid)) {
          clearTimeout(timer)
          clearInterval(poll)
          resolve()
        }
      }, 250)
      poll.unref()
    })
  }

  private async writeLaunchAgent(config: BridgeConfig): Promise<void> {
    const directory = join(config.paths.stateDir, 'launch-agents')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    // 写入可被 launchd 读取的描述文件；不会在本地隐式执行 launchctl。
    const plistPath = join(directory, `${config.service.launchdLabel}.plist`)
    const escapedLabel = config.service.launchdLabel.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    const escapedConfigPath = join(config.paths.stateDir, 'bridge-runtime.config.json').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    const descriptor = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${escapedLabel}</string><key>ProgramArguments</key><array><string>${process.execPath}</string><string>${this.runtimeEntryPath}</string></array><key>EnvironmentVariables</key><dict><key>ASKX_FEISHU_BRIDGE_CONFIG</key><string>${escapedConfigPath}</string></dict><key>RunAtLoad</key><false/></dict></plist>\n`
    await writeFile(plistPath, descriptor, { mode: 0o600 })
    await readFile(plistPath, 'utf8')
  }

  /** 为受管 runtime 生成不包含凭据的标准配置文件。 */
  private async writeRuntimeConfig(config: BridgeConfig): Promise<string> {
    const runtimeConfigPath = join(config.paths.stateDir, 'bridge-runtime.config.json')
    const runtimeConfig = {
      feishu: config.feishu,
      stateDir: config.paths.stateDir,
      codexBinary: config.paths.codexBinary,
      codexHome: config.paths.codexHome,
      authFile: config.paths.authFile,
      configFile: config.paths.configFile,
      pollIntervalMs: 5_000,
    }
    await writeFile(runtimeConfigPath, `${JSON.stringify(runtimeConfig, null, 2)}\n`, { mode: 0o600 })
    return runtimeConfigPath
  }

  /** 根据当前配置选择状态目录；显式注入的测试状态存储优先。 */
  private stateFor(config: Pick<AskXConfig, 'bridge'>): BridgeStateStore {
    if (this.providedState) return this.providedState
    if (!this.stateStore || this.stateStore.directory !== config.bridge.paths.stateDir) {
      this.stateStore = new BridgeStateStore(config.bridge.paths.stateDir)
    }
    return this.stateStore
  }
}
