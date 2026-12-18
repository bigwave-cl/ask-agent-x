import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync, statSync, realpathSync, watch } from 'node:fs'
import { resolve, join } from 'node:path'
import type { BridgeConversationAttachment, BridgeConversationEvent, BridgeConversationItem, BridgeConversationSnapshot, BridgeConversationSource, BridgeConversationTurn } from './conversation-contract.js'
import { conversationRecord, conversationTimestamp, normalizeConversationItem, normalizeConversationStatus } from './conversation-normalizer.js'

/** 轮次起止时间及各消息完成时刻，与事件保留期分开持久化。 */
interface RunTiming {
  /** 执行开始时间。 */
  turnStartedAt?: string
  /** 执行进入终态的时间。 */
  turnCompletedAt?: string
  /** 按原生消息标识索引的开始时间。 */
  startedItems?: Record<string, string>
  /** 按原生消息标识索引的完成时间。 */
  completedItems?: Record<string, string>
}

/** 附件轮次中用户消息的展示快照。 */
type AttachmentMessage = Pick<BridgeConversationItem, 'content' | 'attachments'> & Required<Pick<BridgeConversationItem, 'attachmentNames'>>

/** 持久化来源不随有界事件队列清理。 */
interface SourceRecord {
  /** 消息所属轮次。 */
  turnId: string | null
  /** 客户端稳定消息身份。 */
  clientMessageId: string
  /** 服务端用户 item 标识。 */
  itemIds: string[]
  /** 渠道来源快照。 */
  source: BridgeConversationSource
  /** 长期保留的执行和消息时间。 */
  timing?: RunTiming
  /** 附件轮次只记录原始用户正文和文件名。 */
  attachmentMessage?: AttachmentMessage
}
/** 一个执行分区的原子快照，始终只有创建它的进程写入。 */
interface RunRecord {
  /** 数据格式版本。 */
  version: 1
  /** 所属线程。 */
  threadId: string
  /** 执行 owner 进程。 */
  pid: number
  /** 更新时间。 */
  updatedAt: string
  /** 当前完整消息。 */
  messages: BridgeConversationItem[]
  /** 当前执行状态。 */
  turn: BridgeConversationTurn
  /** 有界事件队列。 */
  events: BridgeConversationEvent[]
}
/** 生成受管文件名，外部标识不得直接进入文件路径。 */
function key(value: string): string { return createHash('sha256').update(value).digest('hex').slice(0, 32) }
/** 通过同目录临时文件提交，避免读取半写入数据。 */
function atomicWrite(path: string, value: unknown): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 })
  renameSync(`${path}.tmp`, path)
}

/** 为助手文本、公开推理摘要和工具记录分段用时。 */
function isTimedItem(item: BridgeConversationItem): boolean {
  return item.role === 'tool' || (item.role === 'assistant' && (item.kind === 'message' || item.kind === 'reasoning'))
}

