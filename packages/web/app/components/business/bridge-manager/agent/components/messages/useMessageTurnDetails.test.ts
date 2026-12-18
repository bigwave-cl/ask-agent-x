import type { BridgeConversationItem, BridgeConversationTurn } from '@askx/module-feishu-bridge/conversation-contract'
import { effectScope, nextTick, ref } from 'vue'
import { expect, test, vi } from 'vitest'
import { getThinkingMessageId, isTurnProcess, useMessageTurnDetails } from './useMessageTurnDetails'

/** 构造单轮标准消息。 */
function message(id: string, fields: Partial<BridgeConversationItem> = {}): BridgeConversationItem {
    return { id, turnId: 'turn', role: 'assistant', kind: 'message', content: id, status: 'completed', createdAt: null, ...fields }
}

/** 独立挂载列表展示状态。 */
function details(initial: BridgeConversationItem[], initialTurn: BridgeConversationTurn | null = null) {
    const messages = ref(initial)
    const thread = ref('thread')
    const turn = ref(initialTurn)
    const scope = effectScope()
    return { messages, thread, turn, scope, model: scope.run(() => useMessageTurnDetails(thread, messages, turn))! }
}

test('anchors the waiting hint to the submitted user message before and after acceptance', () => {
    const previous = message('old', { role: 'user', turnId: 'old-turn' })
    const pending = message('client-id', { role: 'user', turnId: null, clientMessageId: 'id', status: 'inProgress' })
    const accepted = { ...pending, id: 'confirmed-id', turnId: 'turn', status: 'completed' as const }
    const active: BridgeConversationTurn = { id: 'turn', runId: 'run', status: 'inProgress', channel: 'web', updatedAt: '' }
    expect(getThinkingMessageId([previous], null, true)).toBeUndefined()
    expect(getThinkingMessageId([previous, pending], null, true)).toBe(pending.id)
    expect(getThinkingMessageId([previous, accepted], active, false)).toBe(accepted.id)
    expect(getThinkingMessageId([previous, pending], null, false)).toBeUndefined()
    expect(getThinkingMessageId([previous, { ...pending, status: 'failed' }], null, true)).toBeUndefined()
    expect(getThinkingMessageId([previous, accepted], { ...active, status: 'interrupted' }, true)).toBeUndefined()
})

test('keeps waiting through empty output and clears it when the active turn renders content', () => {
    const user = message('user', { role: 'user' })
    const active: BridgeConversationTurn = { id: 'turn', runId: 'run', status: 'inProgress', channel: 'web', updatedAt: '' }
    const empty = message('assistant', { content: '', status: 'inProgress' })
    const oldAnswer = message('old-answer', { turnId: 'old-turn' })
    expect(getThinkingMessageId([user, empty, oldAnswer], active, false)).toBe(user.id)
    expect(getThinkingMessageId([user, { ...empty, kind: 'reasoning', content: ' ' }], active, false)).toBe(user.id)
    expect(getThinkingMessageId([user, { ...empty, kind: 'reasoning', content: '公开摘要' }], active, false)).toBeUndefined()
    expect(getThinkingMessageId([user, { ...empty, phase: 'commentary', content: '我看一下。' }], active, false)).toBeUndefined()
    expect(getThinkingMessageId([user, { ...empty, content: 'reply' }], active, false)).toBeUndefined()
    expect(getThinkingMessageId([user, { ...empty, kind: 'tool' }], active, false)).toBeUndefined()
})

test('keeps user disclosure choice during deltas and closes only on first final answer', async () => {
    const thinking = message('reasoning', { kind: 'reasoning', status: 'inProgress' })
    const commentary = message('prelude', { phase: 'commentary', content: '我看一下。' })
    const { model, messages, scope } = details([thinking])
    try {
        expect(model.isOpen(thinking)).toBe(true)
        model.toggle(thinking)
        messages.value = [{ ...thinking, content: 'delta' }, commentary]
        await nextTick()
        expect(model.isOpen(thinking)).toBe(false)
        model.toggle(thinking)
        const final = message('response', { phase: 'final_answer', status: 'inProgress', content: '' })
        messages.value.push(final)
        await nextTick()
        expect(model.isOpen(thinking)).toBe(true)
        messages.value[2] = { ...final, content: commentary.content }
        await nextTick()
        expect(model.isOpen(thinking)).toBe(false)
        expect(model.isOpen(commentary)).toBe(false)
        model.toggle(thinking)
        messages.value[2] = { ...final, content: 'answer delta', status: 'completed' }
        await nextTick()
        expect(model.isOpen(thinking)).toBe(true)
    }
    finally { scope.stop() }
})

