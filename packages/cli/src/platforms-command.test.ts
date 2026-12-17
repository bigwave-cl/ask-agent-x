import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsStore } from '@askx/core'
import { SkillsManager } from '@askx/module-skills'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CliRuntime } from './cli-context.js'
import { registerPlatformsCommands } from './commands/platforms-command.js'
import { registerSkillsCommands } from './commands/skills-command.js'

const tempRoots: string[] = []

/** 创建隔离的 CLI 临时运行时环境。 */
async function createTestRuntime(): Promise<{ homeDir: string; dataDir: string; runtime: CliRuntime }> {
  const homeDir = await mkdtemp(join(tmpdir(), 'askx-cli-platforms-'))
  tempRoots.push(homeDir)
  const dataDir = join(homeDir, '.askx')
  return {
    homeDir,
    dataDir,
    runtime: {
      locale: 'zh-CN',
      settingsStore: new SettingsStore(dataDir),
      skillsManager: new SkillsManager({ homeDir, dataDir }),
    },
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  process.exitCode = undefined
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('CLI platforms 与 non-TTY scan 命令', () => {
  it('platforms list / add / edit / reset / remove / import 全流程遵守安全授权契约', async () => {
    const { homeDir, dataDir, runtime } = await createTestRuntime()
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })

    const runCli = async (args: string[]) => {
      logs.length = 0
      process.exitCode = undefined
      const program = new Command().exitOverride()
      registerPlatformsCommands(program, runtime)
      await program.parseAsync(args, { from: 'user' })
      return logs.join('\n')
    }

    const customDir = join(homeDir, 'acme-agent', 'skills')
    await mkdir(join(customDir, 'hello-skill'), { recursive: true })
    await writeFile(join(customDir, 'hello-skill', 'SKILL.md'), '---\nname: hello-skill\n---\n')

    // 未传 --yes 时返回需确认计划且不写入磁盘。
    const blockedOut = await runCli(['platforms', 'add', '--name', 'Acme Agent', '--dir', customDir, '--json'])
    const blockedJson = JSON.parse(blockedOut) as { error: { code: string }; plan: { changes: Array<{ id: string; discoveredSkillCount: number }> } }
    expect(process.exitCode).toBe(2)
    expect(blockedJson.error.code).toBe('CONFIRMATION_REQUIRED')
    expect(blockedJson.plan.changes[0]).toMatchObject({ id: 'acme-agent', discoveredSkillCount: 1 })

    // 传入 --yes 后正式写入 ~/.askx/platforms.json。
    const addOut = await runCli(['platforms', 'add', '--name', 'Acme Agent', '--dir', customDir, '--json', '--yes'])
    const addReceipt = JSON.parse(addOut) as { userPlatformsRevision: number; changes: Array<{ id: string }> }
    expect(addReceipt.userPlatformsRevision).toBe(1)

    const editOut = await runCli(['platforms', 'edit', 'acme-agent', '--name', 'Acme Pro', '--json', '--yes'])
    const editReceipt = JSON.parse(editOut) as { changes: Array<{ name: string }> }
    expect(editReceipt.changes[0]?.name).toBe('Acme Pro')

    // 覆盖内置平台路径并重置。
    const cursorCustomDir = join(homeDir, 'custom-cursor-skills')
    await mkdir(cursorCustomDir, { recursive: true })
    await runCli(['platforms', 'edit', 'cursor', '--dir', cursorCustomDir, '--json', '--yes'])

    const listAfterEdit = JSON.parse(await runCli(['platforms', 'list', '--json'])) as {
      platforms: Array<{ id: string; source: string; overridden?: boolean; skillsDir: string }>
    }
    expect(listAfterEdit.platforms.find((entry) => entry.id === 'acme-agent')).toMatchObject({ source: 'user', skillsDir: customDir })
    expect(listAfterEdit.platforms.find((entry) => entry.id === 'cursor')).toMatchObject({ source: 'builtin', overridden: true, skillsDir: cursorCustomDir })

    await runCli(['platforms', 'reset', 'cursor', '--json', '--yes'])
    await runCli(['platforms', 'remove', 'acme-agent', '--json', '--yes'])

    // 批量 JSON 导入。
    const importFile = join(homeDir, 'import-platforms.json')
    const importedDir = join(homeDir, 'team-agent', 'skills')
    await mkdir(importedDir, { recursive: true })
    await writeFile(importFile, JSON.stringify([{ id: 'team-agent', name: 'Team Agent', skillsDir: importedDir }]))
    await runCli(['platforms', 'import', importFile, '--json', '--yes'])

    const persisted = JSON.parse(await readFile(join(dataDir, 'platforms.json'), 'utf8')) as { platforms: Array<{ id: string }> }
    expect(persisted.platforms.map((entry) => entry.id)).toEqual(['team-agent'])
  })

  it('skills scan --json 在非交互模式下直接只读返回且不挂起', async () => {
    const { homeDir, runtime } = await createTestRuntime()
    await mkdir(join(homeDir, '.codex', 'skills', 'demo'), { recursive: true })
    await writeFile(join(homeDir, '.codex', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: scan\n---\n')

    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })

    const program = new Command().exitOverride()
    registerSkillsCommands(program, runtime)
    await program.parseAsync(['skills', 'scan', '--json'], { from: 'user' })

    expect(process.exitCode).toBeUndefined()
    const report = JSON.parse(logs.join('\n')) as { groups: Array<{ name: string }>; platforms: string[] }
    expect(report.platforms).toContain('codex')
    expect(report.groups.map((entry) => entry.name)).toEqual(['demo'])
  })
})
