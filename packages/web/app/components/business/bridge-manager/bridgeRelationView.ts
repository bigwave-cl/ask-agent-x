/** 群组与项目关系管理消费的标准化项目记录。 */
export interface BridgeRelationProject {
    /** 项目绝对路径，作为目录唯一身份。 */
    path: string
    /** 展示名称。 */
    name: string
    /** 目录当前是否可达，未指定时默认可用。 */
    available?: boolean
    /** 项目最近更新时间（ISO 字符串）。 */
    updatedAt?: string | null
}

/** 群组记录摘要。 */
export interface BridgeRelationGroup {
    /** 飞书群唯一标识。 */
    chatId: string
    /** 飞书群显示名称。 */
    name: string
    /** 最近一次更新或活跃时间（ISO 字符串）。 */
    updatedAt?: string | null
}

/** 服务端返回的多对多关系注册表快照。 */
export interface BridgeRelationRegistry {
    /** 注册表格式版本。 */
    version: number
    /** 并发控制版本号。 */
    revision: number
    /** 全部已同步飞书群列表。 */
    groups: BridgeRelationGroup[]
    /** 群与项目的绑定关系（同一群内仅一条记录允许为 active）。 */
    projectGroups: { chatId: string, projectPath: string, active?: boolean }[]
    /** 群与会话及项目的归属记录，保留跨项目切换后的历史关联。 */
    threadGroups: { chatId: string, threadId: string, projectPath: string }[]
    /** 迁移冲突记录。 */
    migrationConflicts?: { chatId: string, projectPaths: string[] }[]
}

/** 群列表单行展示的项目摘要。 */
export interface BridgeGroupSummary {
    /** 当前群唯一激活的项目（未激活时为空）。 */
    activeProject: BridgeRelationProject | null
    /** 当前激活项目在该群下关联的会话数。 */
    activeSessions: number
    /** 该群除当前激活外保留的历史绑定项目数量。 */
    historyCount: number
    /** 该群全部已绑定项目数量。 */
    linkedCount: number
}

/** 项目列表单行展示的跨群引用摘要。 */
export interface BridgeProjectSummary {
    /** 当前正在激活该项目的群组数量。 */
    activeCount: number
    /** 仅保留历史绑定记录（非当前激活）的群组数量。 */
    historyCount: number
    /** 全部引用该项目的群组总数（大于 0 时禁止直接移除项目）。 */
    totalRefs: number
}

/** 从群组视角检视的单条项目项。 */
export interface BridgeGroupProjectItem {
    /** 目标项目信息。 */
    project: BridgeRelationProject
    /** 是否与当前群建立了关联记录。 */
    linked: boolean
    /** 是否为当前群正在激活的唯一项目。 */
    active: boolean
    /** 该群在此项目下留存的会话数量。 */
    sessions: number
}

/** 从项目视角检视的单条群组关系项。 */
export interface BridgeProjectGroupItem {
    /** 目标群组信息。 */
    group: BridgeRelationGroup
    /** 该群是否正在激活此项目。 */
    active: boolean
    /** 该群在此项目下留存的会话数量。 */
    sessions: number
}

/** 解析 ISO 时间戳为毫秒数值，非法日期返回 NaN。 */
function parseTimestamp(value?: string | null): number {
    if (!value) return Number.NaN
    return Date.parse(value)
}

/** 按更新时间对列表进行排序，无有效时间始终排在后面。 */
function compareUpdatedAt(left?: string | null, right?: string | null, direction: 'asc' | 'desc' = 'desc'): number {
    const leftTime = parseTimestamp(left)
    const rightTime = parseTimestamp(right)
    if (!Number.isFinite(leftTime)) return Number.isFinite(rightTime) ? 1 : 0
    if (!Number.isFinite(rightTime)) return -1
    return direction === 'desc' ? rightTime - leftTime : leftTime - rightTime
}

