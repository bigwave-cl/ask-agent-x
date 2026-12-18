import { expect, test } from 'vitest'
import type { BridgeConversationEvent, BridgeConversationItem } from '@askx/module-feishu-bridge/conversation-contract'
import { BridgeConversationState } from './bridgeConversationState'

/** 测试用标准消息。 */
const message: BridgeConversationItem = { id: 'a', turnId: 'turn', role: 'assistant', kind: 'message', content: 'old', status: 'inProgress', createdAt: null }
/** 同一执行流的完整 item 快照。 */
function event(sequence: number, item: BridgeConversationItem): BridgeConversationEvent { return { version: 1, namespace: 'home', threadId: 'thread', runId: 'run', sequence, createdAt: '2026-01-01T00:00:00Z', type: 'item.upsert', item } }

test('history requests cannot overwrite intervening live content', () => {
    const state = new BridgeConversationState('thread')
    const checkpoint = state.checkpoint()
    state.apply(event(1, { ...message, content: 'new' }))
    state.mergeSnapshot({ namespace: 'home', messages: [message], turn: null }, checkpoint)
    expect(state.messages[0]?.content).toBe('new')
    state.apply(event(1, message))
    expect(state.messages).toHaveLength(1)
    expect(state.messages[0]?.content).toBe('new')
})

test('history fills replayed null timestamps without rolling back streamed content', () => {
    const state = new BridgeConversationState('thread')
    const checkpoint = state.checkpoint()
    const history = { ...message, phase: 'final_answer', createdAt: '2026-01-01T00:00:16Z', completedAt: '2026-01-01T00:00:17Z' }
    state.apply(event(1, { ...message, phase: 'final_answer', content: 'streamed' }))
    state.mergeSnapshot({ namespace: 'home', messages: [history], turn: null }, checkpoint)
    expect(state.messages[0]).toMatchObject({ ...history, content: 'streamed' })
})

test('journal replay preserves all time fields recovered from history', () => {
    const state = new BridgeConversationState('thread')
    const history = {
        ...message,
        phase: 'final_answer',
        status: 'completed' as const,
        createdAt: '2026-01-01T00:00:16Z',
        completedAt: '2026-01-01T00:00:17Z',
        turnStartedAt: '2026-01-01T00:00:00Z',
        turnCompletedAt: '2026-01-01T00:00:17Z',
    }
    state.mergeSnapshot({ namespace: 'home', messages: [history], turn: null }, state.checkpoint())
    state.apply(event(1, { ...message, phase: 'final_answer', status: 'completed', content: 'replayed' }))
    expect(state.messages[0]).toMatchObject({ ...history, content: 'replayed' })
})

test('incremental items publish new snapshots so shallow Vue consumers render each update', () => {
    const state = new BridgeConversationState('thread')
    const empty = state.messages
    state.apply(event(1, message))
    const first = state.messages
    state.apply(event(2, { ...message, content: 'streamed' }))
    expect(first).not.toBe(empty)
    expect(state.messages).not.toBe(first)
    expect(first[0]?.content).toBe('old')
    expect(state.messages[0]?.content).toBe('streamed')
})

test('terminal items reject replayed older deltas and other namespaces', () => {
    const state = new BridgeConversationState('thread')
    state.mergeSnapshot({ namespace: 'home', messages: [{ ...message, status: 'completed', content: 'final' }], turn: null }, 0)
    state.apply(event(2, message))
    state.apply({ ...event(3, { ...message, content: 'wrong' }), namespace: 'other' })
    expect(state.messages[0]?.content).toBe('final')
})

test('stable client identity replaces a pending message without merging identical text', () => {
    const state = new BridgeConversationState('thread')
    state.addPending({ ...message, id: 'client-first', role: 'user', clientMessageId: 'first', content: 'hello' })
    state.apply(event(1, { ...message, id: 'server-first', role: 'user', clientMessageId: 'first', content: 'hello' }))
    state.apply(event(2, { ...message, id: 'server-second', role: 'user', clientMessageId: 'second', content: 'hello' }))
    expect(state.messages.map(item => item.id)).toEqual(['server-first', 'server-second'])
})

test('terminal turn protects item status from an earlier history request', () => {
    const state = new BridgeConversationState('thread')
    state.apply(event(1, message))
    const checkpoint = state.checkpoint()
    state.apply({ ...event(2, message), type: 'turn.status', turn: { id: 'turn', runId: 'run', channel: 'web', status: 'completed', updatedAt: '2026-01-01T00:00:00Z' } })
    state.mergeSnapshot({ namespace: 'home', messages: [message], turn: null }, checkpoint)
    expect(state.messages[0]?.status).toBe('completed')
})

test('send acceptance keeps history and streamed items in position and ignores unrelated journal entries', () => {
    const state = new BridgeConversationState('thread')
    const history = { ...message, id: 'history', turnId: 'previous', status: 'completed' as const }
    const pending = { ...message, id: 'client-request', turnId: null, role: 'user' as const, clientMessageId: 'request' }
    const reasoning = { ...message, id: 'thought', kind: 'reasoning' as const }
    const turn = { id: 'turn', runId: 'run', status: 'inProgress' as const, channel: 'web' as const, updatedAt: '' }
    state.mergeSnapshot({ namespace: 'home', messages: [history], turn: null }, 0)
    state.addPending(pending)
    const checkpoint = state.checkpoint()
    state.apply(event(1, { ...reasoning, content: 'streamed summary' }))
    state.mergeAccepted({
        namespace: 'home',
        messages: [{ ...history, id: 'unloaded' }, { ...pending, id: 'confirmed', turnId: 'turn' }, reasoning, message],
        turn,
    }, checkpoint)
    state.apply(event(2, pending))
    expect(state.messages.map(item => item.id)).toEqual(['history', 'confirmed', 'thought', 'a'])
    expect(state.messages[2]?.content).toBe('streamed summary')
    expect(state.turn).toEqual(turn)
})

test('initial snapshot drops stale pre-window items while retaining post-checkpoint live items and older pagination prepends cleanly', () => {
    const state = new BridgeConversationState('thread')
    // 模拟重放的旧历史先进入状态。
    state.apply(event(1, { ...message, id: 'stale-older', turnId: 'turn-old', status: 'completed', content: 'old' }))
    const checkpoint = state.checkpoint()
    // 历史首屏请求期间到达新的活跃轮次增量。
    state.apply({ ...event(2, { ...message, id: 'live-tail', turnId: 'turn-new', status: 'inProgress', content: 'live' }), runId: 'run-new', sequence: 1 })
    state.mergeSnapshot({
        namespace: 'home',
        messages: [{ ...message, id: 'window-item', turnId: 'turn-mid', status: 'completed', content: 'mid' }],
        turn: { id: 'turn-new', runId: 'run-new', status: 'inProgress', channel: 'web', updatedAt: '' },
    }, checkpoint, 'initial')
    // 首屏合并必须丢弃不在窗口内的旧项 stale-older，但保留活跃轮次新增 live-tail。
    expect(state.messages.map(item => item.id)).toEqual(['window-item', 'live-tail'])

    // 点击加载更早消息（older）时，必须把更早一页严格前插到已有消息之前。
    state.mergeSnapshot({
        namespace: 'home',
        messages: [{ ...message, id: 'stale-older', turnId: 'turn-old', status: 'completed', content: 'old' }],
        turn: { id: 'turn-new', runId: 'run-new', status: 'inProgress', channel: 'web', updatedAt: '' },
    }, state.checkpoint(), 'older')
    expect(state.messages.map(item => item.id)).toEqual(['stale-older', 'window-item', 'live-tail'])
})
