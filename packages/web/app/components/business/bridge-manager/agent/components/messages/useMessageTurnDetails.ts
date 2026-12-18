import { computed, ref, watch, type Ref } from 'vue'
import type { BridgeConversationItem, BridgeConversationTurn } from '@askx/module-feishu-bridge/conversation-contract'

/** 单轮消息的展示信息，原有消息位置由列表快照决定。 */
interface TurnDetails {
    /** 本轮首次出现最终回答时触发一次收起。 */
    hasFinalAnswer: boolean
    /** 可信的轮次开始时间。 */
    turnStartedAt: number | null
    /** 用户消息时间，供缺少轮次开始时间的历史使用。 */
    userStartedAt: number | null
    /** 持久化的轮次结束时间。 */
    turnCompletedAt: number | null
    /** 最终回答已经开始，包括存在开始通知但正文为空。 */
    replyStarted: boolean
    /** 最终回答开始时间，作为缺少过程结束时间时的边界。 */
    replyStartedAt: number | null
    /** 公开过程面板的可访问标识，包含工具卡。 */
    reasoningItems: string[]
    /** 公开过程面板标识集合，供卡片 O(1) 成员判定。 */
    reasoningItemSet: ReadonlySet<string>
}

/** 公开思考与助手阶段消息共享同一轮的折叠面板。 */
export function isTurnProcessText(item: BridgeConversationItem): boolean {
    return item.kind === 'reasoning' || (item.kind === 'message' && item.role === 'assistant' && item.phase === 'commentary')
}

/** 将明确的工具和计划步骤加入同轮过程；无轮次归属的旧工具保持独立。 */
export function isTurnProcess(item: BridgeConversationItem): boolean {
    return isTurnProcessText(item) || Boolean(item.turnId && item.role !== 'user'
      && (item.kind === 'plan' || item.kind === 'command' || item.kind === 'fileChange'
        || item.kind === 'tool' || (item.kind === 'unknown' && item.tool)))
}

/** 文本过程需要有可显示的文字，工具状态由卡片本身展示。 */
function hasProcessContent(item: BridgeConversationItem): boolean {
    return !isTurnProcessText(item) || Boolean(item.content.trim())
}

/** 等待中的提示紧随本轮用户消息，直到已有可见过程或回复。 */
export function getThinkingMessageId(
    messages: readonly BridgeConversationItem[],
    turn: BridgeConversationTurn | null,
    submitting: boolean,
): string | undefined {
    /** 历史或已结束轮次不能占据最新消息后的等待位置。 */
    const user = messages.findLast(item => item.role === 'user')
    if (!user || user.status === 'failed' || user.status === 'interrupted') return
    if (user.turnId === null) {
        if (submitting && user.clientMessageId && user.status === 'inProgress') return user.id
        return
    }
    if (turn?.status !== 'inProgress' || turn.id !== user.turnId) return
    /** 正文和公开过程需要文本，工具卡片则可先展示名称和运行状态。 */
    const hasVisibleOutput = messages.some(item => {
        if (item.turnId !== user.turnId || item.role === 'user') return false
        return item.kind === 'message' ? Boolean(item.content.trim()) : hasProcessContent(item)
    })
    if (!hasVisibleOutput) return user.id
}

/** 核验已记录的时间，供时间标签与耗时计算复用。 */
export function readMessageTime(value?: string | null): number | null {
    if (!value) return null
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) ? timestamp : null
}

