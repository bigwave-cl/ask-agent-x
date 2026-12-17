import type { SkillsBatchPlan, SkillsScanReport } from '@askx/module-skills/skill-types'
import { describe, expect, it } from 'vitest'
import { createKeepDecisions, createSafeSyncDecisions, createSelectedSyncDecisions, platformLinkResultMessage, summarizeSkillsBatchPlan } from './skills-command-helpers.js'

/** 创建 CLI 决策测试所需的最小扫描报告。 */
function createReport(): SkillsScanReport {
  const validMetadata = { valid: true, name: 'demo' }
  return {
    scannedAt: '2026-08-04T00:00:00.000Z',
    platforms: ['claude'],
    platformStatuses: [],
    locations: [],
    fingerprint: 'scan-fingerprint',
    groups: [
      {
        id: 'unique',
        name: 'unique',
        hashes: ['one'],
        status: 'unique',
        recommendedAction: 'adopt',
        locations: [{ id: 'unique-source', platform: 'claude', name: 'unique', path: '/tmp/unique', kind: 'directory', contentHash: 'one', managerState: 'unmanaged', metadata: validMetadata, broken: false }],
      },
      {
        id: 'identical',
        name: 'identical',
        hashes: ['two'],
        status: 'identical',
        recommendedAction: 'merge',
        locations: [{ id: 'identical-source', platform: 'claude', name: 'identical', path: '/tmp/identical', kind: 'directory', contentHash: 'two', managerState: 'unmanaged', metadata: validMetadata, broken: false }],
      },
      {
        id: 'conflict',
        name: 'conflict',
        hashes: ['three', 'four'],
        status: 'conflict',
        recommendedAction: 'keep',
        locations: [
          { id: 'conflict-source', platform: 'claude', name: 'conflict', path: '/tmp/conflict', kind: 'directory', contentHash: 'three', managerState: 'unmanaged', metadata: validMetadata, broken: false },
          { id: 'conflict-target', platform: 'codex', name: 'conflict', path: '/tmp/conflict-target', kind: 'directory', contentHash: 'four', managerState: 'unmanaged', metadata: validMetadata, broken: false },
        ],
      },
    ],
  }
}

describe('Skills CLI helpers', () => {
  it('完整覆盖关联和取消软链的结果语义矩阵', () => {
    expect([
      platformLinkResultMessage('applied', 'link'),
      platformLinkResultMessage('skipped', 'link'),
      platformLinkResultMessage('failed', 'link'),
      platformLinkResultMessage('applied', 'unlink'),
      platformLinkResultMessage('skipped', 'unlink'),
      platformLinkResultMessage('failed', 'unlink'),
    ]).toEqual([
      'link-applied',
      'already-linked-no-action',
      'failed',
      'unlink-applied',
      'unlink-no-data',
      'failed',
    ])
  })

  it('只自动接管安全来源并保留冲突', () => {
    const report = createReport()
    expect(createSafeSyncDecisions(report)).toEqual([
      { kind: 'adopt', sourceLocationId: 'unique-source' },
      { kind: 'merge', sourceLocationId: 'identical-source' },
      { kind: 'keep', groupId: 'conflict' },
    ])
    expect(createKeepDecisions(report)).toEqual(report.groups.map((group) => ({ kind: 'keep', groupId: group.id })))
  })

  it('只同步用户勾选且可以安全处理的 Skill', () => {
    const report = createReport()
    expect(createSelectedSyncDecisions(report, ['identical', 'conflict'])).toEqual([
      { kind: 'keep', groupId: 'unique' },
      { kind: 'merge', sourceLocationId: 'identical-source' },
      { kind: 'keep', groupId: 'conflict' },
    ])
  })

  it('使用用户明确提交的冲突决策替换默认保留决策', () => {
    const report = createReport()
    expect(createSelectedSyncDecisions(report, ['unique'], [{
      kind: 'replace',
      sourceLocationId: 'conflict-source',
      targetLocationIds: ['conflict-target'],
    }])).toEqual([
      { kind: 'adopt', sourceLocationId: 'unique-source' },
      { kind: 'keep', groupId: 'identical' },
      { kind: 'replace', sourceLocationId: 'conflict-source', targetLocationIds: ['conflict-target'] },
    ])
  })

  it('按计划和扫描状态输出统一接入端确认摘要', () => {
    const report = createReport()
    const plan = {
      units: createSafeSyncDecisions(report).map((decision, index) => ({ id: String(index), skillName: report.groups[index]!.name, decision, operations: [], warnings: [] })),
      endpointOperations: [
        { kind: 'bind-endpoint', action: 'bind', platform: 'claude', source: 'builtin', name: 'Claude Code', path: '/tmp/.claude/skills', target: '/tmp/askx' },
        { kind: 'bind-endpoint', action: 'bind', platform: 'my-agent', source: 'user', name: 'My Agent', path: '/tmp/my-agent/skills', target: '/tmp/askx' },
      ],
    } as unknown as SkillsBatchPlan

    expect(summarizeSkillsBatchPlan(plan, report)).toEqual({
      total: 3,
      adopt: 1,
      merge: 1,
      keep: 1,
      conflicts: 1,
      builtinLinks: 1,
      userLinks: 1,
      endpointLinks: 2,
    })
  })
})
