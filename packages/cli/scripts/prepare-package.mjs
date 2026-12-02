import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const cliRoot = resolve(scriptDirectory, '..')
const workspaceRoot = resolve(cliRoot, '../..')
const distRoot = resolve(cliRoot, 'dist')

/** 确认发布资源不包含会在 npm pack 中丢失的软链。 */
async function assertPortableRuntimeAssets(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const path = resolve(directory, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`发布资源不能包含软链：${path}`)
    if (entry.isDirectory()) await assertPortableRuntimeAssets(path)
  }
}

/** 将独立桥接进程所需的私有 Core 模块放进 npm 发布目录。 */
async function bundleBridgeCore(directory) {
  const coreTarget = resolve(directory, 'core')
  const coreRoot = resolve(workspaceRoot, 'packages/core')
  const manifest = JSON.parse(await readFile(resolve(coreRoot, 'package.json'), 'utf8'))
  await cp(resolve(coreRoot, 'dist'), coreTarget, { recursive: true })
  for (const sourceDirectory of [directory, resolve(directory, 'runtime')]) {
    const files = await readdir(sourceDirectory, { withFileTypes: true })
    for (const file of files) {
      if (!file.isFile() || !/\.(?:mjs|js)$/.test(file.name) || file.name.endsWith('.test.mjs')) continue
      const path = resolve(sourceDirectory, file.name)
      const source = await readFile(path, 'utf8')
      const bundled = source.replace(/(from\s+["'])@askx\/core(\/[^"']+)?(["'])/g, (match, before, subpath, after) => {
        const entry = manifest.exports[subpath ? `.${subpath}` : '.']?.import
        if (!entry?.startsWith('./dist/')) throw new Error(`缺少 Bridge 运行所需的 Core 导出：${match}`)
        const target = relative(sourceDirectory, resolve(coreTarget, entry.slice('./dist/'.length))).split(sep).join('/')
        return `${before}${target.startsWith('.') ? target : `./${target}`}${after}`
      })
      if (source !== bundled) await writeFile(path, bundled)
    }
  }
}

/** 将发布版运行时资源复制到 CLI 包内。 */
async function copyRuntimeAssets() {
  const webTarget = resolve(distRoot, 'web/.output')
  const builtinTarget = resolve(distRoot, 'builtin')
  const bridgeRuntimeTarget = resolve(distRoot, 'bridge-runtime')
  await mkdir(resolve(distRoot, 'web'), { recursive: true })
  await Promise.all([
    rm(webTarget, { recursive: true, force: true }),
    rm(builtinTarget, { recursive: true, force: true }),
    rm(bridgeRuntimeTarget, { recursive: true, force: true }),
  ])
  await Promise.all([
    cp(resolve(workspaceRoot, 'packages/web/.output'), webTarget, { recursive: true, dereference: true }),
    cp(resolve(workspaceRoot, 'packages/modules/skills/dist/builtin'), builtinTarget, { recursive: true }),
    // runtime 的动态导入依赖同级入口和共享 chunk，发布时保持完整构建目录。
    cp(resolve(workspaceRoot, 'packages/modules/feishu-bridge/dist'), bridgeRuntimeTarget, { recursive: true }),
    cp(resolve(cliRoot, 'scripts/lifecycle.mjs'), resolve(distRoot, 'lifecycle.mjs')),
  ])
  await bundleBridgeCore(bridgeRuntimeTarget)
  await assertPortableRuntimeAssets(webTarget)
}

await copyRuntimeAssets()
