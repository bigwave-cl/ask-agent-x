import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SkillsManifestStore } from './manifest-store.js'
import { applySkillFileUpdatePlan, createSkillFileUpdatePlan, inspectManagedSkillDetail, readManagedSkillFile } from './skill-file-manager.js'
import { installBuiltinSkillManager } from './builtin-skill-manager.js'
import { hashSkillDirectory } from './scanner.js'

/** 当前测试创建的临时数据目录。 */
const temporaryDirectories: string[] = []

/** 创建一个带版本元数据的受管 Skill 测试环境。 */
async function createFixture() {
  const dataDir = await mkdtemp(join(tmpdir(), 'askx-skill-files-'))
  temporaryDirectories.push(dataDir)
  const skillId = randomUUID()
  const skillPath = join(dataDir, 'skills', 'demo-skill')
  await mkdir(join(skillPath, 'references'), { recursive: true })
  await writeFile(join(skillPath, 'SKILL.md'), '---\nname: demo-skill\ndescription: 用于验证资源编辑\nversion: 1.2.3\n---\n\n旧内容\n')
  await writeFile(join(skillPath, 'references', 'guide.md'), '# 指南\n')
  await writeFile(join(skillPath, '.skill-manager.json'), '{"version":"2.0.0"}\n')
  await writeFile(join(skillPath, 'config.local.json.example'), '{"endpoint":"http://127.0.0.1"}\n')
  await writeFile(join(skillPath, '.env.local'), 'TOKEN=fixture\n')
  await writeFile(join(skillPath, 'compiled.pyc'), Buffer.from([0x42, 0x0d, 0x0a, 0x00]))
  const contentHash = await hashSkillDirectory(skillPath)
  const manifestStore = new SkillsManifestStore(dataDir)
  await manifestStore.write({
    version: 4,
    revision: 0,
    initializedAt: new Date().toISOString(),
    enabledPlatforms: ['codex'],
    lastScan: { scannedAt: new Date().toISOString(), fingerprint: 'fixture', platforms: ['codex'] },
    skills: [{ id: skillId, name: 'demo-skill', canonicalPath: skillPath, contentHash, updatedAt: new Date().toISOString() }],
    localSkills: [],
    endpointBindings: [],
  }, 0)
  return { dataDir, skillId, skillPath, manifestStore }
}