test('shows an entry only for nonempty public process messages in display order', () => {
    const start = message('question', { role: 'user', turnStartedAt: '2026-01-01T01:30:00.000Z' })
    const commentary = message('commentary', { phase: 'commentary', content: '正在检查项目。' })
    const reply = message('reply', { phase: 'final_answer', turnCompletedAt: '2026-01-01T01:31:24.000Z' })
    const reversed = message('reversed', { turnId: 'later', turnStartedAt: '2026-01-01T01:30:00.000Z', turnCompletedAt: '2026-01-01T01:29:00.000Z' })
    const empty = message('empty', { kind: 'reasoning', content: '  ' })
    const { model, messages, scope } = details([start, empty, reply, reversed])
    try {
        expect(model.turns.value.get(model.keyFor(reply))?.reasoningItems).toEqual([])
        expect(model.duration(reply)).toBeNull()
        expect(model.duration(reversed)).toBeNull()
        const first = message('reasoning-one', { kind: 'reasoning' })
        const second = message('reasoning-two', { kind: 'reasoning' })
        messages.value = [start, commentary, first, message('tool', { kind: 'tool' }), second, reply]
        expect(model.turns.value.get(model.keyFor(reply))?.reasoningItems).toEqual([commentary.id, first.id, 'tool', second.id])
        expect(model.isOpen(first)).toBe(false)
        messages.value = [commentary, first]
        expect(model.duration(first)).toBeNull()
    }
    finally { scope.stop() }
})

test('uses the protocol phase and role for process disclosure independent of message text', () => {
    const text = '我看一下。'
    expect(isTurnProcess(message('commentary', { phase: 'commentary', content: text }))).toBe(true)
    expect(isTurnProcess(message('other-commentary', { phase: 'commentary', content: '正在检查项目。' }))).toBe(true)
    expect(isTurnProcess(message('final', { phase: 'final_answer', content: text }))).toBe(false)
    expect(isTurnProcess(message('legacy', { content: text }))).toBe(false)
    expect(isTurnProcess(message('user', { phase: 'commentary', role: 'user', content: text }))).toBe(false)
})

test('opens a new thread independently and keeps legacy completed answers collapsed without a recorded time', async () => {
    const thinking = message('reasoning', { kind: 'reasoning' })
    const commentary = message('commentary', { phase: 'commentary', status: 'completed' })
    const { model, messages, thread, scope } = details([thinking, commentary, message('legacy-answer')])
    try {
        expect(model.isOpen(thinking)).toBe(false)
        expect(model.duration(thinking)).toBeNull()
        model.toggle(thinking)
        expect(model.isOpen(thinking)).toBe(true)
        thread.value = 'other-thread'
        messages.value = [thinking, commentary]
        await nextTick()
        expect(model.isOpen(thinking)).toBe(true)
        model.toggle(thinking)
        thread.value = 'new-thread'
        await nextTick()
        expect(model.isOpen(thinking)).toBe(true)
    }
    finally { scope.stop() }
})

test('ticks only after public process appears and stops at the start of the final answer', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T01:30:04.000Z'))
    const user = message('question', { role: 'user', turnStartedAt: '2026-01-01T01:30:00.000Z' })
    const old = message('old-reply', { turnId: 'old', turnStartedAt: '2026-01-01T01:29:00.000Z' })
    const { messages, model, scope } = details([old, user], {
        id: 'turn', runId: 'run', channel: 'web', status: 'inProgress', updatedAt: '2026-01-01T01:30:00.000Z',
    })
    try {
        expect(model.turns.value.get(model.keyFor(user))?.reasoningItems).toEqual([])
        expect(model.duration(user)).toBeNull()
        expect(model.duration(old)).toBeNull()
        expect(vi.getTimerCount()).toBe(0)
        const process = message('process', { kind: 'reasoning', status: 'inProgress', createdAt: '2026-01-01T01:30:01.000Z' })
        messages.value = [old, user, process]
        await nextTick()
        expect(model.duration(process)).toBe(4)
        expect(vi.getTimerCount()).toBe(1)
        vi.advanceTimersByTime(2000)
        expect(model.duration(process)).toBe(6)
        const reply = message('reply', { phase: 'final_answer', status: 'inProgress', content: '', createdAt: '2026-01-01T01:30:06.000Z' })
        messages.value = [old, user, process, reply]
        await nextTick()
        expect(model.turns.value.get(model.keyFor(user))?.reasoningItems).toEqual([process.id])
        expect(model.duration(reply)).toBe(6)
        expect(vi.getTimerCount()).toBe(0)
        vi.advanceTimersByTime(5000)
        expect(model.duration(reply)).toBe(6)
    }
    finally { scope.stop(); vi.useRealTimers() }
})