/** 构造 `(chatId, projectPath) -> sessions` 的会话计数索引。 */
function countSessionsByPair(registry?: BridgeRelationRegistry | null): Map<string, number> {
    const counts = new Map<string, number>()
    if (!registry) return counts
    for (const thread of registry.threadGroups) {
        const key = `${thread.chatId}\n${thread.projectPath}`
        counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
}

/**
 * 将长目录路径做中间省略，保留结尾两级目录，便于区分不同项目与 worktree。
 *
 * @param path 项目绝对路径。
 * @returns 适合窄列展示的路径文本。
 */
export function formatMiddleTruncatedPath(path: string): string {
    const normalized = path.trim()
    if (!normalized) return ''
    const segments = normalized.split(/[/\\]+/).filter(Boolean)
    if (segments.length >= 4 || (segments.length >= 3 && normalized.length > 34)) {
        return `…/${segments.at(-2)}/${segments.at(-1)}`
    }
    return normalized
}

/**
 * 按群组汇总当前激活项目与历史关联项目数量。
 *
 * @param registry 关系注册表。
 * @param projects 当前已知项目目录。
 * @returns 以 `chatId` 为键的群组绑定摘要映射。
 */
export function buildGroupSummaries(
    registry: BridgeRelationRegistry | null | undefined,
    projects: readonly BridgeRelationProject[],
): Map<string, BridgeGroupSummary> {
    const summaries = new Map<string, BridgeGroupSummary>()
    if (!registry) return summaries

    const projectMap = new Map(projects.map(project => [project.path, project]))
    const sessionCounts = countSessionsByPair(registry)

    for (const group of registry.groups) {
        summaries.set(group.chatId, { activeProject: null, activeSessions: 0, historyCount: 0, linkedCount: 0 })
    }

    for (const relation of registry.projectGroups) {
        const current = summaries.get(relation.chatId) ?? { activeProject: null, activeSessions: 0, historyCount: 0, linkedCount: 0 }
        current.linkedCount += 1
        if (relation.active) {
            current.activeProject = projectMap.get(relation.projectPath) ?? {
                path: relation.projectPath,
                name: relation.projectPath.split('/').pop() || relation.projectPath,
                available: false,
                updatedAt: null,
            }
            current.activeSessions = sessionCounts.get(`${relation.chatId}\n${relation.projectPath}`) ?? 0
        }
        else {
            current.historyCount += 1
        }
        summaries.set(relation.chatId, current)
    }

    return summaries
}

/**
 * 按项目汇总正在激活与保留历史绑定的群组数量。
 *
 * @param registry 关系注册表。
 * @param projects 当前已知项目目录。
 * @returns 以 `projectPath` 为键的项目引用摘要映射。
 */
export function buildProjectSummaries(
    registry: BridgeRelationRegistry | null | undefined,
    projects: readonly BridgeRelationProject[],
): Map<string, BridgeProjectSummary> {
    const summaries = new Map<string, BridgeProjectSummary>()
    for (const project of projects) {
        summaries.set(project.path, { activeCount: 0, historyCount: 0, totalRefs: 0 })
    }
    if (!registry) return summaries

    for (const relation of registry.projectGroups) {
        const current = summaries.get(relation.projectPath) ?? { activeCount: 0, historyCount: 0, totalRefs: 0 }
        if (relation.active) current.activeCount += 1
        else current.historyCount += 1
        current.totalRefs += 1
        summaries.set(relation.projectPath, current)
    }

    return summaries
}

/**
 * 从单群视角将项目拆分为「已关联（当前激活置顶 + 历史）」与「未关联」两组。
 *
 * @param registry 关系注册表。
 * @param projects 全部可选项目。
 * @param chatId 目标飞书群 ID。
 * @param query 名称或路径搜索词。
 * @param sortDirection 非激活项的时间排序方向。
 * @returns 分组排序后的关联项目与未关联项目清单。
 */
export function buildGroupProjectSections(
    registry: BridgeRelationRegistry | null | undefined,
    projects: readonly BridgeRelationProject[],
    chatId: string,
    query = '',
    sortDirection: 'asc' | 'desc' = 'desc',
): { linked: BridgeGroupProjectItem[], unbound: BridgeGroupProjectItem[] } {
    const keyword = query.trim().toLocaleLowerCase()
    const relations = new Map<string, boolean>()
    if (registry) {
        for (const item of registry.projectGroups) {
            if (item.chatId === chatId) relations.set(item.projectPath, Boolean(item.active))
        }
    }
    const sessionCounts = countSessionsByPair(registry)

    const linked: BridgeGroupProjectItem[] = []
    const unbound: BridgeGroupProjectItem[] = []

    for (const project of projects) {
        if (keyword && !`${project.name}\n${project.path}`.toLocaleLowerCase().includes(keyword)) continue
        const hasLink = relations.has(project.path)
        const active = relations.get(project.path) === true
        const sessions = sessionCounts.get(`${chatId}\n${project.path}`) ?? 0
        if (hasLink) linked.push({ project, linked: true, active, sessions })
        else unbound.push({ project, linked: false, active: false, sessions })
    }

    linked.sort((left, right) => {
        if (left.active !== right.active) return left.active ? -1 : 1
        return compareUpdatedAt(left.project.updatedAt, right.project.updatedAt, sortDirection)
    })
    unbound.sort((left, right) => compareUpdatedAt(left.project.updatedAt, right.project.updatedAt, sortDirection))

    return { linked, unbound }
}

/**
 * 从项目视角拆分所有关联飞书群为「正在激活的群」与「保留历史绑定的群」。
 *
 * @param registry 关系注册表。
 * @param projectPath 目标项目路径。
 * @returns 分组排序后的活跃群列表、历史群列表与总引用计数。
 */
export function buildProjectGroupSections(
    registry: BridgeRelationRegistry | null | undefined,
    projectPath: string,
): { active: BridgeProjectGroupItem[], history: BridgeProjectGroupItem[], totalRefs: number } {
    if (!registry) return { active: [], history: [], totalRefs: 0 }

    const groupMap = new Map(registry.groups.map(group => [group.chatId, group]))
    const sessionCounts = countSessionsByPair(registry)
    const active: BridgeProjectGroupItem[] = []
    const history: BridgeProjectGroupItem[] = []

    for (const relation of registry.projectGroups) {
        if (relation.projectPath !== projectPath) continue
        const group = groupMap.get(relation.chatId) ?? { chatId: relation.chatId, name: relation.chatId, updatedAt: null }
        const sessions = sessionCounts.get(`${relation.chatId}\n${projectPath}`) ?? 0
        if (relation.active) active.push({ group, active: true, sessions })
        else history.push({ group, active: false, sessions })
    }

    active.sort((left, right) => compareUpdatedAt(left.group.updatedAt, right.group.updatedAt, 'desc'))
    history.sort((left, right) => compareUpdatedAt(left.group.updatedAt, right.group.updatedAt, 'desc'))

    return { active, history, totalRefs: active.length + history.length }
}
