import { existsSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 从服务模块或其打包产物所在位置找到可作为独立进程启动的运行入口。 */
export function resolveBridgeRuntimeEntry(moduleUrl: string, launchEntry = process.argv[1]): string {
  /** 被启动器或打包器加载的模块目录。 */
  const modulePath = fileURLToPath(moduleUrl)
  /** Nitro 压缩产物可能在真实入口的模块体求值前读取占位 URL。 */
  const isNitroLaunch = moduleUrl === 'file:///_entry.js'
    && launchEntry?.endsWith(['', '.output', 'server', 'index.mjs'].join(sep))
  /** 发布版启动器以固定的 Web 生产入口启动进程。 */
  const directory = dirname(isNitroLaunch && launchEntry ? launchEntry : modulePath)
  /** 模块直接构建时，服务管理器与运行入口同级。 */
  const direct = resolve(directory, 'runtime-entry.js')
  /** CLI 发布资源和 Nitro 独立构建对应的固定布局。 */
  const candidates = [
    direct,
    resolve(directory, '../../modules/feishu-bridge/dist/runtime-entry.js'),
    resolve(directory, 'bridge-runtime/runtime-entry.js'),
    resolve(directory, '../../../bridge-runtime/runtime-entry.js'),
    resolve(directory, '../../../../../bridge-runtime/runtime-entry.js'),
    resolve(directory, '../../node_modules/@askx/module-feishu-bridge/dist/runtime-entry.js'),
    resolve(directory, '../../../../node_modules/@askx/module-feishu-bridge/dist/runtime-entry.js'),
  ]
  return candidates.find(existsSync) ?? direct
}