/** 从旧日志中恢复同一执行的成对状态时间和已完成回答时间。 */
function legacyTiming(record: RunRecord): RunTiming | undefined {
  /** 只读原生身份已绑定并记录明确终态的分区，忽略进程丢失等推断状态。 */
  const turn = record.turn
  if (!turn.id || turn.status === 'inProgress' || turn.error) return
  /** 沿既有分区顺序校验事件归属。 */
  const events = record.events.filter(event => event.threadId === record.threadId && event.runId === turn.runId)
  /** 首个已绑定的 inProgress 状态才代表该次执行的开始。 */
  const start = events.find(event => event.type === 'turn.status' && event.turn.id === turn.id && event.turn.runId === turn.runId && event.turn.status === 'inProgress')
  /** 明确终态必须同属该轮次以及该执行分区。 */
  const end = events.findLast(event => event.type === 'turn.status' && event.turn.id === turn.id && event.turn.runId === turn.runId && event.turn.status === turn.status)
  if (start?.type !== 'turn.status' || end?.type !== 'turn.status' || start.sequence >= end.sequence) return
  const turnStartedAt = conversationTimestamp(start.turn.updatedAt, 'seconds')
  const turnCompletedAt = conversationTimestamp(end.turn.updatedAt, 'seconds')
  if (!turnStartedAt || !turnCompletedAt || turnStartedAt > turnCompletedAt) return
  /** 只使用首个进行中及已完成的匹配消息事件作为分段边界。 */
  const startedItems: Record<string, string> = Object.create(null)
  const completedItems: Record<string, string> = Object.create(null)
  for (const event of events) {
    if (event.type !== 'item.upsert' || event.sequence <= start.sequence || event.sequence >= end.sequence) continue
    const { item } = event
    if (item.turnId !== turn.id || !isTimedItem(item)) continue
    /** 某些旧事件仅包含观察时间。 */
    const observedAt = conversationTimestamp(event.createdAt, 'seconds')
    if (!observedAt || observedAt < turnStartedAt || observedAt > turnCompletedAt) continue
    if (item.status === 'inProgress' && !completedItems[item.id]) startedItems[item.id] ??= observedAt
    if (item.status === 'completed') completedItems[item.id] ??= observedAt
  }
  return { turnStartedAt, turnCompletedAt, startedItems, completedItems }
}

