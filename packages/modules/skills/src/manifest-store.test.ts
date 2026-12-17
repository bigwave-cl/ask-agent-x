import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SkillsManifestConflictError, SkillsManifestStore } from './manifest-store.js'

describe('SkillsManifestStore', () => {
  it('原子创建 v4 manifest 并递增 revision', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'askx-manifest-v4-'))
    const store = new SkillsManifestStore(dataDir)
    const now = new Date().toISOString()
    const saved = await store.write({
      version: 4,
      revision: 0,
      initializedAt: now,
      enabledPlatforms: ['codex'],
      lastScan: { scannedAt: now, fingerprint: 'fingerprint', platforms: ['codex'] },
      skills: [],
      localSkills: [],
      endpointBindings: [],
    }, 0)

    expect(saved.version).toBe(4)
    expect(saved.revision).toBe(1)
    expect(saved.enabledPlatforms).toEqual(['codex'])
    await expect(store.write(saved, 0)).rejects.toBeInstanceOf(SkillsManifestConflictError)
  })

  it('只读升级 v3 自定义目录和自定义软链为 v4 endpointBindings 并提取迁移种子', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'askx-manifest-v3-'))
    const now = new Date().toISOString()
    await mkdir(dataDir, { recursive: true })
    const store = new SkillsManifestStore(dataDir)
    await writeFile(store.path, JSON.stringify({
      version: 3,
      revision: 4,
      initializedAt: now,
      lastScan: { scannedAt: now, fingerprint: 'fp-v3', platforms: ['codex'] },
      skills: [],
      localSkills: [],
      customRoots: [
        { id: 'r1', name: 'Workspace Team Skills', path: '/tmp/team-skills' },
        { id: 'r2', name: 'Only Scan Folder', path: '/tmp/scan-only-skills' },
      ],
      platformBindings: [
        { platform: 'codex', path: '/Users/demo/.codex/skills', target: join(dataDir, 'skills'), updatedAt: now },
      ],
      customLinkBindings: [
        { id: 'r1', name: 'Workspace Team Skills', path: '/tmp/team-skills', target: join(dataDir, 'skills'), updatedAt: now },
      ],
    }, null, 2))

    const { manifest, legacyUserPlatforms } = await store.readWithMigrationInfo()
    expect(manifest?.version).toBe(4)
    expect(manifest?.endpointBindings).toHaveLength(2)
    expect(manifest?.endpointBindings.map((entry) => ({
      platform: entry.platform,
      source: entry.source,
      path: entry.path,
    }))).toEqual([
      { platform: 'codex', source: 'builtin', path: '/Users/demo/.codex/skills' },
      { platform: 'workspace-team-skills-r1', source: 'user', path: '/tmp/team-skills' },
    ])
    expect(manifest?.enabledPlatforms).toEqual(['codex', 'workspace-team-skills-r1', 'only-scan-folder-r2'])
    expect(legacyUserPlatforms).toEqual([
      { id: 'workspace-team-skills-r1', name: 'Workspace Team Skills', skillsDir: '/tmp/team-skills' },
      { id: 'only-scan-folder-r2', name: 'Only Scan Folder', skillsDir: '/tmp/scan-only-skills' },
    ])
  })

  it('只读升级 v1 逐 Skill 软链 manifest 并标记需要重新接入', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'askx-manifest-v1-'))
    const now = new Date().toISOString()
    await mkdir(dataDir, { recursive: true })
    const store = new SkillsManifestStore(dataDir)
    await writeFile(store.path, JSON.stringify({
      version: 1,
      revision: 2,
      initializedAt: now,
      lastScan: { scannedAt: now, fingerprint: 'fp-v1', platforms: ['claude'] },
      skills: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'demo-skill',
          kind: 'user',
          canonicalPath: join(dataDir, 'skills', 'demo-skill'),
          contentHash: 'abc',
          updatedAt: now,
          bindings: [{ platform: 'claude', path: '/tmp/claude/demo-skill', target: join(dataDir, 'skills', 'demo-skill') }],
        },
      ],
    }, null, 2))

    const { manifest, legacyUserPlatforms } = await store.readWithMigrationInfo()
    expect(manifest?.version).toBe(4)
    expect(manifest?.migrationRequired).toBe(true)
    expect(manifest?.enabledPlatforms).toEqual(['claude'])
    expect(manifest?.endpointBindings).toEqual([])
    expect(legacyUserPlatforms).toEqual([])
  })
})
