import { describe, expect, it } from 'vitest'
import {
    buildGroupProjectSections,
    buildGroupSummaries,
    buildProjectGroupSections,
    buildProjectSummaries,
    formatMiddleTruncatedPath,
    type BridgeRelationProject,
    type BridgeRelationRegistry,
} from './bridgeRelationView'

const projects: BridgeRelationProject[] = [
    { path: '/Users/bobo/Desktop/joyme/ask/ask-doc', name: 'ask-doc', available: true, updatedAt: '2026-12-10T10:00:00.000Z' },
    { path: '/Users/bobo/Desktop/joyme/ask/imagent.bot-base', name: 'imagent.bot-base', available: true, updatedAt: '2026-11-23T10:00:00.000Z' },
    { path: '/Users/bobo/Desktop/joyme/project/pg-web-node-feat-1210videoupscaler-wt', name: 'pg-web-wt', available: true, updatedAt: '2026-12-12T10:00:00.000Z' },
    { path: '/tmp/unused', name: 'unused', available: true, updatedAt: null },
]

const registry: BridgeRelationRegistry = {
    version: 2,
    revision: 7,
    groups: [
        { chatId: 'g-1', name: 'pg-波波-test', updatedAt: '2026-12-10T08:00:00.000Z' },
        { chatId: 'g-2', name: '产品需求同步群', updatedAt: '2026-12-12T08:00:00.000Z' },
        { chatId: 'g-3', name: 'open-tt', updatedAt: null },
    ],
    projectGroups: [
        { chatId: 'g-1', projectPath: '/Users/bobo/Desktop/joyme/ask/ask-doc', active: true },
        { chatId: 'g-1', projectPath: '/Users/bobo/Desktop/joyme/ask/imagent.bot-base', active: false },
        { chatId: 'g-2', projectPath: '/Users/bobo/Desktop/joyme/ask/ask-doc', active: true },
        { chatId: 'g-2', projectPath: '/Users/bobo/Desktop/joyme/ask/imagent.bot-base', active: false },
        { chatId: 'g-3', projectPath: '/Users/bobo/Desktop/joyme/ask/imagent.bot-base', active: false },
    ],
    threadGroups: [
        { chatId: 'g-1', projectPath: '/Users/bobo/Desktop/joyme/ask/ask-doc', threadId: 't-1' },
        { chatId: 'g-1', projectPath: '/Users/bobo/Desktop/joyme/ask/imagent.bot-base', threadId: 't-2' },
        { chatId: 'g-1', projectPath: '/Users/bobo/Desktop/joyme/ask/imagent.bot-base', threadId: 't-3' },
        { chatId: 'g-2', projectPath: '/Users/bobo/Desktop/joyme/ask/ask-doc', threadId: 't-4' },
    ],
}

describe('桥接多对多关系视图计算', () => {
    it('路径中间省略保留结尾两级目录，短路径保持原样', () => {
        expect(formatMiddleTruncatedPath('/Users/bobo/Desktop/joyme/ask/ask-doc')).toBe('…/ask/ask-doc')
        expect(formatMiddleTruncatedPath('/Users/bobo/Desktop/joyme/project/pg-web-node-feat-1210videoupscaler-wt'))
            .toBe('…/project/pg-web-node-feat-1210videoupscaler-wt')
        expect(formatMiddleTruncatedPath('/tmp/unused')).toBe('/tmp/unused')
    })

    it('正确统计群组激活项目与历史关联数量，并支持项目跨群聚合', () => {
        const groupSummaries = buildGroupSummaries(registry, projects)
        expect(groupSummaries.get('g-1')).toMatchObject({
            activeProject: { name: 'ask-doc' },
            activeSessions: 1,
            historyCount: 1,
            linkedCount: 2,
        })
        expect(groupSummaries.get('g-3')).toMatchObject({
            activeProject: null,
            activeSessions: 0,
            historyCount: 1,
            linkedCount: 1,
        })

        const projectSummaries = buildProjectSummaries(registry, projects)
        expect(projectSummaries.get('/Users/bobo/Desktop/joyme/ask/ask-doc')).toEqual({
            activeCount: 2,
            historyCount: 0,
            totalRefs: 2,
        })
        expect(projectSummaries.get('/Users/bobo/Desktop/joyme/ask/imagent.bot-base')).toEqual({
            activeCount: 0,
            historyCount: 3,
            totalRefs: 3,
        })
        expect(projectSummaries.get('/tmp/unused')).toEqual({
            activeCount: 0,
            historyCount: 0,
            totalRefs: 0,
        })
    })

    it('单群视角固定将激活项置顶，其余历史与未关联项各自按时间排序并支持筛选', () => {
        const sections = buildGroupProjectSections(registry, projects, 'g-1')
        expect(sections.linked.map(item => `${item.project.name}:${item.active}:${item.sessions}`)).toEqual([
            'ask-doc:true:1',
            'imagent.bot-base:false:2',
        ])
        expect(sections.unbound.map(item => item.project.name)).toEqual([
            'pg-web-wt',
            'unused',
        ])

        const filtered = buildGroupProjectSections(registry, projects, 'g-1', 'imagent')
        expect(filtered.linked.map(item => item.project.name)).toEqual(['imagent.bot-base'])
        expect(filtered.unbound).toEqual([])
    })

    it('项目视角拆分为正在激活的群与历史留痕的群', () => {
        const askDocSections = buildProjectGroupSections(registry, '/Users/bobo/Desktop/joyme/ask/ask-doc')
        expect(askDocSections.active.map(item => item.group.name)).toEqual(['产品需求同步群', 'pg-波波-test'])
        expect(askDocSections.history).toEqual([])
        expect(askDocSections.totalRefs).toBe(2)

        const legacySections = buildProjectGroupSections(registry, '/Users/bobo/Desktop/joyme/ask/imagent.bot-base')
        expect(legacySections.active).toEqual([])
        expect(legacySections.history.map(item => `${item.group.name}:${item.sessions}`)).toEqual([
            '产品需求同步群:0',
            'pg-波波-test:2',
            'open-tt:0',
        ])
        expect(legacySections.totalRefs).toBe(3)
    })
})
