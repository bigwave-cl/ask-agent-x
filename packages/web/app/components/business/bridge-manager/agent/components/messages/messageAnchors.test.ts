import type { BridgeConversationItem } from '@askx/module-feishu-bridge/conversation-contract'
import { describe, expect, it } from 'vitest'
import { extractMessageAnchors, getMessageAnchorId, resolveMessageAnchorScrollTop } from './messageAnchors'

/** 构造最小测试消息项。 */
function item(id: string, fields: Partial<BridgeConversationItem> = {}): BridgeConversationItem {
    return {
        id,
        turnId: 'turn-1',
        role: 'assistant',
        kind: 'message',
        content: '',
        status: 'completed',
        createdAt: null,
        ...fields,
    }
}

describe('消息锚点提取与滚动定位', () => {
    it('按用户消息提取锚点，并在列表以助手回复开头时补入首条助手锚点', () => {
        const list = [
            item('r-old', { kind: 'reasoning', content: '思考过程' }),
            item('a-mid', { role: 'assistant', phase: 'final_answer', content: '已读到文档，以下是结构化整理结果' }),
            item('u-1', { role: 'user', clientMessageId: 'client-1', content: '第一步\n\n确认权限' }),
            item('a-1', { role: 'assistant', phase: 'commentary', content: '正在执行' }),
            item('cmd-1', { role: 'tool', kind: 'command', content: '' }),
            item('u-2', { role: 'user', content: '', attachments: [{ id: 'att-1', name: 'feishu-image-1.jpg', kind: 'image' }] }),
        ]

        expect(extractMessageAnchors(list, '图片消息')).toEqual([
            {
                id: getMessageAnchorId(list[1]!),
                messageId: 'a-mid',
                title: '已读到文档，以下是结构化整理结果',
                role: 'assistant',
            },
            {
                id: getMessageAnchorId(list[2]!),
                messageId: 'client-1',
                title: '第一步 确认权限',
                role: 'user',
            },
            {
                id: getMessageAnchorId(list[5]!),
                messageId: 'u-2',
                title: 'feishu-image-1.jpg',
                role: 'user',
            },
        ])
    })

    it('支持 Unicode 安全截断与图片兜底标题', () => {
        const longText = '😀'.repeat(35)
        const list = [
            item('u-long', { role: 'user', content: longText }),
            item('u-empty', { role: 'user', content: '   ' }),
        ]

        const anchors = extractMessageAnchors(list, '图片消息')
        expect(anchors).toHaveLength(2)
        expect(Array.from(anchors[0]!.title)).toHaveLength(29)
        expect(anchors[0]!.title.endsWith('…')).toBe(true)
        expect(anchors[1]!.title).toBe('图片消息')
    })

    it('计算不小于零的滚动视口目标位置', () => {
        expect(resolveMessageAnchorScrollTop(500, 100, 340, 20)).toBe(720)
        expect(resolveMessageAnchorScrollTop(10, 100, 50, 20)).toBe(0)
    })
})
