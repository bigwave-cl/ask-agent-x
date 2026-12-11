/** 桥接消息的发送渠道。 */
export type BridgeConversationChannel = 'feishu' | 'web'

/** Bridge 单次发送与单个文件的上限，客户端预检及服务端校验共用。 */
export const bridgeAttachmentLimits = {
  /** 一条消息最多携带的附件数。 */
  count: 20,
  /** 草稿预检和上传接口共用的分类规则。 */
  byKind: {
    /** 图片上限为 20 MiB。 */
    image: { maxBytes: 20 * 1024 ** 2 },
    /** 音频上限为 20 MiB。 */
    audio: { maxBytes: 20 * 1024 ** 2 },
    /** 视频上限为 200 MiB。 */
    video: { maxBytes: 200 * 1024 ** 2 },
    /** 其他文件上限为 50 MiB。 */
    file: { maxBytes: 50 * 1024 ** 2 },
  },
} as const

/** 小文本可内联为资料块，较大的文本使用本地文件引用。 */
export const bridgeInlineTextBytes = 128 * 1024

/** 可作为本机 Codex 图片输入的文件后缀。 */
export const bridgeImageExtensions = ['png', 'jpg', 'jpeg', 'webp'] as const

/** 图片类别包含可上传为本地引用的图片格式。 */
const attachmentImageExtensions = new Set([...bridgeImageExtensions, 'gif', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'svg', 'ico', 'apng', 'jxl', 'psd', 'jfif', 'dng'])
/** 音频类别按常见后缀匹配，同一容器的扩展名按通用用途归类。 */
const attachmentAudioExtensions = new Set(['mp3', 'wav', 'wave', 'm4a', 'm4b', 'aac', 'flac', 'ogg', 'oga', 'opus', 'aiff', 'aif', 'wma', 'amr', 'ac3', 'caf', 'mid', 'midi', 'weba'])
/** 视频类别按常见后缀匹配，WebM 按视频计算。 */
const attachmentVideoExtensions = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'wmv', 'mpeg', 'mpg', 'ogv', '3gp', '3g2', 'flv', 'vob', 'm2ts', 'rm', 'rmvb', 'asf'])

