import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { builtinPlatformCatalogSchema, detectPlatformDescriptor } from './index.js'
import { detectRegisteredPlatforms, resolvePlatformCatalog } from './platform-registry.js'
import {
  assertSafePlatformSkillsDir,
  assertValidPlatformId,
  UserPlatformsConflictError,
  UserPlatformsStore,
} from './user-platforms-store.js'

describe('platform-registry', () => {
  it('合并内置目录与用户自定义/覆盖平台，并默认过滤共享发现目录', async () => {
    const home = await mkdtemp(join(tmpdir(), 'askx-reg-home-'))
    const dataDir = join(home, '.askx')
    const store = new UserPlatformsStore(dataDir)
    const customSkillsDir = join(home, 'my-agent', 'skills')
    const overrideCursorDir = join(home, 'portable-cursor', 'skills')
    await mkdir(customSkillsDir, { recursive: true })

    await store.write([
      {
        id: 'cursor',
        name: 'Cursor Portable',
        skillsDir: overrideCursorDir,
        layout: 'flat-with-local-subdir',
        updatedAt: new Date().toISOString(),
      },
      {
        id: 'my-agent',
        name: 'My Agent',
        skillsDir: customSkillsDir,
        layout: 'auto-root-or-children',
        updatedAt: new Date().toISOString(),
      },
    ], 0)

    const agentsOnly = await resolvePlatformCatalog({ homeDir: home, dataDir })
    expect(agentsOnly.some((entry) => entry.id === 'agents')).toBe(false)
    expect(agentsOnly.find((entry) => entry.id === 'cursor')).toMatchObject({
      source: 'builtin',
      overridden: true,
      name: 'Cursor Portable',
      skillsDir: overrideCursorDir,
    })
    expect(agentsOnly.find((entry) => entry.id === 'my-agent')).toMatchObject({
      source: 'user',
      role: 'agent',
      skillsDir: customSkillsDir,
      layout: 'auto-root-or-children',
    })

    const withShared = await resolvePlatformCatalog({ homeDir: home, dataDir, includeShared: true })
    expect(withShared.some((entry) => entry.id === 'agents')).toBe(true)

    const detected = await detectRegisteredPlatforms({ homeDir: home, dataDir })
    const customDetected = detected.find((entry) => entry.id === 'my-agent')
    expect(customDetected).toMatchObject({
      installed: true,
      skillsDirExists: true,
      skillsPathKind: 'directory',
      linkSupported: true,
    })
  })

  it('拦截危险路径、重叠目录、保留 ID 与陈旧 revision 写入', async () => {
    const home = await mkdtemp(join(tmpdir(), 'askx-safe-dir-home-'))
    const dataDir = join(home, '.askx')
    const existing = await resolvePlatformCatalog({ homeDir: home, dataDir, includeShared: true })

    expect(() => assertValidPlatformId('agents')).toThrow()
    expect(() => assertValidPlatformId('askx')).toThrow()
    expect(() => assertValidPlatformId('custom')).toThrow()
    expect(() => assertSafePlatformSkillsDir('/', { homeDir: home, dataDir, existingPlatforms: existing })).toThrow()
    expect(() => assertSafePlatformSkillsDir(home, { homeDir: home, dataDir, existingPlatforms: existing })).toThrow()
    expect(() => assertSafePlatformSkillsDir(join(dataDir, 'skills'), { homeDir: home, dataDir, existingPlatforms: existing })).toThrow()
    expect(() => assertSafePlatformSkillsDir('/usr/local/skills', { homeDir: home, dataDir, existingPlatforms: existing })).toThrow()
    expect(() => assertSafePlatformSkillsDir(join(home, '.codex'), { homeDir: home, dataDir, existingPlatforms: existing })).toThrow()
    expect(() => assertSafePlatformSkillsDir(join(home, '.codex', 'skills', 'sub'), { homeDir: home, dataDir, existingPlatforms: existing })).toThrow()

    const safeOverride = assertSafePlatformSkillsDir(join(home, 'custom-codex', 'skills'), {
      homeDir: home,
      dataDir,
      existingPlatforms: existing,
      ignoreId: 'codex',
    })
    expect(safeOverride).toBe(join(home, 'custom-codex', 'skills'))

    const store = new UserPlatformsStore(dataDir)
    await store.write([], 0)
    await expect(store.write([], 0)).rejects.toBeInstanceOf(UserPlatformsConflictError)
  })

  it('禁止用户自定义平台携带 command 并拒绝非法命令字符', async () => {
    expect(() => builtinPlatformCatalogSchema.parse([{
      id: 'bad-agent',
      name: 'Bad',
      skillsDir: { posix: '~/.bad/skills', windows: '%USERPROFILE%\\.bad\\skills' },
      detection: { command: 'node;rm -rf /' },
    }])).toThrow()

    const home = await mkdtemp(join(tmpdir(), 'askx-user-nocmd-'))
    const detection = await detectPlatformDescriptor({
      id: 'user-tool',
      role: 'agent',
      source: 'user',
      name: 'User Tool',
      command: 'node',
      skillsDir: join(home, 'tool-skills'),
      layout: 'auto-root-or-children',
      rootSymlinkSupported: true,
      copySyncSupported: true,
    })
    expect(detection.version).toBeUndefined()
  })
})
