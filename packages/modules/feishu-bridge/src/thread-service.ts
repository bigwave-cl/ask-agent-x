import type { BridgeConversationItem, BridgeConversationTurn, BridgeTurnAttachment } from './conversation-contract.js'
import { formatConversationDocument, normalizeConversationItem, normalizeLegacyContent } from './conversation-normalizer.js'
import { bridgeThreadSourceKinds, isBridgeThreadSource } from '../runtime/codex_identity.mjs'
import { normalizeProjectPath } from './project-service.js'
/** Codex App Server 请求能力。 */
export interface BridgeRpcClient {
  /** 发起一次 JSON-RPC 请求。 */
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>
}

/** 桥接界面展示的 thread 摘要。 */
export interface BridgeThreadSummary {
  /** Codex thread 标识。 */
  id: string
  /** 可展示标题。 */
  title: string
  /** thread 的实际工作目录。 */
  cwd: string | null
  /** Codex 项目标识。 */
  projectId: string | null
  /** Codex Git 元数据。 */
  gitInfo: Record<string, unknown> | null
  /** 最近更新时间。 */
  updatedAt: string | null
  /** 创建时间。 */
  createdAt: string | null
}

/** 桥接界面展示的一条会话消息。 */
export interface BridgeThreadMessage extends BridgeConversationItem {}

/** thread 历史结果。 */
export interface BridgeThreadHistory {
  /** 跨进程事件命名空间。 */
  namespace?: string
  /** 最近执行状态。 */
  turn?: BridgeConversationTurn | null
  /** thread 摘要。 */
  thread: BridgeThreadSummary
  /** 已归一化的消息。 */
  messages: BridgeThreadMessage[]
  /** 下一页游标。 */
  nextCursor: string | null
}

/** thread 列表结果。 */
export interface BridgeThreadList {
  /** 已归一化的 thread。 */
  threads: BridgeThreadSummary[]
  /** 下一页游标。 */
  nextCursor: string | null
}

/** 一次 thread/read 返回的摘要与原始条目，供校验和历史读取复用。 */
export interface BridgeThreadInspection {
  /** 已归一化的 thread 摘要。 */
  thread: BridgeThreadSummary
  /** 协议内嵌的原始消息条目。 */
  items: unknown[]
  /** 协议内嵌的分页游标。 */
  nextCursor: string | null
}

type RecordValue = Record<string, unknown>

function record(value: unknown): RecordValue {
  return value && typeof value === 'object' ? value as RecordValue : {}
}