/** 同一轮的公开思考共享展开状态，正文、工具和思考内容仍按原顺序渲染。 */
export function useMessageTurnDetails(
    threadId: Readonly<Ref<string>>,
    messages: Readonly<Ref<readonly BridgeConversationItem[]>>,
    activeTurn: Readonly<Ref<BridgeConversationTurn | null>>,
) {
    /** 用轮次标识稳定跟踪状态，兼容没有轮次标识的旧思考项。 */
    function keyFor(item: BridgeConversationItem): string {
        return item.turnId ? `turn:${item.turnId}` : `item:${item.id}`
    }

    /** 最近确认的轮次也提供当前会话中的终态时间。 */
    const currentKey = computed(() => {
        const turn = activeTurn.value
        return turn?.id ? `turn:${turn.id}` : null
    })
    /** 一次只有活跃轮次能驱动计时。 */
    const activeKey = computed(() => activeTurn.value?.status === 'inProgress' ? currentKey.value : null)

    /** 缓存各轮次上一次的 reasoningItems 引用，避免分页前插时触发未变化卡片重渲染。 */
    let previousReasoningByTurn = new Map<string, { items: string[], set: ReadonlySet<string> }>()

    /** 按消息顺序收集公开过程面板与可信的起止时间。 */
    const turns = computed(() => {
        const results = new Map<string, TurnDetails>()
        for (const item of messages.value) {
            const key = keyFor(item)
            const detail: TurnDetails = results.get(key) ?? {
                hasFinalAnswer: false,
                turnStartedAt: null,
                userStartedAt: null,
                turnCompletedAt: null,
                replyStarted: false,
                replyStartedAt: null,
                reasoningItems: [],
                reasoningItemSet: new Set(),
            }
            results.set(key, detail)
            detail.turnStartedAt ??= readMessageTime(item.turnStartedAt)
            detail.turnCompletedAt ??= readMessageTime(item.turnCompletedAt)
            if (item.role === 'user') detail.userStartedAt ??= readMessageTime(item.source?.createdAt) ?? readMessageTime(item.createdAt)
            if (isTurnProcess(item)) {
                if (hasProcessContent(item)) detail.reasoningItems.push(item.id)
            }
            else if (item.kind === 'message' && item.role === 'assistant') {
                const hasText = Boolean(item.content.trim())
                if (item.phase !== 'final_answer' && !(!item.phase && item.status === 'completed' && hasText)) continue
                detail.replyStarted = true
                const replyStartedAt = readMessageTime(item.createdAt)
                if (replyStartedAt !== null) detail.replyStartedAt = Math.min(detail.replyStartedAt ?? replyStartedAt, replyStartedAt)
                detail.hasFinalAnswer ||= hasText
            }
        }
        const nextCache = new Map<string, { items: string[], set: ReadonlySet<string> }>()
        for (const [key, detail] of results) {
            const previous = previousReasoningByTurn.get(key)
            if (
                previous
                && previous.items.length === detail.reasoningItems.length
                && previous.items.every((id, index) => id === detail.reasoningItems[index])
            ) {
                detail.reasoningItems = previous.items
                detail.reasoningItemSet = previous.set
                nextCache.set(key, previous)
            }
            else {
                const set = new Set(detail.reasoningItems)
                detail.reasoningItemSet = set
                nextCache.set(key, { items: detail.reasoningItems, set })
            }
        }
        previousReasoningByTurn = nextCache
        return results
    })

    /** 整轮活跃期间计时，工具之间的等待也计入。 */
    const liveStart = computed(() => {
        const detail = activeKey.value ? turns.value.get(activeKey.value) : undefined
        if (!detail?.reasoningItems.length || detail.replyStarted || detail.turnCompletedAt !== null) return null
        return detail.turnStartedAt ?? detail.userStartedAt
    })
    /** 当前轮次共用的本机时钟采样。 */
    const clock = ref<number | null>(null)
    watch([threadId, activeKey, liveStart], ([, , start], _, onCleanup) => {
        clock.value = null
        if (start === null) return
        clock.value = Date.now()
        const timer = setInterval(() => { clock.value = Date.now() }, 1000)
        onCleanup(() => clearInterval(timer))
    }, { immediate: true })

    /** 展开状态由用户和首次最终回答共同维护，与内容增量无关。 */
    const opened = ref(new Map<string, boolean>())
    /** 当前线程中已应用自动收起的轮次。 */
    const finished = new Set<string>()
    /** 本页实际看见回复开始时的时间，仅补充实时缺失字段。 */
    const observedReplyStarts = ref(new Map<string, number>())
    watch(threadId, () => { opened.value.clear(); finished.clear(); observedReplyStarts.value.clear() }, { flush: 'sync' })
    watch([threadId, activeKey, currentKey, turns], ([thread, active, current, details], previous) => {
        const previousActive = previous?.[1]
        if (thread === previous?.[0] && previousActive && (previousActive === active || previousActive === current)) {
            const detail = details.get(previousActive)
            if (detail?.replyStarted && detail.replyStartedAt === null && !previous?.[3]?.get(previousActive)?.replyStarted) {
                observedReplyStarts.value.set(previousActive, Date.now())
            }
        }
        for (const [key, detail] of details) {
            if ((detail.hasFinalAnswer || detail.turnCompletedAt !== null || (key === current && active !== current)) && !finished.has(key)) {
                finished.add(key)
                opened.value.set(key, false)
            }
        }
    }, { immediate: true })

    /** 返回当前公开思考的显示状态。 */
    function isOpen(item: BridgeConversationItem): boolean {
        const key = keyFor(item)
        return opened.value.get(key) ?? !turns.value.get(key)?.hasFinalAnswer
    }

    /** 在自动收起之后仍允许用户手动重新打开。 */
    function toggle(item: BridgeConversationItem): void {
        opened.value.set(keyFor(item), !isOpen(item))
    }

    /** 用时从轮次开始计算到回复开始或轮次结束。 */
    function duration(item: BridgeConversationItem): number | null {
        const key = keyFor(item)
        const detail = turns.value.get(key)
        if (!detail?.reasoningItems.length) return null
        const start = detail.turnStartedAt ?? detail.userStartedAt
        const terminalAt = detail.turnCompletedAt
          ?? (key === currentKey.value && key !== activeKey.value ? readMessageTime(activeTurn.value?.updatedAt) : null)
        const replyStartedAt = detail.replyStartedAt ?? observedReplyStarts.value.get(key)
        let end = replyStartedAt ?? terminalAt
        if (replyStartedAt !== undefined && terminalAt !== null) end = Math.min(replyStartedAt, terminalAt)
        if (end === null && key === activeKey.value && liveStart.value !== null) end = clock.value
        return start !== null && end !== null && end >= start ? Math.floor((end - start) / 1000) : null
    }

    return { turns, keyFor, isOpen, toggle, duration }
}
