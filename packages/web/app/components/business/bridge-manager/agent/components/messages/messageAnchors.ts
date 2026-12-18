import type { BridgeConversationItem } from '@askx/module-feishu-bridge/conversation-contract'

/** 左侧消息锚点栏消费的轻量导航项。 */
export interface BridgeMessageAnchor {
    /** 对应消息卡片的 DOM ID。 */
    id: string
    /** 对应消息的稳定列表键。 */
    messageId: string
    /** 悬停预览及无障碍播报使用的单行摘要。 */
    title: string
    /** 锚点对应消息的角色。 */
    role: 'user' | 'assistant'
}

/** 锚点预览标题的最大 Unicode 字符数。 */
const MAX_ANCHOR_TITLE_CHARS = 28

/**
 * 返回消息锚点使用的稳定 DOM 标识。
 *
 * @param item 标准会话消息项。
 * @returns 用于跳转和可见区域追踪的 DOM ID。
 */
export function getMessageAnchorId(item: Pick<BridgeConversationItem, 'id' | 'clientMessageId'>): string {
    return `bridge-msg-anchor-${encodeURIComponent(item.clientMessageId || item.id)}`
}

/**
 * 为单条消息生成紧凑的单行锚点标题。
 *
 * @param item 标准会话消息项。
 * @param imageFallback 纯图片或附件消息的默认兜底文案。
 * @returns 规范化并截断后的单行标题。
 */
function formatAnchorTitle(item: BridgeConversationItem, imageFallback: string): string {
    const compact = item.content.replace(/\s+/g, ' ').trim()
    const raw = compact || item.attachments?.[0]?.name || item.attachmentNames?.[0] || imageFallback
    const chars = Array.from(raw)
    if (chars.length <= MAX_ANCHOR_TITLE_CHARS) return raw
    return `${chars.slice(0, MAX_ANCHOR_TITLE_CHARS).join('')}…`
}

/**
 * 从当前已加载消息中提取左侧锚点列表（每轮用户提问为主，首屏截断在助手回复时补入首条助手锚点）。
 *
 * @param messages 当前消息快照列表。
 * @param imageFallback 无文本附件消息使用的本地化兜底文案。
 * @returns 按展示顺序排列的消息锚点列表。
 */
export function extractMessageAnchors(
    messages: readonly BridgeConversationItem[],
    imageFallback: string,
): BridgeMessageAnchor[] {
    const anchors: BridgeMessageAnchor[] = []
    let seenUser = false

    for (const item of messages) {
        if (item.kind !== 'message') continue
        if (item.role === 'user') {
            seenUser = true
            anchors.push({
                id: getMessageAnchorId(item),
                messageId: item.clientMessageId || item.id,
                title: formatAnchorTitle(item, imageFallback),
                role: 'user',
            })
            continue
        }
        if (!seenUser && item.role === 'assistant' && item.phase !== 'commentary' && item.content.trim()) {
            seenUser = true
            anchors.push({
                id: getMessageAnchorId(item),
                messageId: item.clientMessageId || item.id,
                title: formatAnchorTitle(item, imageFallback),
                role: 'assistant',
            })
        }
    }

    return anchors
}

/**
 * 计算目标消息卡片在 ScrollArea 视口中的精确目标 scrollTop。
 *
 * @param viewportScrollTop 当前视口 scrollTop。
 * @param viewportTop 视口相对浏览器窗口顶部的偏移。
 * @param elementTop 目标消息相对浏览器窗口顶部的偏移。
 * @param offset 顶部保留间距（像素）。
 * @returns 不小于零的目标 scrollTop。
 */
export function resolveMessageAnchorScrollTop(
    viewportScrollTop: number,
    viewportTop: number,
    elementTop: number,
    offset = 20,
): number {
    return Math.max(0, viewportScrollTop + elementTop - viewportTop - offset)
}
