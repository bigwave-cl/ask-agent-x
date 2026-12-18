import { describe, expect, it } from 'vitest'
import { BridgeThreadService } from './thread-service.js'

describe('BridgeThreadService', () => {
  it('normalizes thread list and history payloads', async () => {
    const client = {
      request: async (method: string) => method === 'thread/list'
        ? { data: { threads: [{ id: 't-1', source: 'appServer', name: 'Demo', updatedAt: '2026-01-01T00:00:00Z' }], nextCursor: 'next' } }
        : { data: { thread: { id: 't-1', title: 'Demo' }, items: [{ id: 'm-1', type: 'agentMessage', text: '**ok**' }] } },
    }
    const service = new BridgeThreadService(client)
    await expect(service.listThreads(undefined, 1)).resolves.toEqual({
      threads: [{ id: 't-1', title: 'Demo', cwd: null, projectId: null, gitInfo: null, updatedAt: '2026-01-01T00:00:00.000Z', createdAt: null }],
      nextCursor: 'next',
    })
    await expect(service.readThread('t-1')).resolves.toMatchObject({
      thread: { id: 't-1', title: 'Demo' },
      messages: [{ id: 'm-1', role: 'assistant', content: '**ok**' }],
    })
  })

  it('rejects empty turn input', async () => {
    const service = new BridgeThreadService({ request: async () => ({}) })
    await expect(service.startTurn('t-1', '  ')).rejects.toThrow('Message is required')
  })

  it('sends attachments without a user prompt through the native turn protocol', async () => {
    /** 捕获实际发送的轮次参数。 */
    const requests: { method: string; params: unknown }[] = []
    /** 仅替换 app-server 传输，保留会话服务编排。 */
    const service = new BridgeThreadService({ request: async (method, params) => {
      requests.push({ method, params })
      return method === 'turn/start' ? { turn: { id: 'turn' } } : { thread: { id: 'thread', cwd: '/tmp' } }
    } })
    await expect(service.startTurn('thread', '', 'client', undefined, [
      { kind: 'image', name: 'screen.png', path: '/private/screen.png' },
      { kind: 'text', name: 'notes.txt', text: 'first\nsecond' },
      { kind: 'file', name: 'voice.wav', path: '/private/voice.wav' },
      { kind: 'file', name: 'clip.mp4', path: '/private/clip.mp4' },
    ])).resolves.toEqual({ turnId: 'turn' })
    expect(requests.at(-1)).toEqual({ method: 'turn/start', params: {
      threadId: 'thread', clientUserMessageId: 'client', summary: 'concise',
      input: [
        { type: 'localImage', path: '/private/screen.png' },
        { type: 'text', text: '[AskX uploaded document data]\n{"name":"notes.txt","content":"first\\nsecond"}\n[/AskX uploaded document data]' },
        { type: 'text', text: '[AskX uploaded document data]\n{"name":"voice.wav","path":"/private/voice.wav"}\n[/AskX uploaded document data]' },
        { type: 'text', text: '[AskX uploaded document data]\n{"name":"clip.mp4","path":"/private/clip.mp4"}\n[/AskX uploaded document data]' },
      ],
    } })
  })

  it('retains native turn seconds and item milliseconds when reading history', async () => {
    const service = new BridgeThreadService({ request: async () => ({ thread: {
      id: 't', turns: [{ id: 'turn', startedAt: 1767225600, completedAt: 1767225620, items: [
        { id: 'answer', type: 'agentMessage', startedAtMs: 1767225618100, completedAtMs: 1767225619950 },
      ] }],
    } }) })
    expect((await service.readThread('t')).messages[0]).toMatchObject({
      createdAt: '2026-01-01T00:00:18.100Z', completedAt: '2026-01-01T00:00:19.950Z',
      turnStartedAt: '2026-01-01T00:00:00.000Z', turnCompletedAt: '2026-01-01T00:00:20.000Z',
    })
  })
})


describe('thread directory safety', () => {
  it('requires an explicit project for creation', async () => {
    const service = new BridgeThreadService({ request: async () => { throw new Error('must not call') } })
    await expect(service.startThread()).rejects.toThrow('Project path is required')
  })
  it('rejects a different cwd before resume or turn writes', async () => {
    const calls: string[] = []
    const service = new BridgeThreadService({ request: async method => {
      calls.push(method)
      return { thread: { id: 't', cwd: '/tmp' } }
    } }, process.cwd())
    await expect(service.startTurn('t', 'hello')).rejects.toThrow('Thread project mismatch')
    expect(calls).toEqual(['thread/read'])
  })
})

