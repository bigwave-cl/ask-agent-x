import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { expect, test, vi } from 'vitest'
import { BridgeConversationStore } from './conversation-store.js'
import { formatConversationDocument, normalizeConversationItem, normalizeLegacyContent } from './conversation-normalizer.js'

test('separate store readers recover accumulated text and protect terminal state', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-'))
  try {
    const writer = new BridgeConversationStore(home)
    const run = writer.begin('thread', { channel: 'web' }, 'message', 'hello')
    run.ingest('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'agent', delta: 'Hi' })
    run.ingest('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'agent', delta: ' there' })
    run.ingest('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } })
    run.ingest('item/agentMessage/delta', { itemId: 'agent', delta: 'late' })
    const snapshot = new BridgeConversationStore(home).read('thread')
    expect(snapshot.messages.find(item => item.id === 'agent')?.content).toBe('Hi there')
    expect(snapshot.turn?.status).toBe('completed')
    expect(new BridgeConversationStore(join(home, 'other')).read('thread').messages).toEqual([])
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('reasoning normalization excludes hidden content and strips legacy source once', () => {
  expect(normalizeConversationItem({ id: 'r', type: 'reasoning', content: 'hidden', summary: ['public'] })?.content).toBe('public')
  expect(normalizeLegacyContent('[本轮来源 / Turn source: Feishu group a; message m; sender b; project /tmp. Reply only to this source.]\nhello')).toBe('hello')
})

test('attachment-only messages retain filenames during replay and legacy history merge', () => {
  /** 隔离附件事件与来源记录。 */
  const home = mkdtempSync(join(tmpdir(), 'askx-attachment-events-'))
  try {
    /** 写入一轮附件独发。 */
    const store = new BridgeConversationStore(home)
    /** 未收到原生消息时也显示附件。 */
    const run = store.begin('thread', { channel: 'web' }, 'client', '', ['notes.txt', 'screen.png'])
    expect(store.read('thread').messages).toMatchObject([{ id: 'client-client', content: '', attachmentNames: ['notes.txt', 'screen.png'] }])
    run.ingest('turn/started', { turn: { id: 'turn' } })
    /** 原生历史包含资料全文与本地图片路径。 */
    const content = [
      { type: 'text', text: formatConversationDocument('notes.txt', 'private body\nprivate second line') },
      { type: 'localImage', path: '/private/screen.png' },
    ]
    run.ingest('item/completed', { turnId: 'turn', item: { id: 'live-user', type: 'userMessage', content } })
    run.flush()
    expect(store.read('thread').messages).toMatchObject([{ id: 'live-user', clientMessageId: 'client', content: '', attachmentNames: ['notes.txt', 'screen.png'] }])
    expect(JSON.stringify(store.events('thread'))).not.toMatch(/private body|\/private\/screen/)
    /** 旧版历史会生成不同的原生标识，并且没有客户端身份。 */
    const legacy = normalizeConversationItem({ id: 'legacy-user', type: 'userMessage', content }, 'turn')!
    expect(legacy.content).toBe('')
    expect(store.mergeHistory('thread', [legacy]).messages).toMatchObject([{ id: 'live-user', clientMessageId: 'client', content: '', attachmentNames: ['notes.txt', 'screen.png'] }])
    run.ingest('turn/completed', { turn: { id: 'turn', status: 'completed' } })
    rmSync(join(home, 'askx-relay', 'conversations', store.namespace, 'events'), { recursive: true, force: true })
    /** 事件分区清理后，分页仍可从来源记录恢复附件。 */
    const reader = new BridgeConversationStore(home)
    expect(reader.mergeHistory('thread', [legacy], false).messages).toMatchObject([{ id: 'live-user', clientMessageId: 'client', content: '', attachmentNames: ['notes.txt', 'screen.png'] }])
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('normalized user content excludes serialized document blocks and retains the prompt', () => {
  /** 同时覆盖结构化输入与旧版拼接文本。 */
  const content = ['Read these', formatConversationDocument('first.txt', 'private one'), formatConversationDocument('clip.mp4', { path: '/private/clip.mp4' })]
  expect(normalizeConversationItem({ id: 'user', type: 'userMessage', content: content.join('\n') })?.content).toBe('Read these')
})

test('the answer and turn retain separate completion times through replay and history pruning', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-time-'))
  try {
    const store = new BridgeConversationStore(home)
    vi.setSystemTime(new Date('2026-12-02T01:30:00.000Z'))
    const run = store.begin('thread', { channel: 'web' }, 'client', 'hello')
    vi.setSystemTime(new Date('2026-12-02T01:30:02.000Z'))
    run.ingest('turn/started', { threadId: 'thread', turn: { id: 'turn' } })
    run.ingest('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'user', type: 'userMessage', content: [{ text: 'hello' }] } })
    vi.setSystemTime(new Date('2026-12-02T01:30:04.000Z'))
    run.ingest('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'answer', type: 'agentMessage', text: 'Hi' } })
    run.flush()
    expect(store.read('thread').messages).toMatchObject([
      { id: 'user', createdAt: '2026-12-02T01:30:00.000Z', turnStartedAt: '2026-12-02T01:30:02.000Z' },
      { id: 'answer', completedAt: '2026-12-02T01:30:04.000Z', turnStartedAt: '2026-12-02T01:30:02.000Z' },
    ])
    vi.setSystemTime(new Date('2026-12-02T01:30:05.000Z'))
    run.ingest('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'answer', type: 'agentMessage', text: 'Hi' } })
    run.ingest('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } })
    expect(store.events('thread').filter(event => event.type === 'item.upsert' && event.item.id === 'answer').at(-1)).toMatchObject({
      item: { completedAt: '2026-12-02T01:30:04.000Z', turnCompletedAt: '2026-12-02T01:30:05.000Z' },
    })
    vi.setSystemTime(new Date('2026-12-04T00:00:00.000Z'))
    store.notifyCatalog('thread')
    expect(store.read('thread').messages).toEqual([])
    const history = [
      normalizeConversationItem({ id: 'user', type: 'userMessage', content: [{ text: 'hello' }] }, 'turn')!,
      normalizeConversationItem({ id: 'answer', type: 'agentMessage', text: 'Hi' }, 'turn')!,
      normalizeConversationItem({ id: 'old', type: 'agentMessage', text: 'Previously' }, 'old-turn')!,
    ]
    expect(store.mergeHistory('thread', history).messages).toMatchObject([
      { id: 'user', createdAt: '2026-12-02T01:30:00.000Z', turnStartedAt: '2026-12-02T01:30:02.000Z', turnCompletedAt: '2026-12-02T01:30:05.000Z' },
      { id: 'answer', completedAt: '2026-12-02T01:30:04.000Z', turnCompletedAt: '2026-12-02T01:30:05.000Z' },
      { id: 'old', createdAt: null },
    ])
    expect(store.mergeHistory('thread', history).messages[2]?.completedAt).toBeUndefined()
  } finally { vi.useRealTimers(); rmSync(home, { recursive: true, force: true }) }
})

test('native turn timestamps correct synthetic start and agree with native message history', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-time-'))
  try {
    const store = new BridgeConversationStore(home)
    const nativeStart = Date.parse('2026-12-02T01:30:02.000Z') / 1000
    const nativeCompletion = Date.parse('2026-12-02T01:30:06.000Z') / 1000
    const itemCompletion = Date.parse('2026-12-02T01:30:05.250Z')
    vi.setSystemTime(new Date('2026-12-02T01:30:04.000Z'))
    const run = store.begin('thread', { channel: 'web' }, 'client', 'hello')
    run.ingest('turn/started', { threadId: 'thread', turn: { id: 'turn' } })
    run.ingest('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'answer', delta: 'Hi' })
    run.ingest('turn/started', { threadId: 'thread', turn: { id: 'turn', startedAt: nativeStart } })
    run.flush()
    expect(store.read('thread').messages.at(-1)).toMatchObject({ turnStartedAt: '2026-12-02T01:30:02.000Z' })

    vi.setSystemTime(new Date('2026-12-02T01:30:10.000Z'))
    const nativeItem = { id: 'answer', type: 'agentMessage', text: 'Hi', completedAtMs: itemCompletion }
    run.ingest('item/completed', { threadId: 'thread', turnId: 'turn', item: nativeItem })
    run.ingest('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed', startedAt: nativeStart, completedAt: nativeCompletion } })
    const liveAnswer = store.read('thread').messages.at(-1)
    expect(liveAnswer).toMatchObject({
      completedAt: '2026-12-02T01:30:05.250Z',
      turnStartedAt: '2026-12-02T01:30:02.000Z',
      turnCompletedAt: '2026-12-02T01:30:06.000Z',
    })
    const history = normalizeConversationItem({ ...nativeItem, turnStartedAt: nativeStart, turnCompletedAt: nativeCompletion }, 'turn')!
    expect(store.mergeHistory('thread', [history]).messages.find(item => item.id === 'answer')).toEqual(liveAnswer)
  } finally { vi.useRealTimers(); rmSync(home, { recursive: true, force: true }) }
})

test('streamed reasoning, commentary and final answer keep distinct boundaries after history pruning', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-time-'))
  try {
    const store = new BridgeConversationStore(home)
    vi.setSystemTime(new Date('2026-12-02T01:30:00.000Z'))
    const run = store.begin('thread', { channel: 'web' }, 'client', 'hello')
    const params = { threadId: 'thread', turnId: 'turn' }
    run.ingest('turn/started', { ...params, turn: { id: 'turn' } })
    vi.setSystemTime(new Date('2026-12-02T01:30:01.000Z'))
    run.ingest('item/reasoning/summaryTextDelta', { ...params, itemId: 'reasoning', delta: 'Public' })
    vi.setSystemTime(new Date('2026-12-02T01:30:02.000Z'))
    run.ingest('item/reasoning/summaryTextDelta', { ...params, itemId: 'reasoning', delta: ' summary' })
    const reasoning = { id: 'reasoning', type: 'reasoning', summary: ['Public summary'] }
    run.ingest('item/completed', { ...params, item: reasoning })
    const commentary = { id: 'commentary', type: 'agentMessage', phase: 'commentary', text: 'Checking' }
    run.ingest('item/started', { ...params, item: commentary })
    vi.setSystemTime(new Date('2026-12-02T01:30:03.000Z'))
    run.ingest('item/completed', { ...params, item: commentary })
    const answer = { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Done' }
    run.ingest('item/agentMessage/delta', { ...params, itemId: 'answer', delta: 'Done' })
    run.flush()
    expect(store.read('thread').messages.at(-1)).toMatchObject({ id: 'answer', createdAt: '2026-12-02T01:30:03.000Z', status: 'inProgress' })
    vi.setSystemTime(new Date('2026-12-02T01:30:04.000Z'))
    run.ingest('item/completed', { ...params, item: answer })
    vi.setSystemTime(new Date('2026-12-02T01:30:05.000Z'))
    run.ingest('turn/completed', { ...params, turn: { id: 'turn', status: 'completed' } })
    vi.setSystemTime(new Date('2026-12-04T00:00:00.000Z'))
    store.notifyCatalog('thread')
    expect(store.read('thread').messages).toEqual([])
    const history = [reasoning, commentary, answer].map(item => normalizeConversationItem(item, 'turn')!)
    expect(store.mergeHistory('thread', history).messages).toMatchObject([
      { id: 'reasoning', createdAt: '2026-12-02T01:30:01.000Z', completedAt: '2026-12-02T01:30:02.000Z' },
      { id: 'commentary', createdAt: '2026-12-02T01:30:02.000Z', completedAt: '2026-12-02T01:30:03.000Z' },
      { id: 'answer', createdAt: '2026-12-02T01:30:03.000Z', completedAt: '2026-12-02T01:30:04.000Z' },
    ])
  } finally { vi.useRealTimers(); rmSync(home, { recursive: true, force: true }) }
})

test('legacy history recovers timestamps only from correctly bound lifecycle events', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-legacy-time-'))
  try {
    const store = new BridgeConversationStore(home)
    vi.setSystemTime(new Date('2026-12-02T01:30:00.000Z'))
    const run = store.begin('thread', { channel: 'web' }, 'client', 'hello')
    vi.setSystemTime(new Date('2026-12-02T01:30:02.000Z'))
    run.ingest('turn/started', { threadId: 'thread', turn: { id: 'turn' } })
    const tool = { id: 'tool', type: 'commandExecution', command: 'test' }
    run.ingest('item/started', { threadId: 'thread', turnId: 'turn', item: tool })
    vi.setSystemTime(new Date('2026-12-02T01:30:03.000Z'))
    run.ingest('item/completed', { threadId: 'thread', turnId: 'turn', item: tool })
    run.ingest('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'answer', delta: 'Hi' })
    vi.setSystemTime(new Date('2026-12-02T01:30:04.000Z'))
    run.ingest('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'answer', type: 'agentMessage', text: 'Hi' } })
    vi.setSystemTime(new Date('2026-12-02T01:30:05.000Z'))
    run.ingest('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } })

    vi.setSystemTime(new Date('2026-12-02T01:30:06.000Z'))
    const interrupted = store.begin('thread', { channel: 'web' }, 'client-2', 'More')
    interrupted.ingest('turn/interrupted', { threadId: 'thread', turnId: 'wrong-turn' })

    const directory = join(home, 'askx-relay', 'conversations', store.namespace)
    rmSync(join(directory, 'sources'), { recursive: true, force: true })
    for (const filename of readdirSync(join(directory, 'events'))) {
      const path = join(directory, 'events', filename)
      const record = JSON.parse(readFileSync(path, 'utf8'))
      const stripTimes = (item: Record<string, unknown>) => {
        if (item.role !== 'user') item.createdAt = null
        delete item.completedAt
        delete item.turnStartedAt
        delete item.turnCompletedAt
      }
      record.messages.forEach(stripTimes)
      for (const event of record.events) if (event.type === 'item.upsert') stripTimes(event.item)
      writeFileSync(path, JSON.stringify(record))
    }
    const reader = new BridgeConversationStore(home)
    const history = [
      normalizeConversationItem(tool, 'turn')!,
      normalizeConversationItem({ id: 'answer', type: 'agentMessage', text: 'Hi' }, 'turn')!,
      normalizeConversationItem({ id: 'previous-answer', type: 'agentMessage', text: 'Previous' }, 'wrong-turn')!,
    ]
    const messages = reader.mergeHistory('thread', history).messages
    expect(messages.find(item => item.id === 'answer')).toMatchObject({
      createdAt: '2026-12-02T01:30:03.000Z', completedAt: '2026-12-02T01:30:04.000Z',
      turnStartedAt: '2026-12-02T01:30:02.000Z', turnCompletedAt: '2026-12-02T01:30:05.000Z',
    })
    expect(messages.find(item => item.id === 'tool')).toMatchObject({ createdAt: '2026-12-02T01:30:02.000Z', completedAt: '2026-12-02T01:30:03.000Z' })
    expect(messages.find(item => item.id === 'previous-answer')).toEqual(history[2])
  } finally { vi.useRealTimers(); rmSync(home, { recursive: true, force: true }) }
})

test.each([
  ['turn/interrupted', { completedAt: Date.parse('2026-12-02T01:30:03.000Z') / 1000 }, 'interrupted', '2026-12-02T01:30:03.000Z'],
  ['error', {}, 'failed', '2026-12-02T01:30:10.000Z'],
] as const)('ends a partial answer after %s with the best known turn timestamp', (method, timestamps, status, expectedTime) => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-time-'))
  try {
    const store = new BridgeConversationStore(home)
    vi.setSystemTime(new Date('2026-12-02T01:30:10.000Z'))
    const run = store.begin('thread', { channel: 'web' }, 'client', 'hello')
    run.ingest('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'answer', delta: 'Hi' })
    run.ingest(method, { threadId: 'thread', turnId: 'turn', turn: { id: 'turn', ...timestamps }, willRetry: false })
    const answer = store.read('thread').messages.at(-1)
    expect(answer).toMatchObject({ status, turnCompletedAt: expectedTime })
    expect(answer?.completedAt).toBeUndefined()
  } finally { vi.useRealTimers(); rmSync(home, { recursive: true, force: true }) }
})

test('empty completion and history snapshots preserve streamed public reasoning summaries', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-'))
  try {
    const store = new BridgeConversationStore(home)
    const run = store.begin('thread', { channel: 'web' }, 'client', 'hello')
    run.ingest('turn/started', { threadId: 'thread', turn: { id: 'turn' } })
    run.ingest('item/reasoning/summaryTextDelta', { threadId: 'thread', turnId: 'turn', itemId: 'reasoning', summaryIndex: 0, delta: 'Public summary' })
    run.ingest('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'reasoning', type: 'reasoning', summary: [], content: ['Private reasoning'] } })
    run.ingest('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } })
    expect(store.read('thread').messages.find(item => item.id === 'reasoning')).toMatchObject({ content: 'Public summary', status: 'completed' })
    const history = [{ id: 'reasoning', role: 'assistant' as const, kind: 'reasoning' as const, content: '', turnId: 'turn', createdAt: null, status: 'completed' as const }]
    expect(store.mergeHistory('thread', history).messages.find(item => item.id === 'reasoning')).toMatchObject({ content: 'Public summary', status: 'completed' })
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('bounded replay preserves the full snapshot and durable per-message source', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-'))
  try {
    const store = new BridgeConversationStore(home)
    const run = store.begin('thread', { channel: 'feishu', senderId: 'alice' }, 'client-a', 'same')
    run.ingest('turn/started', { threadId: 'thread', turn: { id: 'turn' } })
    run.ingest('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'user-a', type: 'userMessage', content: [{ text: 'same' }] } })
    for (let index = 0; index < 150; index++) run.ingest('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'answer', delta: 'a' })
    run.flush()
    store.notifyCatalog('thread', 'New title')
    store.notifyCatalog('catalog-only', 'Another title')
    const reader = new BridgeConversationStore(home)
    expect(reader.events('thread').some(event => event.type === 'turn.status')).toBe(false)
    expect(reader.read('thread')).toMatchObject({
      turn: { id: 'turn', status: 'inProgress' },
      messages: [{ id: 'user-a' }, { id: 'answer', content: 'a'.repeat(150) }],
    })
    expect(reader.read('catalog-only')).toMatchObject({ turn: null, messages: [] })
    run.ingest('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } })
    expect(store.events('thread').filter(event => event.runId === run.runId).length).toBeLessThanOrEqual(128)
    expect(store.read('thread').messages.find(item => item.id === 'user-a')?.source?.senderId).toBe('alice')
    const history = [
      { id: 'user-a', role: 'user' as const, kind: 'message' as const, content: 'same', turnId: 'turn', createdAt: null, status: 'completed' as const, clientMessageId: 'client-a' },
      { id: 'other-user', role: 'user' as const, kind: 'message' as const, content: 'same', turnId: 'other', createdAt: null, status: 'completed' as const },
    ]
    const merged = store.mergeHistory('thread', history)
    expect(merged.messages.filter(item => item.role === 'user')).toHaveLength(2)
    expect(merged.messages.find(item => item.id === 'other-user')?.source).toBeUndefined()
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('process errors terminate plans while retriable errors keep execution active', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-'))
  try {
    const store = new BridgeConversationStore(home)
    const run = store.begin('thread', { channel: 'web' }, 'c', 'test')
    run.ingest('turn/started', { threadId: 'thread', turn: { id: 'turn' } })
    run.ingest('turn/plan/updated', { threadId: 'thread', turnId: 'turn', plan: [{ step: 'check', status: 'inProgress' }] })
    run.ingest('error', { threadId: 'thread', turnId: 'turn', willRetry: true })
    run.flush()
    expect(store.read('thread').turn?.status).toBe('inProgress')
    run.ingest('error', { threadId: 'thread', turnId: 'turn', willRetry: false })
    expect(store.read('thread').turn?.status).toBe('failed')
    expect(store.read('thread').messages.find(item => item.kind === 'plan')?.status).toBe('failed')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('legacy parsing leaves lookalikes and assistant text untouched', () => {
  const content = '[本轮来源 / Turn source: Feishu group a; sender b.]\nhello'
  expect(normalizeLegacyContent(content)).toBe(content)
  const exact = '[本轮来源 / Turn source: Feishu group a; message m; sender b; project /tmp. Reply only to this source.]\nhello'
  expect(normalizeConversationItem({ id: 'a', type: 'agentMessage', text: exact })?.content).toBe(exact)
  expect(normalizeConversationItem({ id: 'u', type: 'userMessage', clientId: 'client', content: [{ text: exact }] })).toMatchObject({ content: 'hello', clientMessageId: 'client', source: { senderId: 'b' } })
})

test('another process can publish events and its unexpected exit terminates the snapshot', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-events-process-'))
  try {
    // 用独立 Node 进程验证持久化边界，绝不连接 Codex 或使用真实配置。
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      const { BridgeConversationStore } = await import(process.argv[1]);
      const run = new BridgeConversationStore(process.argv[2]).begin('thread', { channel: 'feishu' }, 'client', 'hello');
      run.ingest('turn/started', { threadId: 'thread', turn: { id: 'turn' } });
      run.ingest('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'answer', delta: 'received across processes' });
      run.flush();
    `, new URL('../dist/conversation-store.js', import.meta.url).href, home])
    const reader = new BridgeConversationStore(home)
    expect(reader.read('thread').messages.find(item => item.id === 'answer')?.content).toBe('received across processes')
    expect(reader.read('thread').turn?.status).toBe('failed')
    expect(reader.events('thread').at(-1)).toMatchObject({ type: 'turn.status', turn: { status: 'failed', canInterrupt: false } })
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('command items keep output solely in tool.output across normalization and live deltas', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-command-dedup-'))
  try {
    const normalized = normalizeConversationItem({
      id: 'cmd-1',
      type: 'commandExecution',
      command: 'echo hi',
      aggregatedOutput: 'line1\nline2',
      exitCode: 0,
    }, 'turn')
    expect(normalized).toMatchObject({
      kind: 'command',
      content: '',
      tool: { name: 'commandExecution', command: 'echo hi', output: 'line1\nline2', exitCode: 0 },
    })
    const store = new BridgeConversationStore(home)
    const run = store.begin('thread', { channel: 'web' }, 'c', 'run')
    run.ingest('turn/started', { threadId: 'thread', turn: { id: 'turn' } })
    run.ingest('item/commandExecution/outputDelta', { threadId: 'thread', turnId: 'turn', itemId: 'cmd-2', delta: 'hello ' })
    run.ingest('item/commandExecution/outputDelta', { threadId: 'thread', turnId: 'turn', itemId: 'cmd-2', delta: 'world' })
    run.flush()
    const live = store.read('thread').messages.find(item => item.id === 'cmd-2')
    expect(live?.content).toBe('')
    expect(live?.tool?.output).toBe('hello world')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('sources cache invalidates on file change and initialCursor skips finished runs while preserving active turns', () => {
  const home = mkdtempSync(join(tmpdir(), 'askx-sources-cursor-'))
  try {
    const store = new BridgeConversationStore(home)
    const finished = store.begin('target', { channel: 'feishu', senderName: 'Alice' }, 'c1', 'first')
    finished.ingest('turn/started', { threadId: 'target', turn: { id: 't1' } })
    finished.ingest('item/completed', { threadId: 'target', turnId: 't1', item: { id: 'u1', type: 'userMessage', content: [{ text: 'first' }] } })
    finished.ingest('turn/completed', { threadId: 'target', turn: { id: 't1', status: 'completed' } })

    const otherThreadRun = store.begin('other', { channel: 'web' }, 'c2', 'other')
    otherThreadRun.ingest('turn/started', { threadId: 'other', turn: { id: 't-other' } })
    otherThreadRun.ingest('turn/completed', { threadId: 'other', turn: { id: 't-other', status: 'completed' } })

    const otherPure = store.begin('pure-other', { channel: 'web' }, 'c3', 'pure')
    otherPure.flush()
    // 清除纯其他线程 run 的 catalog.changed 前缀不测试；确认 initialCursor 中的 runId 全在 events('target') 内。
    const active = store.begin('target', { channel: 'web' }, 'c4', 'active')
    active.ingest('turn/started', { threadId: 'target', turn: { id: 't2' } })
    active.flush()

    const visibleEvents = store.events('target')
    const visibleRunIds = new Set(visibleEvents.map(event => event.runId))
    const cursor = store.initialCursor('target')
    expect(cursor[finished.runId]).toBeGreaterThan(0)
    expect(cursor[active.runId]).toBeUndefined()
    for (const runId of Object.keys(cursor)) expect(visibleRunIds.has(runId)).toBe(true)

    // 验证 sources 缓存命中与修改时间变化后刷新。
    const firstMerge = store.mergeHistory('target', [{ id: 'u1', role: 'user', kind: 'message', content: 'first', turnId: 't1', createdAt: null, status: 'completed', clientMessageId: 'c1' }], false)
    expect(firstMerge.messages[0]?.source?.senderName).toBe('Alice')
    finished.updateProfile({ displayName: 'Alice Updated' })
    const secondMerge = store.mergeHistory('target', [{ id: 'u1', role: 'user', kind: 'message', content: 'first', turnId: 't1', createdAt: null, status: 'completed', clientMessageId: 'c1' }], false)
    expect(secondMerge.messages[0]?.source?.senderName).toBe('Alice Updated')
  } finally { rmSync(home, { recursive: true, force: true }) }
})
