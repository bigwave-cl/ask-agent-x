import type { BridgeConversationEvent, BridgeConversationItem, BridgeConversationSnapshot, BridgeConversationTurn } from '@askx/module-feishu-bridge/conversation-contract'

/** 前端会话的唯一消息写入 owner，协议解析仍由模块负责。 */
export class BridgeConversationState {
    /** 当前线程身份。 */
    readonly threadId: string
    /** 当前 Codex Home 命名空间。 */
    namespace = ''
    /** 有序消息快照。 */
    messages: BridgeConversationItem[] = []
    /** 最新执行轮次。 */
    turn: BridgeConversationTurn | null = null
    /** 已消费事件的流内位置。 */
    private sequences = new Map<string, number>()
    /** 全局本地提交版本，保护历史加载期间到达的新消息。 */
    private revision = 0
    /** 每个消息最后被实时更新的本地版本。 */
    private touched = new Map<string, number>()
    /** 轮次最后一次实时提交的本地版本。 */
    private turnRevision = 0
    constructor(threadId: string) { this.threadId = threadId }
    /** 捕获历史请求开始位置。 */
    checkpoint(): number { return this.revision }
    /** 合并历史快照，旧请求不能覆盖期间收到的实时内容；首屏模式禁止旧遗留项尾插到列表末尾。 */
    mergeSnapshot(snapshot: BridgeConversationSnapshot, since: number, mode: 'initial' | 'older' = 'initial'): void {
        if (this.namespace && snapshot.namespace !== this.namespace) return
        this.namespace = snapshot.namespace
        const previous = new Map(this.messages.map(item => [item.id, item]))
        const result: BridgeConversationItem[] = []
        for (const item of snapshot.messages) {
            const live = previous.get(item.id)
            result.push(this.mergeItem(item, live, since))
            previous.delete(item.id)
        }
        if (mode === 'older') {
            this.messages = [...result, ...previous.values()]
        }
        else {
            const activeTurnId = snapshot.turn?.status === 'inProgress' ? snapshot.turn.id : null
            const trailingLive = [...previous.values()].filter(item => (
                item.id.startsWith('client-')
                || (this.touched.get(item.id) ?? 0) > since
                || Boolean(activeTurnId && item.turnId === activeTurnId)
            ))
            this.messages = [...result, ...trailingLive]
        }
        this.removeConfirmedPlaceholders()
        this.mergeTurn(snapshot.turn, since)
    }

    /** 发送响应只确认相关记录，已展示的历史及实时项保留原位。 */
    mergeAccepted(snapshot: BridgeConversationSnapshot, since: number): void {
        if (this.namespace && snapshot.namespace !== this.namespace) return
        this.namespace = snapshot.namespace
        for (const item of snapshot.messages) {
            const previous = this.messages.find(message => this.matches(message, item))
            if (!previous && (!snapshot.turn?.id || item.turnId !== snapshot.turn.id)) continue
            this.upsert(this.mergeItem(item, previous, since))
        }
        this.mergeTurn(snapshot.turn, since)
    }

    /** 只在请求之后没有较新的实时轮次状态时接纳同轮快照。 */
    private mergeTurn(turn: BridgeConversationTurn | null, since: number): void {
        if (!turn || (this.turn && turn.runId < this.turn.runId)) return
        if (this.turn?.runId === turn.runId) {
            if (this.turnRevision > since) return
            if (this.turn.status !== 'inProgress' && turn.status === 'inProgress') return
        }
        this.turn = turn
    }

    /** 以服务端身份或稳定发送标识匹配同一条消息。 */
    private matches(previous: BridgeConversationItem, item: BridgeConversationItem): boolean {
        return previous.id === item.id || Boolean(item.clientMessageId && previous.clientMessageId === item.clientMessageId)
    }

    /** 独立合并已知时间，保留正文与状态的既有优先级。 */
    private mergeItem(item: BridgeConversationItem, previous: BridgeConversationItem | undefined, since: number): BridgeConversationItem {
        if (!previous) return item
        if (item.id.startsWith('client-') && !previous.id.startsWith('client-')) return previous
        /** 实时正文与已确认终态继续优先于旧快照。 */
        const keepsTerminal = previous.status !== 'inProgress' && item.status === 'inProgress' && !previous.id.startsWith('client-')
        const keepsLive = (this.touched.get(previous.id) ?? 0) > since && previous.id === item.id
        /** 两个快照各自提供缺失字段，空值不能清除已知时间。 */
        const [preferred, fallback] = keepsTerminal || keepsLive ? [previous, item] : [item, previous]
        return {
            ...(keepsTerminal ? preferred : { ...fallback, ...preferred }),
            createdAt: preferred.createdAt ?? fallback.createdAt ?? null,
            completedAt: preferred.completedAt ?? fallback.completedAt,
            turnStartedAt: preferred.turnStartedAt ?? fallback.turnStartedAt,
            turnCompletedAt: preferred.turnCompletedAt ?? fallback.turnCompletedAt,
        }
    }

    /** 加入一次待确认的发送，后续按 clientMessageId 原位替换。 */
    addPending(item: BridgeConversationItem): void { this.upsert(item) }
    /** 仅标记对应本地发送，不修改已经由服务端确认的消息。 */
    failPending(clientMessageId: string): void {
        this.messages = this.messages.map(item => item.id === `client-${clientMessageId}` ? { ...item, status: 'failed' } : item)
    }

    /** 同一执行流只接受递增序号，历史终态不被回放的旧增量降级。 */
    apply(event: BridgeConversationEvent): void {
        if (event.threadId !== this.threadId || event.version !== 1) return
        if (this.namespace && this.namespace !== event.namespace) return
        this.namespace = event.namespace
        if (event.sequence <= (this.sequences.get(event.runId) ?? 0)) return
        this.sequences.set(event.runId, event.sequence)
        this.revision++
        if (event.type === 'item.upsert') {
            const previous = this.messages.find(item => this.matches(item, event.item))
            const item = this.mergeItem(event.item, previous, this.revision)
            if (item !== previous) this.upsert(item)
        }
        if (event.type === 'turn.status' && (!this.turn || event.runId >= this.turn.runId)) {
            if (this.turn?.runId === event.runId && this.turn.status !== 'inProgress' && event.turn.status === 'inProgress') return
            this.turn = event.turn
            this.turnRevision = this.revision
            if (event.turn.status !== 'inProgress') this.messages = this.messages.map(item => {
                if (item.turnId !== event.turn.id || item.status !== 'inProgress') return item
                this.touched.set(item.id, this.revision)
                return { ...item, status: event.turn.status }
            })
        }
    }

    /** 同一客户端消息确认后保留服务端身份及其稳定位置。 */
    private upsert(item: BridgeConversationItem): void {
        const index = this.messages.findIndex(previous => this.matches(previous, item))
        this.messages = index < 0
            ? [...this.messages, item]
            : this.messages.map((previous, position) => position === index ? { ...previous, ...item } : previous)
        this.revision++
        this.touched.set(item.id, this.revision)
    }

    /** 快照与实时交叉到达时删除已经确认的本地占位。 */
    private removeConfirmedPlaceholders(): void {
        const confirmed = new Set(this.messages.filter(item => !item.id.startsWith('client-')).map(item => item.clientMessageId).filter(Boolean))
        this.messages = this.messages.filter(item => !item.id.startsWith('client-') || !confirmed.has(item.clientMessageId))
    }
}