test('stops ticking on thread changes and disposal', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T01:30:04.000Z'))
    const process = message('process', { kind: 'reasoning', turnStartedAt: '2026-01-01T01:30:00.000Z' })
    const activeTurn: BridgeConversationTurn = {
        id: 'turn', runId: 'run', channel: 'web', status: 'inProgress', updatedAt: '2026-01-01T01:30:00.000Z',
    }
    const { messages, model, scope, thread, turn } = details([process], activeTurn)
    try {
        expect(vi.getTimerCount()).toBe(1)
        thread.value = 'different-thread'
        messages.value = [process]
        turn.value = null
        await nextTick()
        expect(model.duration(process)).toBeNull()
        expect(vi.getTimerCount()).toBe(0)
        turn.value = activeTurn
        await nextTick()
        scope.stop()
        expect(vi.getTimerCount()).toBe(0)
    }
    finally { scope.stop(); vi.useRealTimers() }
})

test('uses recorded turn boundaries regardless of item order and individual completion times', () => {
    const user = message('user', { role: 'user', createdAt: '2026-01-01T01:30:01Z', turnStartedAt: '2026-01-01T01:30:02Z' })
    const first = message('first', { kind: 'reasoning', createdAt: '2026-01-01T01:30:05Z', completedAt: '2026-01-01T01:30:06Z' })
    const last = message('last', { phase: 'commentary', createdAt: '2026-01-01T01:30:08Z', completedAt: '2026-01-01T01:30:09Z' })
    const answer = message('answer', { phase: 'final_answer', createdAt: '2026-01-01T01:30:10Z', completedAt: '2026-01-01T01:30:58Z', turnCompletedAt: '2026-01-01T01:31:00Z' })
    const { messages, model, scope } = details([answer, last, user, first])
    try {
        expect(model.duration(first)).toBe(8)
        messages.value = [{ ...user, turnStartedAt: undefined }, first, last, answer]
        expect(model.duration(first)).toBe(9)
        messages.value = [first, last, answer]
        expect(model.duration(first)).toBeNull()
    }
    finally { scope.stop() }
})

test('keeps ticking between command cards and freezes at interrupted turn time', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T01:30:04Z'))
    const user = message('user', { role: 'user', createdAt: '2026-01-01T01:30:01Z' })
    const first = message('command', { role: 'tool', kind: 'command', content: '', completedAt: '2026-01-01T01:30:03Z' })
    const active: BridgeConversationTurn = { id: 'turn', runId: 'run', status: 'inProgress', channel: 'web', updatedAt: '' }
    const { messages, model, scope, turn } = details([user, first], active)
    try {
        expect(model.turns.value.get(model.keyFor(user))?.reasoningItems).toEqual(['command'])
        expect(model.duration(first)).toBe(3)
        vi.advanceTimersByTime(3000)
        expect(model.duration(first)).toBe(6)
        const next = message('another-command', { role: 'tool', kind: 'command', content: '', status: 'inProgress' })
        messages.value = [user, first, next]
        await nextTick()
        expect(model.turns.value.get(model.keyFor(user))?.reasoningItems).toEqual(['command', 'another-command'])
        expect(vi.getTimerCount()).toBe(1)
        turn.value = { ...active, status: 'interrupted', updatedAt: '2026-01-01T01:30:07Z' }
        await nextTick()
        expect(model.isOpen(first)).toBe(false)
        expect(model.duration(first)).toBe(6)
        expect(vi.getTimerCount()).toBe(0)
    }
    finally { scope.stop(); vi.useRealTimers() }
})

test('preserves unchanged reasoningItems array references across prepended older pages', async () => {
    const t1Reasoning = message('r1', { turnId: 't1', kind: 'reasoning' })
    const t1Reply = message('a1', { turnId: 't1', phase: 'final_answer' })
    const olderUser = message('u0', { turnId: 't0', role: 'user' })
    const { messages, model, scope } = details([t1Reasoning, t1Reply])
    try {
        const beforeDetail = model.turns.value.get('turn:t1')!
        const beforeArray = beforeDetail.reasoningItems
        const beforeSet = beforeDetail.reasoningItemSet
        messages.value = [olderUser, t1Reasoning, t1Reply]
        await nextTick()
        const afterDetail = model.turns.value.get('turn:t1')!
        expect(afterDetail.reasoningItems).toBe(beforeArray)
        expect(afterDetail.reasoningItemSet).toBe(beforeSet)
    }
    finally { scope.stop() }
})
