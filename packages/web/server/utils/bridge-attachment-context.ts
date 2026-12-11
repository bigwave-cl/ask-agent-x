import { getBridgeGroupService } from './bridge-settings.js'

/** 校验会话归属于指定群组与项目（允许只读归档会话读取历史附件）。 */
export async function requireBridgeReadableThread(threadId: string, chatId: string, projectPath: string) {
    /** 当前群、项目和会话的关系快照。 */
    const relations = await (await getBridgeGroupService()).read()
    if (!relations.threadGroups.some(link => link.chatId === chatId && link.projectPath === projectPath && link.threadId === threadId)) {
        throw createError({ statusCode: 409, statusMessage: 'Thread is not associated with this group / 会话不属于当前群组项目' })
    }
    return relations.groups.find(group => group.chatId === chatId)?.name
}

/** 附件与发送端共享同一群组项目可写权限。 */
export async function requireBridgeWritableThread(threadId: string, chatId: string, projectPath: string) {
    /** 当前群、项目和会话的关系快照。 */
    const relations = await (await getBridgeGroupService()).read()
    if (!relations.projectGroups.some(link => link.chatId === chatId && link.projectPath === projectPath && link.active)) {
        throw createError({ statusCode: 409, statusMessage: 'Project is read-only for this group / 当前项目已归档，只能查看' })
    }
    if (!relations.threadGroups.some(link => link.chatId === chatId && link.projectPath === projectPath && link.threadId === threadId)) {
        throw createError({ statusCode: 409, statusMessage: 'Thread is not associated with this group / 会话不属于当前群组项目' })
    }
    return relations.groups.find(group => group.chatId === chatId)?.name
}
