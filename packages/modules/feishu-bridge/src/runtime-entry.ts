/**
 * 桥接 runtime 的受管进程入口。
 * 真实 Feishu/Codex 适配器在此进程内挂载，服务管理器只负责生命周期。
 */
import { access } from 'node:fs/promises'
import { spawn, type ChildProcess } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 当前启动器的启动时间。 */
const startedAt = new Date().toISOString()
console.log(`[askx-bridge] runtime started at ${startedAt}`)
/** 可选的真实 Feishu/Codex bundle 入口，由部署环境显式提供。 */
const bundle = process.env.ASKX_FEISHU_BRIDGE_BUNDLE ?? join(dirname(fileURLToPath(import.meta.url)), 'runtime', 'bridge.mjs')
/** 持有飞书连接的子进程。 */
let child: ChildProcess | undefined
try {
  await access(bundle)
  /** 兼容部署环境覆盖的运行参数。 */
  const args = process.env.ASKX_FEISHU_BRIDGE_BUNDLE_ARGS?.split(' ').filter(Boolean) ?? ['--serve']
  child = spawn(process.execPath, [bundle, ...args], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: process.env })
  child.on('message', (message) => {
    if (process.connected && typeof message === 'object' && message !== null && 'type' in message && message.type === 'bridge-started') {
      process.send?.({ type: 'bridge-started' }, () => {})
    }
  })
  child.once('exit', (code) => process.exit(code ?? 1))
  child.once('error', () => {
    console.error('[askx-bridge] Could not start runtime bundle')
    process.exit(1)
  })
} catch (error) {
  console.error(`[askx-bridge] bundle unavailable: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
/** 将受管服务的停止信号转发给飞书运行进程。 */
const stop = (signal: string) => {
  console.log(`[askx-bridge] runtime stopping (${signal})`)
  if (child && child.exitCode === null) child.kill('SIGTERM')
  else process.exit(0)
}
process.on('SIGTERM', () => stop('SIGTERM'))
process.on('SIGINT', () => stop('SIGINT'))
