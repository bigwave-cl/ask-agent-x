import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UserPlatformsStore } from '@askx/platform-adapters/user-platforms-store'
import { afterEach, describe, expect, it } from 'vitest'
import { SkillsManifestStore } from './manifest-store.js'
import {
  applyPlatformMutationPlan,
  planImportPlatforms,
  planRemovePlatform,
  planUpsertPlatform,
} from './platform-config-manager.js'

const tempRoots: string[] = []

/** 创建平台配置管理测试环境。 */
async function createFixture() {
  const homeDir = await mkdtemp(join(tmpdir(), 'askx-platform-cfg-'))
  tempRoots.push(homeDir)
  const dataDir = join(homeDir, '.askx')
  const manifestStore = new SkillsManifestStore(dataDir)
  const userPlatformsStore = new UserPlatformsStore(dataDir)
  return { homeDir, dataDir, manifestStore, userPlatformsStore }
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('platform-config-manager', () => {
  it('新增、编辑、覆盖内置与批量导入平台均严格走 plan -> consent -> apply 并预检 Skill 数量', async () => {
    const fixture = await createFixture()
    const customDir = join(fixture.homeDir, 'my-agent', 'skills')
    await mkdir(join(customDir, 'alpha'), { recursive: true })
    await writeFile(join(customDir, 'alpha', 'SKILL.md'), '---\nname: alpha\n---\n')

    const createPlan = await planUpsertPlatform(fixture, {
      name: 'My Custom Agent',
      skillsDir: '~/my-agent/skills',
    })
    expect(createPlan.changes[0]).toMatchObject({
      id: 'my-custom-agent',
      kind: 'user-create',
      skillsDir: customDir,
      discoveredSkillCount: 1,
    })

    const createReceipt = await applyPlatformMutationPlan(fixture, createPlan, {
      planHash: createPlan.hash,
      confirmedAt: new Date().toISOString(),
    })
    expect(createReceipt.userPlatformsRevision).toBe(1)

    const overrideDir = join(fixture.homeDir, 'custom-cursor-skills')
    await mkdir(overrideDir, { recursive: true })
    const overridePlan = await planUpsertPlatform(fixture, {
      id: 'cursor',
      name: 'Cursor Enterprise',
      skillsDir: overrideDir,
    })
    expect(overridePlan.changes[0]?.kind).toBe('builtin-override')
    await applyPlatformMutationPlan(fixture, overridePlan, {
      planHash: overridePlan.hash,
      confirmedAt: new Date().toISOString(),
    })

    const importPlan = await planImportPlatforms(fixture, [
      { id: 'imported-one', name: 'Imported One', skillsDir: join(fixture.homeDir, 'imp-1') },
      { name: 'Imported Two', skillsDir: join(fixture.homeDir, 'imp-2') },
    ])
    expect(importPlan.changes.map((entry) => entry.id)).toEqual(['imported-one', 'imported-two'])
    const importReceipt = await applyPlatformMutationPlan(fixture, importPlan, {
      planHash: importPlan.hash,
      confirmedAt: new Date().toISOString(),
    })
    expect(importReceipt.userPlatformsRevision).toBe(3)
    expect((await fixture.userPlatformsStore.read()).platforms.map((entry) => entry.id)).toEqual([
      'cursor',
      'imported-one',
      'imported-two',
      'my-custom-agent',
    ])

    const resetPlan = await planRemovePlatform(fixture, 'cursor')
    expect(resetPlan.action).toBe('reset-override')
    expect(resetPlan.changes[0]?.kind).toBe('builtin-reset')
    await applyPlatformMutationPlan(fixture, resetPlan, {
      planHash: resetPlan.hash,
      confirmedAt: new Date().toISOString(),
    })
    expect((await fixture.userPlatformsStore.read()).platforms.some((entry) => entry.id === 'cursor')).toBe(false)
  })

  it('拒绝保留 ID、危险根目录（homeDir / dataDir / 交叉路径）以及重复导入 ID', async () => {
    const fixture = await createFixture()
    const ctx = fixture

    for (const reserved of ['askx', 'custom', 'agents', 'all']) {
      await expect(planUpsertPlatform(ctx, { id: reserved, name: 'Bad', skillsDir: join(fixture.homeDir, 'safe') })).rejects.toThrow('系统保留名称')
    }

    await expect(planUpsertPlatform(ctx, { name: 'Home', skillsDir: fixture.homeDir })).rejects.toThrow('用户主目录')
    await expect(planUpsertPlatform(ctx, { name: 'Data', skillsDir: join(fixture.dataDir, 'skills') })).rejects.toThrow('AskX 数据目录')
    await expect(planUpsertPlatform(ctx, { name: 'Overlap Codex', skillsDir: join(fixture.homeDir, '.codex', 'skills', 'sub') })).rejects.toThrow('重叠')
    await expect(planImportPlatforms(ctx, [
      { id: 'dup', name: 'A', skillsDir: join(fixture.homeDir, 'a') },
      { id: 'dup', name: 'B', skillsDir: join(fixture.homeDir, 'b') },
    ])).rejects.toThrow('重复')
  })

  it('存在有效软链绑定时禁止删除平台或修改已绑定目录路径', async () => {
    const fixture = await createFixture()
    const teamDir = join(fixture.homeDir, 'team', 'skills')
    const canonicalDir = join(fixture.dataDir, 'skills')
    await mkdir(join(fixture.homeDir, 'team'), { recursive: true })
    await mkdir(canonicalDir, { recursive: true })
    await symlink(canonicalDir, teamDir, 'dir')

    const addPlan = await planUpsertPlatform(fixture, { id: 'team-agent', name: 'Team Agent', skillsDir: teamDir })
    await applyPlatformMutationPlan(fixture, addPlan, { planHash: addPlan.hash, confirmedAt: new Date().toISOString() })

    const now = new Date().toISOString()
    await fixture.manifestStore.write({
      version: 4,
      revision: 0,
      initializedAt: now,
      enabledPlatforms: ['team-agent'],
      lastScan: { scannedAt: now, fingerprint: 'fixture', platforms: ['team-agent'] },
      skills: [],
      localSkills: [],
      endpointBindings: [{
        platform: 'team-agent',
        source: 'user',
        name: 'Team Agent',
        path: teamDir,
        target: canonicalDir,
        updatedAt: now,
      }],
    }, 0)

    await expect(planRemovePlatform(fixture, 'team-agent')).rejects.toThrow('软链绑定')
    await expect(planUpsertPlatform(fixture, { id: 'team-agent', name: 'Team Agent', skillsDir: join(fixture.homeDir, 'other') })).rejects.toThrow('修改目录路径')
  })
})