/** 返回小写扩展名，只有一个前导点的文件名视为无扩展名。 */
export function getBridgeAttachmentExtension(name: string): string {
  /** 扩展名包含最后一个点之后的字符。 */
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** 通过文件名为客户端预检和服务端上传选择同一上限。 */
export function getBridgeAttachmentKind(name: string): keyof typeof bridgeAttachmentLimits.byKind {
  /** 文件名无后缀时按普通文件计。 */
  const extension = getBridgeAttachmentExtension(name)
  if (attachmentImageExtensions.has(extension)) return 'image'
  if (attachmentAudioExtensions.has(extension)) return 'audio'
  if (attachmentVideoExtensions.has(extension)) return 'video'
  return 'file'
}

/** 按 UTF-8 文本提供给 Agent 的文件后缀。 */
export const bridgeTextExtensions = ['txt', 'md', 'log', 'csv', 'json', 'yaml', 'yml', 'xml', 'toml', 'js', 'jsx', 'ts', 'tsx', 'py', 'css', 'html', 'vue', 'sh', 'sql', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'diff', 'patch'] as const

/** 经服务端校验后交给 Codex 的本地附件。 */
export type BridgeTurnAttachment =
  | {
    /** 服务端生成的受控附件标识（Web 端附件存在，供历史预览）。 */
    id?: string
    /** 用户可见的文件名。 */
    name: string
    /** 附件字节数。 */
    size?: number
    /** 由 Codex App Server 加载的图片。 */
    kind: 'image'
    /** 服务端解析的本机路径。 */
    path: string
  }
  | {
    /** 服务端生成的受控附件标识（Web 端附件存在，供历史预览）。 */
    id?: string
    /** 用户可见的文件名。 */
    name: string
    /** 附件字节数。 */
    size?: number
    /** 作为资料传入的 UTF-8 文本。 */
    kind: 'text'
    /** 已通过服务端校验的文件内容。 */
    text: string
  }
  | {
    /** 服务端生成的受控附件标识（Web 端附件存在，供历史预览）。 */
    id?: string
    /** 用户可见的文件名。 */
    name: string
    /** 附件字节数。 */
    size?: number
    /** 由 Agent 按路径读取的普通附件。 */
    kind: 'file'
    /** 服务端解析的本机路径。 */
    path: string
  }

/** 历史与实时消息中可供客户端预览和下载的附件摘要。 */
export interface BridgeConversationAttachment {
  /** 服务端生成的受控附件标识。 */
  id: string
  /** 用户可见的原始文件名。 */
  name: string
  /** 归一化后的附件类别（图片/音频/视频/普通文件）。 */
  kind: keyof typeof bridgeAttachmentLimits.byKind
  /** 附件字节数，兼容旧记录时可缺省。 */
  size?: number
}

/** 一条用户消息的来源；身份属于消息，不属于整个会话。 */
export interface BridgeConversationSource {
  /** 发送渠道。 */
  channel: BridgeConversationChannel
  /** 来源群标识。 */
  chatId?: string
  /** 来源群显示名称。 */
  chatName?: string
  /** 渠道原始消息标识。 */
  messageId?: string
  /** 发送者在渠道中的标识。 */
  senderId?: string
  /** 发送者显示名称。 */
  senderName?: string
  /** 已校验的发送者头像地址。 */
  avatarUrl?: string
  /** 本轮锁定的项目目录。 */
  projectPath?: string
  /** 渠道消息的 ISO 时间。 */
  createdAt?: string
}

/** 消息项和执行轮次的公开生命周期。 */
export type BridgeConversationStatus = 'inProgress' | 'completed' | 'failed' | 'interrupted'

/** 页面支持的标准消息类型。 */
export type BridgeConversationItemKind = 'message' | 'reasoning' | 'plan' | 'command' | 'fileChange' | 'tool' | 'unknown'

/** 执行计划的一步。 */
export interface BridgeConversationPlanStep {
  /** 步骤说明。 */
  step: string
  /** 当前步骤状态。 */
  status: 'pending' | 'inProgress' | 'completed'
}

/** 工具的可展示执行结果，不包含协议原始对象。 */
export interface BridgeConversationTool {
  /** 工具名称。 */
  name: string
  /** 已公开的执行命令。 */
  command?: string
  /** 工具公开输出。 */
  output?: string
  /** 已结束命令的退出码。 */
  exitCode?: number | null
  /** 本次修改涉及的文件路径。 */
  files?: string[]
}

/** 历史和实时事件共用的消息完整快照。 */
export interface BridgeConversationItem {
  /** Codex item 标识；本地待确认消息使用 clientMessageId 派生标识。 */
  id: string
  /** 所属执行轮次；请求尚未接受时为空。 */
  turnId: string | null
  /** 消息角色。 */
  role: 'user' | 'assistant' | 'system' | 'tool' | 'unknown'
  /** 渲染类型。 */
  kind: BridgeConversationItemKind
  /** 正文或可公开的过程摘要。 */
  content: string
  /** 用户消息所携带的附件名称（兼容旧历史记录）。 */
  attachmentNames?: string[]
  /** 用户消息所携带的可预览附件摘要。 */
  attachments?: BridgeConversationAttachment[]
  /** 当前消息的生命周期。 */
  status: BridgeConversationStatus
  /** 消息的 ISO 创建时间。 */
  createdAt: string | null
  /** 消息结束的 ISO 时间。 */
  completedAt?: string
  /** 该消息所属轮次开始执行的 ISO 时间。 */
  turnStartedAt?: string
  /** 该消息所属轮次结束执行的 ISO 时间。 */
  turnCompletedAt?: string
  /** 关联客户端待确认消息的稳定标识。 */
  clientMessageId?: string
  /** 用户消息来源。 */
  source?: BridgeConversationSource
  /** 计划步骤。 */
  plan?: BridgeConversationPlanStep[]
  /** 工具执行信息。 */
  tool?: BridgeConversationTool
  /** 助手正文阶段。 */
  phase?: string
}

/** 一个执行轮次的状态，独立于 HTTP 请求和传输连接。 */
export interface BridgeConversationTurn {
  /** Codex turn 标识；尚未收到接受事件时为空。 */
  id: string | null
  /** 本地执行实例标识。 */
  runId: string
  /** 执行入口。 */
  channel: BridgeConversationChannel
  /** 当前轮次状态。 */
  status: BridgeConversationStatus
  /** 本轮更新时间。 */
  updatedAt: string
  /** 可安全展示的失败说明。 */
  error?: string
  /** 当前 Web 执行 owner 是否支持中断。 */
  canInterrupt?: boolean
}

/** 跨进程事件的身份和顺序信息。 */
export interface BridgeConversationEventBase {
  /** 事件契约版本。 */
  version: 1
  /** 规范化 CODEX_HOME 的隔离标识。 */
  namespace: string
  /** 来源会话；目录失效事件可为空字符串。 */
  threadId: string
  /** 单写入方的执行实例标识。 */
  runId: string
  /** 同一执行流内单调递增的序号。 */
  sequence: number
  /** 事件 ISO 时间。 */
  createdAt: string
}

/** 只传完整消息项，使重放可去重且不会二次拼接文本增量。 */
export type BridgeConversationEvent = BridgeConversationEventBase & (
  | { /** 消息项更新。 */ type: 'item.upsert'; /** 当前完整消息。 */ item: BridgeConversationItem }
  | { /** 轮次状态更新。 */ type: 'turn.status'; /** 当前轮次。 */ turn: BridgeConversationTurn }
  | { /** 名称更新。 */ type: 'thread.title'; /** 已保存的名称。 */ title: string }
  | { /** 会话目录需要重新读取。 */ type: 'catalog.changed' }
  | { /** 游标过期或命名空间改变，需要重新读取快照。 */ type: 'reset' }
)

/** 服务端历史读取的扩展字段，与 thread 摘要及分页字段一起返回。 */
export interface BridgeConversationSnapshot {
  /** 当前 CODEX_HOME 隔离标识。 */
  namespace: string
  /** 已对账的消息项。 */
  messages: BridgeConversationItem[]
  /** 最近执行状态，没有记录时为空。 */
  turn: BridgeConversationTurn | null
}