/** 共享来源与跨进程事件的唯一存储 owner。 */
export class BridgeConversationStore {
  /** CODEX_HOME 的实际目录隔离标识。 */
  readonly namespace: string
  /** 有界执行记录目录。 */
  private readonly directory: string
  /** 长期来源资料目录。 */
  private readonly sourcesDirectory: string
  /** 按文件修改信息复用已验证记录，避免重复解码正文。 */
  private cache = new Map<string, { stamp: string; record: RunRecord }>()
  /** 按线程目录缓存已解析的来源记录，避免每次读取历史和分页同步重复读盘。 */
  private sourcesCache = new Map<string, Map<string, { stamp: string; record: SourceRecord }>>()
  constructor(codexHome: string, stateDir = join(codexHome, 'askx-relay')) {
    /** 不存在的隔离目录仍使用规范化绝对路径。 */
    let home = resolve(codexHome)
    try { home = realpathSync(home) } catch { /* 首次启动前目录可以不存在。 */ }
    this.namespace = key(home)
    this.directory = join(stateDir, 'conversations', this.namespace, 'events')
    this.sourcesDirectory = join(stateDir, 'conversations', this.namespace, 'sources')
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    mkdirSync(this.sourcesDirectory, { recursive: true, mode: 0o700 })
  }
  /** 创建执行分区；调用方须已持有既有跨进程会话锁。 */
  begin(threadId: string, source: BridgeConversationSource, clientMessageId: string, content: string, attachmentNames: readonly string[] = [], attachments: readonly BridgeConversationAttachment[] = []): BridgeConversationRun {
    this.prune()
    return new BridgeConversationRun(this, threadId, source, clientMessageId, content, attachmentNames, attachments)
  }
  /** 来源单独持久化，不受实时事件容量和保留期限影响。 */
  saveSource(threadId: string, runId: string, source: SourceRecord): void {
    const directory = join(this.sourcesDirectory, key(threadId))
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    atomicWrite(join(directory, `${runId}.json`), source)
  }
  /** 原生命名通知独立于 turn 生命周期，空名称只使目录失效。 */
  ingestTitleNotification(method: string, params: Record<string, unknown>): void {
    if (method === 'thread/name/updated' && typeof params.threadId === 'string') this.notifyCatalog(params.threadId, typeof params.threadName === 'string' ? params.threadName : undefined)
  }
  /** 将命名等不属于执行轮次的变更发布为独立单写入分区。 */
  notifyCatalog(threadId = '', title?: string): void {
    this.prune()
    const runId = `${Date.now()}-${randomUUID()}`
    const createdAt = new Date().toISOString()
    const base = { version: 1 as const, namespace: this.namespace, threadId, runId, sequence: 1, createdAt }
    const events: BridgeConversationEvent[] = [{ ...base, type: 'catalog.changed' }]
    if (title) events.push({ ...base, sequence: 2, type: 'thread.title', title })
    this.save(runId, { version: 1, threadId, pid: process.pid, updatedAt: createdAt, messages: [], turn: { id: null, runId, channel: 'web', status: 'completed', updatedAt: createdAt }, events })
  }
  /** 保存完整快照及有界队列；来源由单独入口持久化。 */
  save(runId: string, record: RunRecord): void { atomicWrite(join(this.directory, `${runId}.json`), record) }
  /** 订阅跨进程原子提交，调用方负责取消订阅。 */
  subscribe(listener: () => void): () => void {
    const watcher = watch(this.directory, (_event, filename) => { if (filename?.endsWith('.json')) listener() })
    watcher.on('error', listener)
    return () => watcher.close()
  }
  /** 只读取本模块格式的记录；损坏分区不能影响其他会话。 */
  private records(): RunRecord[] {
    const result: RunRecord[] = []
    const names = new Set(readdirSync(this.directory).filter(name => /^\d+-[\da-f-]+\.json$/u.test(name)))
    for (const name of this.cache.keys()) if (!names.has(name)) this.cache.delete(name)
    for (const name of names) {
      try {
        const path = join(this.directory, name)
        const info = statSync(path)
        const stamp = `${info.mtimeMs}:${info.size}`
        let cached = this.cache.get(name)
        if (!cached || cached.stamp !== stamp) {
          const value = JSON.parse(readFileSync(path, 'utf8')) as RunRecord
          if (value.version !== 1 || typeof value.threadId !== 'string' || !Array.isArray(value.events) || !Array.isArray(value.messages) || !value.turn?.runId) continue
          cached = { stamp, record: value }
          this.cache.set(name, cached)
        }
        let record = cached.record
        if (record.turn.status === 'inProgress') {
          try { process.kill(record.pid, 0) } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
              const turn: BridgeConversationTurn = { ...record.turn, status: 'failed', canInterrupt: false, error: 'Execution process exited / 执行进程已退出' }
              const last = record.events.at(-1)
              const terminal: BridgeConversationEvent = { version: 1, namespace: this.namespace, threadId: record.threadId, runId: turn.runId, sequence: (last?.sequence ?? 0) + 1, createdAt: record.updatedAt, type: 'turn.status', turn }
              record = { ...record, turn, messages: record.messages.map(item => item.status === 'inProgress' ? { ...item, status: 'failed' } : item), events: [...record.events, terminal] }
            }
          }
        }
        result.push(record)
      } catch { /* 未知或损坏记录不加入业务状态。 */ }
    }
    return result.sort((a, b) => a.turn.runId.localeCompare(b.turn.runId))
  }
  /** 返回首次 SSE 建连时的高水位游标，跳过已终态历史分区和过期目录通知，仅保留目标线程的活跃轮次。 */
  initialCursor(threadId?: string): Record<string, number> {
    const runs: Record<string, number> = {}
    for (const record of this.records()) {
      if (record.turn.status === 'inProgress' && record.threadId === threadId) continue
      for (const event of record.events) {
        if (event.threadId !== threadId && event.type !== 'catalog.changed' && event.type !== 'thread.title') continue
        const previous = runs[event.runId] ?? 0
        if (event.sequence > previous) runs[event.runId] = event.sequence
      }
    }
    return runs
  }
  /** 读取有界事件，未选中会话只下发目录失效及标题。 */
  events(threadId?: string): BridgeConversationEvent[] {
    return this.records().flatMap(record => record.events.filter(event => event.threadId === threadId || event.type === 'catalog.changed' || event.type === 'thread.title'))
  }
  /** 快照不依赖有界队列，长执行不会丢失前面的消息和来源。 */
  read(threadId: string): BridgeConversationSnapshot {
    return this.snapshot(this.threadRecords(threadId))
  }
  /** 读取指定会话的执行分区。 */
  private threadRecords(threadId: string): RunRecord[] {
    /** 每个执行分区自创建起就有一条用户消息，目录通知分区没有消息。 */
    return this.records().filter(record => record.threadId === threadId && record.messages.length > 0)
  }
  /** 用已有分区生成快照，让历史读取和快照共用同一次磁盘扫描。 */
  private snapshot(records: RunRecord[]): BridgeConversationSnapshot {
    return { namespace: this.namespace, messages: records.flatMap(record => record.messages), turn: records.at(-1)?.turn ?? null }
  }
  /** 按稳定身份补回来源并合并实时记录，禁止通过相同文本猜测身份。 */
  mergeHistory(threadId: string, history: BridgeConversationItem[], includeLive = true): BridgeConversationSnapshot {
    const records = this.threadRecords(threadId)
    const snapshot = this.snapshot(records)
    const threadKey = key(threadId)
    const sources: SourceRecord[] = []
    try {
      const directory = join(this.sourcesDirectory, threadKey)
      const files = readdirSync(directory).filter(file => /^\d+-[\da-f-]+\.json$/u.test(file))
      const names = new Set(files)
      let dirCache = this.sourcesCache.get(threadKey)
      if (!dirCache) {
        dirCache = new Map()
        this.sourcesCache.set(threadKey, dirCache)
      }
      for (const cachedName of dirCache.keys()) if (!names.has(cachedName)) dirCache.delete(cachedName)
      for (const file of files) {
        try {
          const path = join(directory, file)
          const info = statSync(path)
          const stamp = `${info.mtimeMs}:${info.size}`
          let cached = dirCache.get(file)
          if (!cached || cached.stamp !== stamp) {
            const value = JSON.parse(readFileSync(path, 'utf8')) as SourceRecord
            if (!value.source || !Array.isArray(value.itemIds) || typeof value.clientMessageId !== 'string') continue
            cached = { stamp, record: value }
            dirCache.set(file, cached)
          }
          sources.push(cached.record)
        } catch { /* 单个来源记录损坏时保留历史正文。 */ }
      }
    } catch {
      this.sourcesCache.delete(threadKey)
      /* 旧会话可能尚无独立来源记录。 */
    }
    const messages = new Map<string, BridgeConversationItem>()
    /** 用户身份仅参与来源补全，轮次时间按原生轮次归属。 */
    const timingByTurn = new Map(sources.flatMap(source => source.turnId && source.timing ? [[source.turnId, source.timing] as const] : []))
    /** 旧版历史缺少客户端标识时，按对应附件轮次恢复用户消息。 */
    const attachmentsByTurn = new Map(sources.flatMap(source => source.turnId && source.attachmentMessage ? [[source.turnId, source] as const] : []))
    /** 已合并到原生历史的附件消息身份。 */
    const historyAttachmentIds = new Set<string>()
    /** 已写入新格式时间的轮次无需再从有界事件推断。 */
    for (const record of records) {
      if (!record.turn.id || timingByTurn.has(record.turn.id)) continue
      const timing = legacyTiming(record)
      if (timing) timingByTurn.set(record.turn.id, timing)
    }
    for (const item of history) {
      const source = item.role === 'user'
        ? sources.find(source => source.itemIds.includes(item.id) || (item.clientMessageId && source.clientMessageId === item.clientMessageId))
          ?? (item.turnId ? attachmentsByTurn.get(item.turnId) : undefined)
        : undefined
      if (source?.attachmentMessage) {
        if (historyAttachmentIds.has(source.clientMessageId)) continue
        historyAttachmentIds.add(source.clientMessageId)
      }
      /** 以实时已确认的附件消息身份归并，避免旧版历史换标识后出现重复行。 */
      const id = (source?.attachmentMessage && source.itemIds[0]) || item.id
      /** 优先使用原生消息自带的时间。 */
      const timing = item.turnId ? timingByTurn.get(item.turnId) : undefined
      /** 来源文件只按实际保存的消息键恢复起止时刻。 */
      const startedItems = timing?.startedItems
      const completedItems = timing?.completedItems
      const createdAt = item.createdAt ?? (startedItems && Object.hasOwn(startedItems, item.id) ? startedItems[item.id] : undefined) ?? source?.source.createdAt ?? null
      const completedAt = item.completedAt ?? (completedItems && Object.hasOwn(completedItems, item.id) ? completedItems[item.id] : undefined)
      const turnStartedAt = item.turnStartedAt ?? timing?.turnStartedAt
      const turnCompletedAt = item.turnCompletedAt ?? timing?.turnCompletedAt
      messages.set(id, {
        ...item,
        id,
        createdAt,
        ...(source ? { source: source.source, clientMessageId: source.clientMessageId } : {}),
        ...source?.attachmentMessage,
        ...(completedAt ? { completedAt } : {}),
        ...(turnStartedAt ? { turnStartedAt } : {}),
        ...(turnCompletedAt ? { turnCompletedAt } : {}),
      })
    }
    /** 仅允许最新执行分区中的无 turnId 项或活跃轮次追加到尾部，避免旧分区遗留项尾插错序。 */
    const latestRunItemIds = new Set((records.at(-1)?.messages ?? []).map(item => item.id))
    for (const item of snapshot.messages) {
      if (!includeLive && !messages.has(item.id)) continue
      if (!messages.has(item.id) && item.turnId && item.turnId !== snapshot.turn?.id) continue
      if (!messages.has(item.id) && !item.turnId && !latestRunItemIds.has(item.id)) continue
      if (item.id.startsWith('client-') && [...messages.values()].some(existing => existing.clientMessageId === item.clientMessageId)) continue
      const previous = messages.get(item.id)
      const live = snapshot.turn?.status === 'inProgress' && item.turnId === snapshot.turn.id
      /** 按轮次状态选择历史或实时快照，并保留已累计的公开摘要。 */
      const merged = previous && previous.status !== 'inProgress' && !live ? { ...item, ...previous, ...(item.source ? { source: item.source } : {}) } : { ...previous, ...item }
      if (merged.kind === 'reasoning' && !merged.content) merged.content = item.content || previous?.content || ''
      merged.createdAt ??= previous?.createdAt ?? item.createdAt
      messages.set(item.id, merged)
    }
    return { ...snapshot, messages: [...messages.values()] }
  }
  /** 仅清理本模块已完成的旧事件分区，长期来源记录不删除。 */
  private prune(): void {
    const records = this.records()
    for (const [index, record] of records.entries()) {
      if (record.turn.status === 'inProgress' || (index >= records.length - 200 && Date.now() - Date.parse(record.updatedAt) < 86400000)) continue
      const name = `${record.turn.runId}.json`
      try { unlinkSync(join(this.directory, name)); this.cache.delete(name) } catch { /* 并发清理或已经删除均可忽略。 */ }
    }
  }
}