/** 创建一个本地专属 Skill 测试环境。 */
async function createLocalFixture() {
  const dataDir = await mkdtemp(join(tmpdir(), 'askx-local-skill-files-'))
  temporaryDirectories.push(dataDir)
  const skillId = randomUUID()
  const skillPath = join(dataDir, 'local-skills', 'local-demo')
  await mkdir(skillPath, { recursive: true })
  await writeFile(join(skillPath, 'SKILL.md'), '---\nname: local-demo\ndescription: 本地专属资源\n---\n\n旧内容\n')
  const contentHash = await hashSkillDirectory(skillPath)
  const manifestStore = new SkillsManifestStore(dataDir)
  await manifestStore.write({
    version: 4,
    revision: 0,
    initializedAt: new Date().toISOString(),
    enabledPlatforms: [],
    lastScan: { scannedAt: new Date().toISOString(), fingerprint: 'local-fixture', platforms: [] },
    skills: [],
    localSkills: [{ id: skillId, name: 'local-demo', kind: 'user', canonicalPath: skillPath, localPath: skillPath, contentHash, updatedAt: new Date().toISOString() }],
    endpointBindings: [],
  }, 0)
  return { dataDir, skillId, skillPath, manifestStore }
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('Skill 文件管理', () => {
  it('展示版本、描述和不跟随软链接的目录树', async () => {
    const fixture = await createFixture()
    const detail = await inspectManagedSkillDetail({ manifestStore: fixture.manifestStore }, fixture.skillId)
    expect(detail.version).toBe('2.0.0')
    expect(detail.description).toBe('用于验证资源编辑')
    expect(detail.fileCount).toBe(6)
    expect(detail.tree.map((node) => node.name)).toContain('references')
  })

  it('允许查看和编辑带模板后缀的已知文本文件', async () => {
    const fixture = await createFixture()
    const detail = await inspectManagedSkillDetail({ manifestStore: fixture.manifestStore }, fixture.skillId)
    const templateNode = detail.tree.find((node) => node.name === 'config.local.json.example')
    expect(templateNode?.editable).toBe(true)

    const current = await readManagedSkillFile({ manifestStore: fixture.manifestStore }, fixture.skillId, 'config.local.json.example')
    expect(current.language).toBe('json')
    const nextContent = current.content.replace('127.0.0.1', 'localhost')
    const plan = await createSkillFileUpdatePlan({ manifestStore: fixture.manifestStore }, fixture.skillId, current.path, nextContent, current.contentHash)
    await applySkillFileUpdatePlan({ manifestStore: fixture.manifestStore }, plan, { planHash: plan.hash, confirmedAt: new Date().toISOString() })
    expect(await readFile(join(fixture.skillPath, 'config.local.json.example'), 'utf8')).toContain('localhost')
  })

  it('允许查看和编辑环境文件并明确拒绝预览二进制文件', async () => {
    const fixture = await createFixture()
    const detail = await inspectManagedSkillDetail({ manifestStore: fixture.manifestStore }, fixture.skillId)
    const environmentNode = detail.tree.find((node) => node.name === '.env.local')
    const binaryNode = detail.tree.find((node) => node.name === 'compiled.pyc')
    expect(environmentNode).toMatchObject({ previewable: true, editable: true })
    expect(binaryNode).toMatchObject({ previewable: false, editable: false })

    const environmentFile = await readManagedSkillFile({ manifestStore: fixture.manifestStore }, fixture.skillId, '.env.local')
    expect(environmentFile).toMatchObject({ content: 'TOKEN=fixture\n', editable: true, language: 'ini' })
    await expect(readManagedSkillFile({ manifestStore: fixture.manifestStore }, fixture.skillId, 'compiled.pyc')).rejects.toThrow('不支持在线预览')
    const plan = await createSkillFileUpdatePlan({ manifestStore: fixture.manifestStore }, fixture.skillId, '.env.local', 'TOKEN=changed\n', environmentFile.contentHash)
    await applySkillFileUpdatePlan({ manifestStore: fixture.manifestStore }, plan, { planHash: plan.hash, confirmedAt: new Date().toISOString() })
    expect(await readFile(join(fixture.skillPath, '.env.local'), 'utf8')).toBe('TOKEN=changed\n')
  })

  it('经过计划和授权后原子更新文件并推进 manifest revision', async () => {
    const fixture = await createFixture()
    const current = await readManagedSkillFile({ manifestStore: fixture.manifestStore }, fixture.skillId, 'SKILL.md')
    const nextContent = current.content.replace('旧内容', '新内容')
    const plan = await createSkillFileUpdatePlan({ manifestStore: fixture.manifestStore }, fixture.skillId, 'SKILL.md', nextContent, current.contentHash)
    const receipt = await applySkillFileUpdatePlan({ manifestStore: fixture.manifestStore }, plan, { planHash: plan.hash, confirmedAt: new Date().toISOString() })
    expect(await readFile(join(fixture.skillPath, 'SKILL.md'), 'utf8')).toContain('新内容')
    expect(receipt.manifestRevision).toBe(2)
    expect((await fixture.manifestStore.read())?.skills[0]?.contentHash).toBe(receipt.skillContentHash)
  })

  it('拒绝路径穿越和基于过期指纹保存', async () => {
    const fixture = await createFixture()
    await expect(readManagedSkillFile({ manifestStore: fixture.manifestStore }, fixture.skillId, '../skills-manifest.json')).rejects.toThrow('路径无效')
    const current = await readManagedSkillFile({ manifestStore: fixture.manifestStore }, fixture.skillId, 'SKILL.md')
    await writeFile(join(fixture.skillPath, 'SKILL.md'), `${current.content}\n外部修改`)
    await expect(createSkillFileUpdatePlan({ manifestStore: fixture.manifestStore }, fixture.skillId, 'SKILL.md', '新内容', current.contentHash)).rejects.toThrow('Skill 内容已经变化')
  })

  it('使用同一资源管理链路查看并编辑本地专属 Skill', async () => {
    const fixture = await createLocalFixture()
    const detail = await inspectManagedSkillDetail({ manifestStore: fixture.manifestStore }, fixture.skillId)
    expect(detail).toMatchObject({ name: 'local-demo', description: '本地专属资源' })

    const current = await readManagedSkillFile({ manifestStore: fixture.manifestStore }, fixture.skillId, 'SKILL.md')
    const plan = await createSkillFileUpdatePlan({ manifestStore: fixture.manifestStore }, fixture.skillId, 'SKILL.md', current.content.replace('旧内容', '新内容'), current.contentHash)
    const receipt = await applySkillFileUpdatePlan({ manifestStore: fixture.manifestStore }, plan, { planHash: plan.hash, confirmedAt: new Date().toISOString() })
    const manifest = await fixture.manifestStore.read()

    expect(await readFile(join(fixture.skillPath, 'SKILL.md'), 'utf8')).toContain('新内容')
    expect(manifest?.skills).toHaveLength(0)
    expect(manifest?.localSkills?.[0]?.contentHash).toBe(receipt.skillContentHash)
  })

  it('拒绝本地专属 Skill 使用 AskX 本地根目录之外的路径', async () => {
    const fixture = await createLocalFixture()
    const manifest = await fixture.manifestStore.read()
    const outsidePath = join(fixture.dataDir, 'outside', 'local-demo')
    await mkdir(outsidePath, { recursive: true })
    await fixture.manifestStore.write({
      ...manifest!,
      localSkills: manifest!.localSkills!.map(skill => ({ ...skill, canonicalPath: outsidePath, localPath: outsidePath })),
    }, manifest!.revision)

    await expect(inspectManagedSkillDetail({ manifestStore: fixture.manifestStore }, fixture.skillId)).rejects.toThrow('本地专属路径超出')
  })

  it('系统内置 Skill 目录文件为只读，并拒绝生成或应用编辑计划', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'askx-system-skill-readonly-'))
    temporaryDirectories.push(dataDir)
    const canonicalRoot = join(dataDir, 'skills')
    await mkdir(canonicalRoot, { recursive: true })
    const systemRecord = await installBuiltinSkillManager(canonicalRoot)
    const manifestStore = new SkillsManifestStore(dataDir)
    await manifestStore.write({
      version: 4,
      revision: 0,
      initializedAt: new Date().toISOString(),
      enabledPlatforms: [],
      lastScan: { scannedAt: new Date().toISOString(), fingerprint: 'system-readonly', platforms: [] },
      skills: [systemRecord],
      localSkills: [],
      endpointBindings: [],
    }, 0)

    const detail = await inspectManagedSkillDetail({ manifestStore }, systemRecord.id)
    expect(detail.tree.find((node) => node.name === 'SKILL.md')?.editable).toBe(false)

    const doc = await readManagedSkillFile({ manifestStore }, systemRecord.id, 'SKILL.md')
    expect(doc.editable).toBe(false)

    await expect(createSkillFileUpdatePlan(
      { manifestStore },
      systemRecord.id,
      'SKILL.md',
      `${doc.content}\nUnauthorized edit`,
      doc.contentHash,
    )).rejects.toThrow('系统 Skill 受保护，不能在线编辑')
  })
})
