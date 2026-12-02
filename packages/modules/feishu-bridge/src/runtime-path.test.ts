import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveBridgeRuntimeEntry } from './runtime-path.js'

/** 本轮测试创建的独立发布布局。 */
const fixtures: string[] = []

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('resolveBridgeRuntimeEntry', () => {
  it.each([
    ['module/dist/service-manager.js', 'module/dist/runtime-entry.js'],
    ['packages/cli/dist/index.js', 'packages/modules/feishu-bridge/dist/runtime-entry.js'],
    ['cli/dist/index.js', 'cli/dist/bridge-runtime/runtime-entry.js'],
    ['cli/dist/web/.output/server/chunks/nitro/nitro.mjs', 'cli/dist/bridge-runtime/runtime-entry.js'],
    ['web/.output/server/chunks/nitro/nitro.mjs', 'web/node_modules/@askx/module-feishu-bridge/dist/runtime-entry.js'],
  ])('resolves the executable runtime for %s', async (anchor, entry) => {
    /** 模拟独立模块、发布 CLI 或发布 Web 的文件路径。 */
    const fixture = await mkdtemp(join(tmpdir(), 'askx-bridge-layout-'))
    fixtures.push(fixture)
    /** 模拟通过构建拷贝的真实入口。 */
    const runtime = join(fixture, entry)
    await mkdir(dirname(runtime), { recursive: true })
    await writeFile(runtime, '')
    expect(resolveBridgeRuntimeEntry(pathToFileURL(join(fixture, anchor)).href)).toBe(runtime)
  })

  it.each([
    ['cli/dist/web/.output/server/index.mjs', 'cli/dist/bridge-runtime/runtime-entry.js'],
    ['web/.output/server/index.mjs', 'web/node_modules/@askx/module-feishu-bridge/dist/runtime-entry.js'],
  ])('uses the real Nitro entry when the bundle exposes a placeholder URL for %s', async (anchor, entry) => {
    /** 模拟从生产服务器入口启动。 */
    const fixture = await mkdtemp(join(tmpdir(), 'askx-bridge-layout-'))
    fixtures.push(fixture)
    /** 启动入口锚点与预期运行脚本。 */
    const runtime = join(fixture, entry)
    await mkdir(dirname(runtime), { recursive: true })
    await writeFile(runtime, '')
    expect(resolveBridgeRuntimeEntry('file:///_entry.js', join(fixture, anchor))).toBe(runtime)
  })

  it('prefers the installed module when a checkout also has packaged CLI output', async () => {
    /** 同时具备源码模块依赖和 CLI 发布副本的仓库。 */
    const fixture = await mkdtemp(join(tmpdir(), 'askx-bridge-layout-'))
    fixtures.push(fixture)
    /** 源码模块目录下可以解析工作区依赖。 */
    const moduleEntry = join(fixture, 'packages/modules/feishu-bridge/dist/runtime-entry.js')
    /** 发布路径仅供脱离工作区的 CLI 使用。 */
    const packageEntry = join(fixture, 'packages/cli/dist/bridge-runtime/runtime-entry.js')
    for (const entry of [moduleEntry, packageEntry]) {
      await mkdir(dirname(entry), { recursive: true })
      await writeFile(entry, '')
    }
    expect(resolveBridgeRuntimeEntry(pathToFileURL(join(fixture, 'packages/cli/dist/index.js')).href)).toBe(moduleEntry)
  })
})