describe('current Codex paginated protocol', () => {
  it('preserves data arrays and converts Unix seconds', async () => {
    const service = new BridgeThreadService({ request: async () => ({ data: [{ id: 't', source: 'appServer', cwd: '/tmp', projectId: 'opaque', updatedAt: 1767225600 }], nextCursor: 'next' }) })
    expect(await service.listThreads(undefined, 1)).toMatchObject({ threads: [{ id: 't', cwd: '/tmp', projectId: 'opaque', updatedAt: '2026-01-01T00:00:00.000Z' }], nextCursor: 'next' })
  })
  it('loads nested item pages without passing cwd to thread/read', async () => {
    const calls: { method: string; params: unknown }[] = []
    const service = new BridgeThreadService({ request: async (method, params) => {
      calls.push({ method, params })
      return method === 'thread/read' ? { thread: { id: 't', cwd: '/tmp' } } : { data: [{ turnId: 'turn', item: { type: 'userMessage', id: 'item', content: [{ type: 'text', text: 'hello' }] } }], nextCursor: 'page2' }
    } })
    expect(await service.readThread('t', 'page1', 1)).toMatchObject({ messages: [{ id: 'item', role: 'user', content: 'hello', turnId: 'turn' }], nextCursor: 'page2' })
    expect(calls).toEqual([{ method: 'thread/read', params: { threadId: 't' } }, { method: 'thread/items/list', params: { threadId: 't', turnId: undefined, cursor: 'page1', limit: 1, sortDirection: 'desc' } }])
  })
  it('keeps the older page anchored when the server only supports full history', async () => {
    const ids = ['one', 'two', 'three']
    const service = new BridgeThreadService({ request: async (method, params) => {
      if (method === 'thread/items/list') throw new Error('-32601: thread/items/list is not supported yet')
      return { thread: { id: 't', cwd: '/tmp', turns: params?.includeTurns ? [{ id: 'turn', items: ids.map(id => ({ id, type: 'agentMessage', text: id })) }] : [] } }
    } })
    const first = await service.readThread('t', undefined, 2)
    expect(first.messages.map(item => item.id)).toEqual(['two', 'three'])
    expect(first.nextCursor).toBeTruthy()
    ids.push('four')
    const older = await service.readThread('t', first.nextCursor!, 2)
    expect(older.messages.map(item => item.id)).toEqual(['one'])
    expect(older.nextCursor).toBeNull()
  })
})


describe('compatible thread source pagination', () => {
  it('fills pages across desktop and unsupported sources without skipping the server cursor', async () => {
    /** 实际发出的分页协议参数。 */
    const requests: { method: string; params: unknown }[] = []
    /** 每批不超过请求限额的服务端记录。 */
    const pages = [
      { data: [{ id: 'desktop', cwd: '/tmp', source: 'vscode', originator: 'Codex Desktop' }, { id: 'cli', cwd: '/tmp', source: 'cli' }], nextCursor: 'unsupported' },
      { data: [{ id: 'exec', cwd: '/tmp', source: 'exec' }, { id: 'unknown', cwd: '/tmp', source: 'other' }], nextCursor: 'second' },
      { data: [{ id: 'web', cwd: '/tmp', source: 'vscode', originator: 'askagent_x_bridge_chat' }], nextCursor: 'third' },
      { data: [{ id: 'feishu', cwd: '/tmp', source: 'vscode', originator: 'feishu_codex_bridge' }], nextCursor: 'fourth' },
      { data: [{ id: 'server', cwd: '/tmp', source: 'appServer' }], nextCursor: 'fifth' },
      { data: [{ id: 'last', cwd: '/tmp', source: 'appServer' }], nextCursor: null },
    ]
    /** 使用受控协议响应的会话服务。 */
    const service = new BridgeThreadService({ request: async (method, params) => {
      requests.push({ method, params })
      return pages.shift()
    } }, '/tmp')
    /** 过滤后补满的第一页。 */
    const first = await service.listThreads(undefined, 3)
    expect(first.threads.map(item => item.id)).toEqual(['web', 'feishu', 'server'])
    expect(first.nextCursor).toBe('fifth')
    /** 从真实服务端游标继续读取的尾页。 */
    const second = await service.listThreads(first.nextCursor!, 3)
    expect(second.threads.map(item => item.id)).toEqual(['last'])
    expect(second.nextCursor).toBeNull()
    expect(requests.map(item => item.params)).toEqual([
      { cwd: '/tmp', cursor: undefined, limit: 3, useStateDbOnly: true, modelProviders: [], sortKey: 'updated_at', sourceKinds: ['appServer', 'vscode'] },
      { cwd: '/tmp', cursor: 'unsupported', limit: 3, useStateDbOnly: true, modelProviders: [], sortKey: 'updated_at', sourceKinds: ['appServer', 'vscode'] },
      { cwd: '/tmp', cursor: 'second', limit: 3, useStateDbOnly: true, modelProviders: [], sortKey: 'updated_at', sourceKinds: ['appServer', 'vscode'] },
      { cwd: '/tmp', cursor: 'third', limit: 2, useStateDbOnly: true, modelProviders: [], sortKey: 'updated_at', sourceKinds: ['appServer', 'vscode'] },
      { cwd: '/tmp', cursor: 'fourth', limit: 1, useStateDbOnly: true, modelProviders: [], sortKey: 'updated_at', sourceKinds: ['appServer', 'vscode'] },
      { cwd: '/tmp', cursor: 'fifth', limit: 3, useStateDbOnly: true, modelProviders: [], sortKey: 'updated_at', sourceKinds: ['appServer', 'vscode'] },
    ])
  })
  it('rejects repeated server cursors instead of reporting false exhaustion', async () => {
    /** 使用受控协议响应的会话服务。 */
    const service = new BridgeThreadService({ request: async () => ({ data: [], nextCursor: 'same' }) })
    await expect(service.listThreads('same')).rejects.toThrow('repeated thread cursor')
  })

  it('reuses prefetched inspection without sending a duplicate thread/read', async () => {
    /** 记录实际发出的 RPC 方法与参数。 */
    const calls: string[] = []
    const service = new BridgeThreadService({
      request: async method => {
        calls.push(method)
        if (method === 'thread/read') return { thread: { id: 't', cwd: '/tmp', title: 'Prefetched' } }
        return { data: [{ turnId: 'turn', item: { type: 'agentMessage', id: 'm1', text: 'ok' } }], nextCursor: null }
      },
    })
    const inspection = await service.inspectThread('t')
    const history = await service.readThread('t', undefined, 40, inspection)
    expect(calls).toEqual(['thread/read', 'thread/items/list'])
    expect(history.thread.title).toBe('Prefetched')
    expect(history.messages.map(item => item.id)).toEqual(['m1'])
  })
})
