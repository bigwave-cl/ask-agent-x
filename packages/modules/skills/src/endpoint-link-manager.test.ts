import { access, lstat, mkdtemp, mkdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyEndpointLinkPlan,
  createEndpointLinkPlan,
  resolveDefaultSuspendedPath,
} from './endpoint-link-manager.js'
import { SkillsManifestStore } from './manifest-store.js'
import type { ManagedEndpointBinding } from './skill-types.js'

const tempRoots: string[] = []

/** 创建统一接入端绑定测试环境。 */
async function createFixture(options?: {
  platform?: string
  source?: 'builtin' | 'user'
  name?: string
  withBackup?: boolean
  suspendedPath?: string
}) {
  const root = await mkdtemp(join(tmpdir(), 'askx-endpoint-link-'))
  tempRoots.push(root)
  const dataDir = join(root, '.askx')
  const canonicalRoot = join(dataDir, 'skills')
  const platform = options?.platform ?? 'windsurf'
  const linkPath = join(root, `.${platform}`, 'skills')
  const backupPath = join(dataDir, 'backups', 'skills', platform, 'original-skills')
  await mkdir(canonicalRoot, { recursive: true })
  await writeFile(join(canonicalRoot, 'canonical.txt'), 'from canonical\n')
  await mkdir(join(root, `.${platform}`), { recursive: true })

  const now = new Date().toISOString()
  if (options?.withBackup !== false) {
    await mkdir(backupPath, { recursive: true })
    await writeFile(join(backupPath, 'local.txt'), 'original dir\n')
  }
  await symlink(canonicalRoot, linkPath, 'dir')

  const binding: ManagedEndpointBinding = {
    platform,
    source: options?.source ?? 'builtin',
    name: options?.name ?? 'Windsurf',
    path: linkPath,
    target: canonicalRoot,
    updatedAt: now,
    ...(options?.withBackup !== false ? { originalRootBackup: { originalPath: linkPath, backupPath } } : {}),
  }

  const manifestStore = new SkillsManifestStore(dataDir)
  await manifestStore.write({
    version: 4,
    revision: 0,
    initializedAt: now,
    enabledPlatforms: [platform],
    lastScan: { scannedAt: now, fingerprint: 'fixture', platforms: [platform] },
    skills: [],
    localSkills: [],
    endpointBindings: [binding],
  }, 0)

  if (options?.suspendedPath) {
    await mkdir(backupPath, { recursive: true }).catch(() => undefined)
    // 将活动软链替换为遗留异常命名的暂停态。
    await rm(linkPath, { recursive: true, force: true })
    await mkdir(linkPath, { recursive: true })
    await writeFile(join(linkPath, 'restored.txt'), 'restored dir\n')
    await rm(backupPath, { recursive: true, force: true })
    await symlink(canonicalRoot, options.suspendedPath, 'dir')
    await manifestStore.write({
      ...(await manifestStore.read())!,
      endpointBindings: [{
        ...binding,
        suspendedAt: now,
        suspendedPath: options.suspendedPath,
      }],
    }, 1)
  }

  return { root, dataDir, canonicalRoot, linkPath, backupPath, manifestStore }
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('endpoint-link-manager', () => {
  it('统一按平台 ID 命名默认隐藏保留路径，不再分叉为两套规则', () => {
    expect(resolveDefaultSuspendedPath('windsurf', '/tmp/.codeium/windsurf/skills')).toBe('/tmp/.codeium/windsurf/.askx-windsurf-skills-link')
    expect(resolveDefaultSuspendedPath('my-custom-agent', '/tmp/custom/skills')).toBe('/tmp/custom/.askx-my-custom-agent-skills-link')
  })

  it('内置与自定义平台共用 suspend -> resume -> delete 全生命周期且保持原目录无损', async () => {
    const fixture = await createFixture({ platform: 'my-team-agent', source: 'user', name: 'My Team Agent' })

    const suspendPlan = await createEndpointLinkPlan({ manifestStore: fixture.manifestStore }, 'my-team-agent', 'suspend')
    expect(suspendPlan.suspendedPath).toBe(join(fixture.root, '.my-team-agent', '.askx-my-team-agent-skills-link'))
    await applyEndpointLinkPlan({ manifestStore: fixture.manifestStore }, suspendPlan, { planHash: suspendPlan.hash, confirmedAt: new Date().toISOString() })

    expect((await lstat(fixture.linkPath)).isDirectory()).toBe(true)
    expect(await readFile(join(fixture.linkPath, 'local.txt'), 'utf8')).toBe('original dir\n')
    expect(await readlink(suspendPlan.suspendedPath)).toBe(fixture.canonicalRoot)

    const resumePlan = await createEndpointLinkPlan({ manifestStore: fixture.manifestStore }, 'my-team-agent', 'resume')
    await applyEndpointLinkPlan({ manifestStore: fixture.manifestStore }, resumePlan, { planHash: resumePlan.hash, confirmedAt: new Date().toISOString() })

    expect(await readlink(fixture.linkPath)).toBe(fixture.canonicalRoot)
    await expect(access(suspendPlan.suspendedPath)).rejects.toThrow()

    const deletePlan = await createEndpointLinkPlan({ manifestStore: fixture.manifestStore }, 'my-team-agent', 'delete')
    await applyEndpointLinkPlan({ manifestStore: fixture.manifestStore }, deletePlan, { planHash: deletePlan.hash, confirmedAt: new Date().toISOString() })

    expect((await lstat(fixture.linkPath)).isDirectory()).toBe(true)
    expect(await readFile(join(fixture.linkPath, 'local.txt'), 'utf8')).toBe('original dir\n')
    expect((await fixture.manifestStore.read())?.endpointBindings).toEqual([])
  })

  it('写入 manifest 失败时逆序回滚移动操作并保留绑定状态', async () => {
    const fixture = await createFixture({ platform: 'windsurf', source: 'builtin' })
    const suspendPlan = await createEndpointLinkPlan({ manifestStore: fixture.manifestStore }, 'windsurf', 'suspend')
    vi.spyOn(fixture.manifestStore, 'write').mockRejectedValueOnce(new Error('模拟磁盘只读'))

    await expect(applyEndpointLinkPlan({ manifestStore: fixture.manifestStore }, suspendPlan, {
      planHash: suspendPlan.hash,
      confirmedAt: new Date().toISOString(),
    })).rejects.toThrow('模拟磁盘只读')

    expect(await readlink(fixture.linkPath)).toBe(fixture.canonicalRoot)
    await expect(access(suspendPlan.suspendedPath)).rejects.toThrow()
    expect(await readFile(join(fixture.backupPath, 'local.txt'), 'utf8')).toBe('original dir\n')
  })

  it('兼容恢复遗留 v3 自定义命名 .askx-custom-* 与异常十六进制 .askx-<hex>-skills-link 隐藏软链', async () => {
    const legacyCustomSuspended = '.askx-custom-team-skills-link'
    const f1 = await createFixture({ platform: 'team-legacy', source: 'user' })
    const legacyCustomPath = join(f1.root, '.team-legacy', legacyCustomSuspended)
    await rm(f1.linkPath, { force: true })
    await mkdir(f1.linkPath, { recursive: true })
    await writeFile(join(f1.linkPath, 'restored.txt'), 'from custom\n')
    await rm(f1.backupPath, { recursive: true, force: true })
    await symlink(f1.canonicalRoot, legacyCustomPath, 'dir')
    const m1 = (await f1.manifestStore.read())!
    await f1.manifestStore.write({
      ...m1,
      endpointBindings: [{ ...m1.endpointBindings[0]!, suspendedAt: new Date().toISOString(), suspendedPath: legacyCustomPath }],
    }, m1.revision)

    const resumeLegacy = await createEndpointLinkPlan({ manifestStore: f1.manifestStore }, 'team-legacy', 'resume')
    await applyEndpointLinkPlan({ manifestStore: f1.manifestStore }, resumeLegacy, { planHash: resumeLegacy.hash, confirmedAt: new Date().toISOString() })
    expect(await readlink(f1.linkPath)).toBe(f1.canonicalRoot)

    const f2 = await createFixture({ platform: 'codex-legacy', source: 'builtin' })
    const legacyHexPath = join(f2.root, '.codex-legacy', '.askx-0123456789abcdef01234567-skills-link')
    await rm(f2.linkPath, { force: true })
    await mkdir(f2.linkPath, { recursive: true })
    await rm(f2.backupPath, { recursive: true, force: true })
    await symlink(f2.canonicalRoot, legacyHexPath, 'dir')
    const m2 = (await f2.manifestStore.read())!
    await f2.manifestStore.write({
      ...m2,
      endpointBindings: [{ ...m2.endpointBindings[0]!, suspendedAt: new Date().toISOString(), suspendedPath: legacyHexPath }],
    }, m2.revision)

    const deleteHex = await createEndpointLinkPlan({ manifestStore: f2.manifestStore }, 'codex-legacy', 'delete')
    await applyEndpointLinkPlan({ manifestStore: f2.manifestStore }, deleteHex, { planHash: deleteHex.hash, confirmedAt: new Date().toISOString() })
    await expect(access(legacyHexPath)).rejects.toThrow()
    expect((await f2.manifestStore.read())?.endpointBindings).toEqual([])
  })
})