function payload(value: unknown): RecordValue {
  const root = record(value)
  return record(root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data : root.result ?? value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function date(value: unknown): string | null {
  const parsed = typeof value === 'number' ? new Date(value * 1000) : typeof value === 'string' ? new Date(value) : null
  return parsed && Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null
}

function threadSummary(value: unknown): BridgeThreadSummary | null {
  const item = record(value)
  const id = text(item.id ?? item.threadId)
  if (!id) return null
  return {
    id,
    cwd: text(item.cwd) || null,
    projectId: text(item.projectId) || null,
    gitInfo: item.gitInfo && typeof item.gitInfo === 'object' ? record(item.gitInfo) : null,
    title: normalizeLegacyContent([item.name, item.title].map(text).find(value => value.trim()) ?? '') || 'AskX Relay',
    updatedAt: date(item.updatedAt ?? item.updated_at ?? item.lastUpdatedAt),
    createdAt: date(item.createdAt ?? item.created_at),
  }
}

/** 历史与实时协议共用同一归一化入口。 */
function message(value: unknown, fallbackIndex: number): BridgeThreadMessage | null {
  const entry = record(value)
  const item = entry.item ? { ...record(entry.item), turnId: entry.turnId } : entry
  return normalizeConversationItem({ ...item, id: item.id ?? `item-${fallbackIndex}` }, text(item.turnId) || null)
}

/** 根据 Codex 历史响应中的会话或回合提取消息。 */
function historyItems(body: RecordValue): unknown[] {
  if (Array.isArray(body.messages)) return body.messages
  if (Array.isArray(body.items)) return body.items
  if (!Array.isArray(body.turns)) return []
  return body.turns.flatMap(turn => {
    /** 当前回合携带的历史条目。 */
    const { id, items, startedAt, completedAt } = record(turn)
    return Array.isArray(items) ? items.map(item => ({
      ...record(item), turnId: id, turnStartedAt: startedAt, turnCompletedAt: completedAt,
    })) : []
  })
}

/** 仅在 Codex 明确未实现该历史读取能力时启用兼容路径。 */
function unsupportedHistory(error: unknown, method: string): boolean {
  return error instanceof Error && error.message === `-32601: ${method} is not supported yet`
}

/** 区分 Codex 原生游标和完整历史回退时生成的消息锚点。 */
const historyCursorPrefix = 'askx-history:'

/** 负责 Codex thread 协议调用与字段归一化的唯一 owner。 */
export class BridgeThreadService {
  /** 恢复响应中的实际模型配置，仅用于本轮命名。 */
  private executionMetadata: Record<string, unknown> = {}
  constructor(private readonly client: BridgeRpcClient, private readonly cwd?: string, private readonly developerInstructions?: string, private readonly projectId?: string, private readonly beforeWrite?: () => Promise<void>) {}

  /** 按共享来源契约补齐一页项目会话，保持服务端游标连续。 */
  async listThreads(cursor?: string, limit = 50): Promise<BridgeThreadList> {
    /** 已通过来源和目录核验的当前页会话。 */
    const threads: BridgeThreadSummary[] = []
    /** 本次补页已经访问的游标，用于检测循环。 */
    const visited = new Set<string>()
    if (cursor) visited.add(cursor)
    /** 服务端返回的连续分页位置。 */
    let nextCursor: string | null = cursor ?? null
    /** 当前项目的规范化真实目录。 */
    const cwd = this.cwd ? await normalizeProjectPath(this.cwd) : undefined
    do {
      /** 本页仍需补齐的条数。 */
      const remaining = limit - threads.length
      /** 保持服务端限额的原始协议响应。 */
      const result = await this.client.request('thread/list', { cwd: this.cwd, cursor: nextCursor ?? undefined, limit: remaining, useStateDbOnly: true, modelProviders: [], sortKey: 'updated_at', sourceKinds: bridgeThreadSourceKinds })
      /** 去除历史包装后的协议内容。 */
      const body = payload(result)
      /** 等待共享来源契约核验的原始记录。 */
      const source = Array.isArray(body.threads) ? body.threads : Array.isArray(body.data) ? body.data : []
      /** 逐条在协议边界核验原始来源。 */
      for (const raw of source) {
        if (!isBridgeThreadSource(raw)) continue
        /** 已归一化的会话摘要。 */
        const item = threadSummary(raw)
        if (!item) continue
        if (cwd) {
          if (!item.cwd) continue
          try { if (await normalizeProjectPath(item.cwd) !== cwd) continue } catch { continue }
        }
        threads.push({ ...item, projectId: item.projectId ?? this.projectId ?? null })
      }
      nextCursor = text(body.nextCursor ?? body.next_cursor) || null
      if (nextCursor) {
        if (visited.has(nextCursor)) throw new Error('Codex returned a repeated thread cursor / Codex 返回了重复的会话分页游标')
        visited.add(nextCursor)
      }
    } while (threads.length < limit && nextCursor)
    return { threads, nextCursor }
  }

  /** 恢复一个 thread 到当前 Codex App Server 会话。 */
  async resumeThread(threadId: string): Promise<BridgeThreadSummary> {
    if (!threadId) throw new Error('Thread ID is required')
    await this.verifyThread(threadId)
    const result = await this.client.request('thread/resume', { threadId, excludeTurns: true, developerInstructions: this.developerInstructions })
    this.executionMetadata = payload(result)
    const thread = threadSummary(payload(result).thread ?? payload(result))
    if (!thread) throw new Error('Codex did not return a thread')
    return thread
  }

  /** 分页读取 thread 的 turn。 */
  async listTurns(threadId: string, cursor?: string, limit = 100): Promise<{ turns: RecordValue[]; nextCursor: string | null }> {
    if (!threadId) throw new Error('Thread ID is required')
    const result = await this.client.request('thread/turns/list', { threadId, cursor, limit })
    const body = payload(result)
    const turns = Array.isArray(body.turns) ? body.turns.filter((item): item is RecordValue => Boolean(item && typeof item === 'object')) : []
    return { turns, nextCursor: text(body.nextCursor ?? body.next_cursor) || null }
  }

  /** 分页读取 turn 中的消息 item。 */
  async listItems(threadId: string, turnId?: string, cursor?: string, limit = 100, sortDirection: 'asc' | 'desc' = 'asc'): Promise<{ items: BridgeThreadMessage[]; nextCursor: string | null }> {
    if (!threadId) throw new Error('Thread ID is required')
    const result = await this.client.request('thread/items/list', { threadId, turnId, cursor, limit, sortDirection })
    const body = payload(result)
    const source = Array.isArray(body.items) ? body.items : Array.isArray(body.data) ? body.data : []
    return { items: (sortDirection === 'desc' ? [...source].reverse() : source).map(message).filter((item): item is BridgeThreadMessage => Boolean(item)), nextCursor: text(body.nextCursor ?? body.next_cursor) || null }
  }

  /** 单次读取 thread 摘要与可选内嵌历史，供外层校验与历史读取共享，避免重复 RPC。 */
  async inspectThread(threadId: string): Promise<BridgeThreadInspection> {
    if (!threadId) throw new Error('Thread ID is required')
    const result = await this.client.request('thread/read', { threadId })
    const root = payload(result)
    const body = { ...record(root.thread), ...root }
    const thread = threadSummary(body.thread ?? body) ?? { id: threadId, title: 'AskX Relay', cwd: null, projectId: null, gitInfo: null, updatedAt: null, createdAt: null }
    return {
      thread,
      items: historyItems(body),
      nextCursor: text(body.nextCursor ?? body.next_cursor) || null,
    }
  }

  /** 读取一个 thread 的历史消息。 */
  async readThread(threadId: string, cursor?: string, limit = 100, prefetched?: BridgeThreadInspection): Promise<BridgeThreadHistory> {
    if (!threadId) throw new Error('Thread ID is required')
    const { thread, items: source, nextCursor } = prefetched ?? await this.inspectThread(threadId)
    if (cursor || !source.length) {
      if (!cursor?.startsWith(historyCursorPrefix)) {
        try {
          const page = await this.listItems(threadId, undefined, cursor, limit, 'desc')
          return { thread, messages: page.items, nextCursor: page.nextCursor }
        } catch (error) {
          if (cursor || !unsupportedHistory(error, 'thread/items/list')) throw error
        }
      }
      /** 兼容只支持整段历史读取的 Codex，并按消息标识继续向前分页。 */
      const hydrated = payload(await this.client.request('thread/read', { threadId, includeTurns: true }))
      /** 所有可显示消息保持从旧到新。 */
      const messages = historyItems({ ...record(hydrated.thread), ...hydrated }).map(message).filter((item): item is BridgeThreadMessage => Boolean(item))
      /** 新消息追加时，较早分页仍定位到同一个已读消息。 */
      const end = cursor ? messages.findIndex(item => historyCursorPrefix + item.id === cursor) : messages.length
      if (end < 0) throw new Error('History cursor expired / 历史分页游标已失效')
      /** 计算本页在完整消息序列中的起始位置。 */
      const start = Math.max(0, end - limit)
      return { thread, messages: messages.slice(start, end), nextCursor: start > 0 ? historyCursorPrefix + messages[start]!.id : null }
    }
    return { thread, messages: source.map(message).filter((item): item is BridgeThreadMessage => Boolean(item)), nextCursor }
  }

  /** 创建一个新的 Codex thread。 */
  async startThread(): Promise<BridgeThreadSummary> {
    if (!this.cwd) throw new Error('Project path is required / 必须选择项目目录')
    await this.beforeWrite?.()
    const result = await this.client.request('thread/start', { cwd: this.cwd, projectId: this.projectId, approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write', developerInstructions: this.developerInstructions, historyMode: 'paginated' })
    const thread = threadSummary(payload(result).thread ?? payload(result))
    if (!thread) throw new Error('Codex did not return a thread')
    return { ...thread, cwd: thread.cwd ?? this.cwd, projectId: thread.projectId ?? this.projectId ?? null }
  }

  /** 请求 Codex 在首条消息前物化空会话，供其他进程校验和恢复。 */
  async materializeThread(threadId: string): Promise<void> {
    await this.beforeWrite?.()
    try {
      await this.client.request('thread/read', { threadId, includeTurns: true })
    } catch (error) {
      // 部分版本先物化持久记录，再报告缺少分页读取。调用方随后独立核验持久记录。
      if (!unsupportedHistory(error, 'list_turns')) throw error
    }
  }

  /** 向 thread 发送一轮消息。 */
  async startTurn(threadId: string, textValue: string, clientMessageId?: string, beforeStart?: (metadata: Record<string, unknown>) => Promise<void>, attachments: readonly BridgeTurnAttachment[] = []): Promise<{ turnId: string | null }> {
    if (!threadId) throw new Error('Thread ID is required')
    if (!textValue.trim() && !attachments.length) throw new Error('Message is required')
    await this.resumeThread(threadId)
    await this.beforeWrite?.()
    await beforeStart?.(this.executionMetadata)
    await this.beforeWrite?.()
    /** 保持用户正文独立，支持的图片使用原生输入，资料块只携带小文本或本机路径。 */
    const input = [
      ...(textValue.trim() ? [{ type: 'text', text: textValue }] : []),
      ...attachments.map(attachment => {
        if (attachment.kind === 'image') return { type: 'localImage', path: attachment.path }
        /** 较大文本、音视频和其他文件通过路径交给 Agent 按需读取。 */
        const document = attachment.kind === 'text' ? attachment.text : { path: attachment.path }
        return { type: 'text', text: formatConversationDocument(attachment.name, document) }
      }),
    ]
    const result = await this.client.request('turn/start', { threadId, clientUserMessageId: clientMessageId, summary: 'concise', input })
    const body = payload(result)
    return { turnId: text(record(body.turn).id ?? body.turnId) || null }
  }

  /** 从 Codex 记录核验 cwd，禁止通过外部参数重绑定。 */
  async verifyThread(threadId: string): Promise<BridgeThreadSummary> {
    const response = await this.client.request('thread/read', { threadId })
    const body = payload(response)
    const thread = threadSummary(body.thread ?? body)
    if (!thread?.cwd) throw new Error('Thread has no project directory / 会话缺少项目目录')
    if (this.cwd && await normalizeProjectPath(thread.cwd) !== await normalizeProjectPath(this.cwd)) throw new Error('Thread project mismatch / 会话项目不匹配')
    return thread
  }

  /** 中断 thread 当前回合。 */
  async interrupt(threadId: string, turnId: string): Promise<void> {
    if (!threadId || !turnId) throw new Error('Thread ID and turn ID are required')
    await this.verifyThread(threadId)
    await this.client.request('turn/interrupt', { threadId, turnId })
  }
}
