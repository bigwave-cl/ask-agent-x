import { describe, expect, it } from 'vitest'
import { filterBridgeLogEntries, parseBridgeLogLine, stripAnsi } from './bridgeLogParser'

describe('bridgeLogParser', () => {
    it('清除 ANSI 颜色与控制字符', () => {
        const raw = '\u001B[32m2026-12-18T14:20:03.100Z\u001B[39m \u001B[31m[ERROR]\u001B[0m feishu websocket closed'
        expect(stripAnsi(raw)).toBe('2026-12-18T14:20:03.100Z [ERROR] feishu websocket closed')
    })

    it('正确提取时间戳、日志级别与正文', () => {
        const entry = parseBridgeLogLine('\u001B[33m[2026-12-18 14:20:03] WARN: reconnecting to feishu\u001B[0m', 4)
        expect(entry).toEqual({
            index: 4,
            level: 'warn',
            cleanRaw: '[2026-12-18 14:20:03] WARN: reconnecting to feishu',
            timestamp: '2026-12-18 14:20:03',
            message: 'reconnecting to feishu',
        })
    })

    it('对无显式前缀的行按内容推断级别并保留纯文本兜底', () => {
        expect(parseBridgeLogLine('Feishu websocket connected', 0).level).toBe('info')
        expect(parseBridgeLogLine('Unhandled exception: ECONNREFUSED', 1).level).toBe('error')
        expect(parseBridgeLogLine('Plain diagnostic line', 2).level).toBe('plain')
    })

    it('支持级别与关键字不区分大小写组合过滤', () => {
        const entries = [
            parseBridgeLogLine('2026-12-18T14:20:01Z INFO Feishu connected', 0),
            parseBridgeLogLine('2026-12-18T14:20:02Z ERROR Feishu token expired', 1),
            parseBridgeLogLine('2026-12-18T14:20:03Z WARN Codex retrying turn', 2),
        ]
        expect(filterBridgeLogEntries(entries, 'error', 'FEISHU')).toHaveLength(1)
        expect(filterBridgeLogEntries(entries, 'all', 'codex')).toHaveLength(1)
        expect(filterBridgeLogEntries(entries, 'info', 'codex')).toHaveLength(0)
    })
})
