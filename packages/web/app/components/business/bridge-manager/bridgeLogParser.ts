/** 桥接日志级别。 */
export type BridgeLogLevel = 'error' | 'warn' | 'info' | 'debug' | 'plain'

/** 日志筛选器选项。 */
export type BridgeLogLevelFilter = 'all' | 'error' | 'warn' | 'info'

/** 解析后的单条桥接日志结构。 */
export interface BridgeLogEntry {
    /** 行序号，用于稳定列表 key。 */
    index: number
    /** 识别出的日志级别。 */
    level: BridgeLogLevel
    /** 剥离 ANSI 转义序列后的完整原文。 */
    cleanRaw: string
    /** 可选的前置时间戳（保留日志中的原始时间格式）。 */
    timestamp: string | null
    /** 剥离时间戳与显式级别前缀后的正文文本。 */
    message: string
}

/** 匹配 ANSI CSI 与 OSC 控制序列。 */
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_PATTERN = /(?:\u001B\[[0-9;?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\))/g

/** 匹配前置时间戳，如 `[2026-12-18 14:20:03]` 或 `2026-12-18T14:20:03.123Z`。 */
const LEADING_TIMESTAMP_PATTERN = /^\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)\]?(?:\s+|$)/

/** 匹配常见日志级别标记，如 `[INFO]`、`ERROR:`、`WARN`。 */
const LEADING_LEVEL_PATTERN = /^\[?(ERROR|ERR|FATAL|WARN|WARNING|INFO|DEBUG|TRACE)\]?:?(?:\s+|$)/i

/** 将原始级别标签归一化为标准 BridgeLogLevel。 */
function normalizeLevelTag(tag: string): BridgeLogLevel {
    const upper = tag.toUpperCase()
    if (upper === 'ERROR' || upper === 'ERR' || upper === 'FATAL') return 'error'
    if (upper === 'WARN' || upper === 'WARNING') return 'warn'
    if (upper === 'INFO') return 'info'
    if (upper === 'DEBUG' || upper === 'TRACE') return 'debug'
    return 'plain'
}

/** 从日志文本内容中推断隐式级别，兼容无显式级别前缀的错误/警告输出。 */
function inferLevelFromMessage(text: string): BridgeLogLevel {
    if (/\b(?:error|failed|exception|fatal|crash|enoent|econnrefused)\b/i.test(text)) return 'error'
    if (/\b(?:warn|warning|retry|reconnecting|conflict|timeout)\b/i.test(text)) return 'warn'
    if (/\b(?:connected|listening|started|ready|verified|running|synced)\b/i.test(text)) return 'info'
    return 'plain'
}

/**
 * 清除字符串中的 ANSI 终端颜色与控制序列。
 * @param input 原始日志行文本。
 * @returns 不含 ANSI 转义符的纯文本。
 */
export function stripAnsi(input: string): string {
    return input.replace(ANSI_ESCAPE_PATTERN, '')
}

/**
 * 将单行原始桥接日志解析为结构化展示条目。
 * @param raw 原始日志行。
 * @param index 日志行索引。
 * @returns 清洗并解析级别后的日志条目。
 */
export function parseBridgeLogLine(raw: string, index: number): BridgeLogEntry {
    const cleanRaw = stripAnsi(raw).trimEnd()
    let rest = cleanRaw.trimStart()
    let timestamp: string | null = null
    let level: BridgeLogLevel = 'plain'

    const timestampMatch = rest.match(LEADING_TIMESTAMP_PATTERN)
    if (timestampMatch?.[1]) {
        timestamp = timestampMatch[1]
        rest = rest.slice(timestampMatch[0].length)
    }

    const levelMatch = rest.match(LEADING_LEVEL_PATTERN)
    if (levelMatch?.[1]) {
        level = normalizeLevelTag(levelMatch[1])
        rest = rest.slice(levelMatch[0].length)
    }
    else {
        const trailingTimestampMatch = rest.match(LEADING_TIMESTAMP_PATTERN)
        if (!timestamp && trailingTimestampMatch?.[1]) {
            timestamp = trailingTimestampMatch[1]
            rest = rest.slice(trailingTimestampMatch[0].length)
        }
        level = inferLevelFromMessage(rest || cleanRaw)
    }

    return {
        index,
        level,
        cleanRaw,
        timestamp,
        message: rest || cleanRaw,
    }
}

/**
 * 按级别与关键字筛选解析后的桥接日志列表。
 * @param entries 已解析的日志条目集合。
 * @param levelFilter 级别过滤条件。
 * @param keyword 搜索关键字。
 * @returns 符合筛选条件的日志条目列表。
 */
export function filterBridgeLogEntries(
    entries: readonly BridgeLogEntry[],
    levelFilter: BridgeLogLevelFilter,
    keyword: string,
): BridgeLogEntry[] {
    const normalizedKeyword = keyword.trim().toLowerCase()
    return entries.filter(entry => {
        if (levelFilter !== 'all' && entry.level !== levelFilter) return false
        if (!normalizedKeyword) return true
        return entry.cleanRaw.toLowerCase().includes(normalizedKeyword)
    })
}