/** 单个执行内的消息和轮次提交入口。 */
export class BridgeConversationRun {
  /** 单写入方执行标识。 */
  readonly runId = `${Date.now()}-${randomUUID()}`
  /** 有界传输队列。 */
  private events: BridgeConversationEvent[] = []
  /** 当前完整消息索引。 */
  private items = new Map<string, BridgeConversationItem>()
  /** 推理摘要按协议段索引累积。 */
  private summaries = new Map<string, Map<number, string>>()
  /** 单调递增序号。 */
  private sequence = 0
  /** 当前轮次状态。 */
  private turn: BridgeConversationTurn
  /** 合并密集文本更新的写入计时器。 */
  private timer: ReturnType<typeof setTimeout> | undefined
  /** 稳定的用户消息服务端标识。 */
  private userIds: string[] = []
  /** 启动和终态时间以首次观测到的运行事件为准。 */
  private timing: RunTiming = {}
  /** 用户消息首次被桥接接收的时间。 */
  private readonly userCreatedAt: string
  /** 带附件的用户消息在实时与持久化事件中用同一展示结构。 */
  private readonly attachmentMessage?: AttachmentMessage
  constructor(private readonly store: BridgeConversationStore, private readonly threadId: string, private readonly source: BridgeConversationSource, private readonly clientMessageId: string, content: string, attachmentNames: readonly string[], attachments: readonly BridgeConversationAttachment[] = []) {
    this.turn = { id: null, runId: this.runId, channel: source.channel, status: 'inProgress', updatedAt: new Date().toISOString(), canInterrupt: source.channel === 'web' }
    this.userCreatedAt = source.createdAt ?? this.turn.updatedAt
    if (attachmentNames.length) {
      this.attachmentMessage = {
        content,
        attachmentNames: [...attachmentNames],
        ...(attachments.length ? { attachments: attachments.map(item => ({ ...item })) } : {}),
      }
    }
    this.upsert({ id: `client-${clientMessageId}`, turnId: null, role: 'user', kind: 'message', content, createdAt: this.userCreatedAt, status: 'inProgress', source: { ...source }, clientMessageId })
    this.publish({ type: 'turn.status', turn: { ...this.turn } })
    this.catalogChanged()
    this.persistSource()
    this.flush()
  }
  /** 发布标准事件；消费者只接收完整快照，不重复累积 delta。 */
  private publish(value: { type: 'item.upsert'; item: BridgeConversationItem } | { type: 'turn.status'; turn: BridgeConversationTurn } | { type: 'thread.title'; title: string } | { type: 'catalog.changed' }): void {
    this.events.push({ version: 1, namespace: this.store.namespace, threadId: this.threadId, runId: this.runId, sequence: ++this.sequence, createdAt: new Date().toISOString(), ...value })
    this.events = this.events.slice(-128)
    while (this.events.length > 1 && JSON.stringify(this.events).length > 1048576) this.events.shift()
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 60)
  }
  /** 提交当前 item；用户占位仅通过稳定 clientMessageId 替换。 */
  private upsert(item: BridgeConversationItem): void {
    if (item.role === 'user') {
      if (this.attachmentMessage) Object.assign(item, this.attachmentMessage)
      if (!item.id.startsWith('client-')) this.items.delete(`client-${this.clientMessageId}`)
    }
    if (this.timing.turnStartedAt) item.turnStartedAt = this.timing.turnStartedAt
    if (this.timing.turnCompletedAt) item.turnCompletedAt = this.timing.turnCompletedAt
    this.items.set(item.id, item)
    this.publish({ type: 'item.upsert', item: structuredClone(item) })
  }
  /** 对外提供终态即时落盘，释放执行锁前可调用。 */
  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.store.save(this.runId, { version: 1, threadId: this.threadId, pid: process.pid, updatedAt: new Date().toISOString(), messages: [...this.items.values()], turn: { ...this.turn }, events: this.events })
  }
  /** 保存来源、时间和附件消息的展示快照。 */
  private persistSource(): void {
    this.store.saveSource(this.threadId, this.runId, {
      turnId: this.turn.id,
      clientMessageId: this.clientMessageId,
      itemIds: [...this.userIds],
      source: { ...this.source, createdAt: this.userCreatedAt },
      timing: this.timing,
      ...(this.attachmentMessage ? { attachmentMessage: this.attachmentMessage } : {}),
    })
  }
  /** 通知所有页面刷新目录。 */
  catalogChanged(title?: string): void {
    if (title) this.publish({ type: 'thread.title', title })
    this.publish({ type: 'catalog.changed' })
    if (this.turn.status !== 'inProgress') this.flush()
  }
  /**
   * 完成所有未结束过程，迟到的协议增量不得改变终态。
   * @param completedAt Codex 提供的轮次结束时间，缺失时记录本地观测时间。
   */
  status(status: BridgeConversationTurn['status'], error?: string, completedAt?: string): void {
    if (this.turn.status !== 'inProgress') return
    this.turn = { ...this.turn, status, updatedAt: new Date().toISOString(), canInterrupt: status === 'inProgress' && this.source.channel === 'web', ...(error ? { error } : {}) }
    if (status !== 'inProgress') {
      const turnCompletedAt = completedAt ?? this.turn.updatedAt
      this.timing.turnCompletedAt = turnCompletedAt
      for (const item of [...this.items.values()]) {
        /** 缺少消息完成通知时，仅在成功轮次结束后用终态时间补足。 */
        const itemCompletedAt = item.completedAt ?? (isTimedItem(item) && item.status === 'inProgress' && status === 'completed' ? turnCompletedAt : undefined)
        if (isTimedItem(item)) this.rememberItemTiming({ ...item, ...(itemCompletedAt ? { completedAt: itemCompletedAt } : {}) })
        this.upsert({
          ...item,
          status: item.status === 'inProgress' ? status : item.status,
          ...(itemCompletedAt ? { completedAt: itemCompletedAt } : {}),
          ...(item.status === 'inProgress' && item.plan && status === 'completed' ? { plan: item.plan.map(step => ({ ...step, status: 'completed' as const })) } : {}),
        })
      }
    }
    this.publish({ type: 'turn.status', turn: { ...this.turn } })
    if (status !== 'inProgress') { this.persistSource(); this.catalogChanged(); this.flush() }
  }
  /** 缓存稳定消息标识的起止时间，随完成事件和轮次终态持久化。 */
  private rememberItemTiming(item: BridgeConversationItem): void {
    if (item.createdAt) {
      this.timing.startedItems ??= Object.create(null) as Record<string, string>
      this.timing.startedItems[item.id] = item.createdAt
    }
    if (item.completedAt) {
      this.timing.completedItems ??= Object.create(null) as Record<string, string>
      this.timing.completedItems[item.id] = item.completedAt
    }
  }
  /** 异步身份查询只更新本执行的来源，不重放旧正文。 */
  updateProfile(profile: { displayName?: string; avatarUrl?: string }): void {
    if (profile.displayName) this.source.senderName = profile.displayName
    if (profile.avatarUrl) this.source.avatarUrl = profile.avatarUrl
    for (const item of [...this.items.values()]) if (item.role === 'user') this.upsert({ ...item, source: { ...this.source } })
    this.persistSource()
    this.flush()
  }
  /** 接受已拥有的轮次通知，忽略其他线程和迟到轮次。 */
  ingest(method: string, params: Record<string, unknown>): void {
    if (this.turn.status !== 'inProgress' || (params.threadId && params.threadId !== this.threadId)) return
    const rawTurn = conversationRecord(params.turn)
    const turnId = typeof rawTurn.id === 'string' ? rawTurn.id : typeof params.turnId === 'string' ? params.turnId : null
    if (this.turn.id && turnId && this.turn.id !== turnId) return
    if (turnId) this.turn.id = turnId
    if (method === 'turn/started') {
      /** 真实开始通知可以校正 RPC 确认时记录的本地时间。 */
      const startedAt = conversationTimestamp(rawTurn.startedAt, 'seconds') ?? this.timing.turnStartedAt ?? new Date().toISOString()
      if (startedAt !== this.timing.turnStartedAt) {
        this.timing.turnStartedAt = startedAt
        for (const item of [...this.items.values()]) this.upsert({ ...item })
        this.status('inProgress')
        this.persistSource()
      }
    }
    if (method === 'bridge/sessionClosed') { this.status('failed', 'Execution process exited / 执行进程已退出'); return }
    if (method === 'error') { if (params.willRetry === false) this.status('failed', 'Execution failed / 执行失败'); return }
    if (method === 'item/started' || method === 'item/completed') {
      const item = normalizeConversationItem(params.item, this.turn.id)
      if (item) {
        /** 保留当前消息首次进入终态时的时间。 */
        const previous = this.items.get(item.id)
        item.status = method === 'item/started' ? 'inProgress' : item.status
        if (isTimedItem(item)) {
          item.createdAt ??= previous?.createdAt ?? (method === 'item/started' ? new Date().toISOString() : null)
          if (previous?.completedAt) item.completedAt ??= previous.completedAt
          if (previous?.phase) item.phase ??= previous.phase
        }
        // 空摘要的 item 快照不能清掉已接收的公开增量。
        if (item.kind === 'reasoning' && !item.content) item.content = previous?.content ?? ''
        if (item.role === 'user') {
          item.source = { ...this.source }; item.clientMessageId = this.clientMessageId
          item.createdAt ??= this.userCreatedAt
          if (!this.userIds.includes(item.id)) this.userIds.push(item.id)
          this.persistSource()
        }
        if (method === 'item/completed' && item.status === 'completed' && isTimedItem(item)) {
          item.completedAt ??= previous?.completedAt ?? new Date().toISOString()
          this.rememberItemTiming(item)
          this.persistSource()
        }
        this.upsert(item)
      }
    }
    if (['item/agentMessage/delta', 'item/reasoning/summaryTextDelta', 'item/commandExecution/outputDelta'].includes(method)) {
      const id = typeof params.itemId === 'string' ? params.itemId : ''
      if (!id || typeof params.delta !== 'string') return
      const old = this.items.get(id)
      if (old && old.status !== 'inProgress') return
      const item = old ? structuredClone(old) : normalizeConversationItem({ id, type: method.includes('reasoning') ? 'reasoning' : method.includes('commandExecution') ? 'commandExecution' : 'agentMessage' }, this.turn.id)
      if (!item) return
      if (isTimedItem(item)) item.createdAt ??= new Date().toISOString()
      if (method.includes('reasoning')) {
        const summaries = this.summaries.get(id) ?? new Map<number, string>()
        const index = typeof params.summaryIndex === 'number' ? params.summaryIndex : 0
        summaries.set(index, (summaries.get(index) ?? '') + params.delta)
        this.summaries.set(id, summaries)
        item.content = [...summaries.entries()].sort(([a], [b]) => a - b).map(([, text]) => text).join('\n\n')
      } else if (item.kind === 'command') {
        const output = `${item.tool?.output ?? ''}${params.delta}`.slice(-262144)
        item.content = ''
        item.tool = { ...item.tool, name: item.tool?.name ?? 'commandExecution', output }
      } else {
        item.content = `${item.content}${params.delta}`.slice(-262144)
      }
      item.status = 'inProgress'
      this.upsert(item)
    }
    if (method === 'turn/plan/updated' && Array.isArray(params.plan)) {
      const item = normalizeConversationItem({ id: `plan-${this.turn.id}`, type: 'plan', explanation: params.explanation, plan: params.plan, status: 'inProgress' }, this.turn.id)
      if (item) this.upsert(item)
    }
    if (['turn/completed', 'turn/failed', 'turn/aborted', 'turn/interrupted'].includes(method)) {
      /** 完成通知仍可补回更早的原生开始时间。 */
      const startedAt = conversationTimestamp(rawTurn.startedAt, 'seconds')
      if (startedAt) this.timing.turnStartedAt = startedAt
      /** 终态统一使用轮次携带的结束时间，包括原生中断和失败。 */
      const status = method === 'turn/completed' ? normalizeConversationStatus(rawTurn.status) : method === 'turn/failed' ? 'failed' : 'interrupted'
      this.status(status, undefined, conversationTimestamp(rawTurn.completedAt, 'seconds'))
    }
  }
}
