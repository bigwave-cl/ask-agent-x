import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect, vi } from 'vitest';
vi.mock('@askx/core/bridge-credentials', () => ({ resolveFeishuCredentials: vi.fn() }));
vi.mock('@askx/core/bridge-thread-lock', () => ({ acquireBridgeThreadLock: vi.fn(async () => async () => {}) }));
import { Bridge } from './bridge.mjs';

/** 用内存假客户端验证调度，不发出飞书业务消息。 */
function fixture() {
  let data = { revision: 0, groups: ['a', 'b', 'c'].map(chatId => ({ chatId, name: chatId })), projectGroups: ['a', 'b', 'c'].map(chatId => ({ chatId, projectPath: '/project', active: true })), threadGroups: ['a', 'b', 'c'].map(chatId => ({ chatId, projectPath: '/project', threadId: chatId === 'c' ? 'other' : 'shared' })) };
  const relations = { read: async () => structuredClone(data), replace: async (next, revision) => { expect(revision).toBe(data.revision); data = { ...next, revision: revision + 1 }; return data; } };
  const runs = [];
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const makeClient = () => ({ request: vi.fn(async () => ({ thread: { cwd: "/project" } })), start: vi.fn(async () => {}), stop() {}, runTurn: vi.fn(async (input) => {
    runs.push({ chatId: input.chatId, threadId: input.threadId });
    if (input.chatId === 'a') await blocked;
    return { threadId: input.threadId, text: `answer-${input.chatId}` };
  }) });
  const bridge = new Bridge({ client: {}, ws: { close() {} }, stateDir: '/mock-state', normalizeProject: async (path) => path, state: { replyThread: () => null, setReplyThread() {} }, codex: makeClient(), codexFactory: makeClient, relations, adminOpenId: 'admin', listProjects: async () => ['/project'], maxConcurrent: 3, perGroupConcurrent: 1, imageWaitMs: 0 });
  bridge.readReferences = async () => ({ text: '', images: [] });
  return { bridge, runs, release, relations };
}

test('observes only live group user messages from the SDK dispatcher', async () => {
  const { bridge } = fixture();
  bridge.health = { received: vi.fn() };
  bridge.state.pendingReactions = () => [];
  bridge.receive = vi.fn();
  let dispatch;
  bridge.ws.start = async ({ eventDispatcher }) => { dispatch = data => eventDispatcher.invoke(data, { needCheck: false }); };
  await bridge.start();
  const event = {
    schema: '2.0',
    header: { event_type: 'im.message.receive_v1' },
    event: { message: { chat_type: 'group', message_id: 'event-a' }, sender: { sender_type: 'user' } },
  };
  await dispatch(event);
  await dispatch({ ...event, event: { ...event.event, sender: { sender_type: 'app' } } });
  await dispatch({ ...event, event: { ...event.event, message: { chat_type: 'p2p', message_id: 'event-b' } } });
  expect(bridge.health.received).toHaveBeenCalledTimes(1);
  expect(bridge.receive).toHaveBeenCalledTimes(3);
});

/** 每项任务提供完成事件，覆盖执行和 finally 资源释放。 */
function job(chatId, threadId, replies) {
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  return { incoming: { chatId, messageId: `source-${chatId}`, text: 'question', imageKeys: [], receivedAt: Date.now(), route: { projectPath: '/project', threadId } }, progress: { beginExecution() {}, noteStatus() {}, finish: async (text) => replies.push({ chatId, text }) }, progressReady: Promise.resolve(), reaction: Promise.resolve(), abortController: new AbortController(), done, resolveDone };
}

test('two groups share exactly one serial thread while unrelated thread runs; answers return only to source', async () => {
  const { bridge, runs, release, relations } = fixture();
  const replies = [];
  const first = job('a', 'shared', replies);
  const second = job('b', 'shared', replies);
  const unrelated = job('c', 'other', replies);
  bridge.pendingJobs = [first, second, unrelated];
  bridge.drain();
  try {
    await unrelated.done;
    expect(runs).toEqual([{ chatId: 'a', threadId: 'shared' }, { chatId: 'c', threadId: 'other' }]);
    expect(replies).toEqual([{ chatId: 'c', text: 'answer-c' }]);
  } finally { release(); }
  await Promise.all([first.done, second.done]);
  expect(runs).toEqual([{ chatId: 'a', threadId: 'shared' }, { chatId: 'c', threadId: 'other' }, { chatId: 'b', threadId: 'shared' }]);
  expect(replies).toEqual([{ chatId: 'c', text: 'answer-c' }, { chatId: 'a', text: 'answer-a' }, { chatId: 'b', text: 'answer-b' }]);
  await bridge.router.clear('a');
  expect((await relations.read()).threadGroups).toContainEqual({ chatId: 'b', projectPath: '/project', threadId: 'shared' });
  expect((await relations.read()).threadGroups.some(row => row.chatId === 'a')).toBe(false);
  expect(bridge.activeCount).toBe(0);
});

test('cancel in another group cannot interrupt a shared thread job', async () => {
  const { bridge } = fixture();
  bridge.reply = vi.fn();
  const interruptTurn = vi.fn();
  const job = { incoming: { chatId: 'a', messageId: 'source-a' }, progress: { closed: false }, client: { interruptTurn } };
  bridge.activeJobs.set('source-a', job);
  await bridge.stopTask({ chatId: 'b', messageId: 'cancel-b', parentId: 'source-a' }, 'cancel');
  expect(interruptTurn).not.toHaveBeenCalled();
  expect(job.cancelRequested).toBeUndefined();
});

test('failed resume never silently creates a replacement thread', async () => {
  const { CodexClient } = await import('./codex_client.mjs');
  const eventHome = fs.mkdtempSync(path.join(os.tmpdir(), 'askx-runtime-events-'));
  const client = new CodexClient({ binary: 'mock', cwd: '/project', codexHome: eventHome });
  client.start = vi.fn(async () => {});
  client.request = vi.fn(async () => { throw new Error('resume unavailable'); });
  try {
    await expect(client.runTurn({ chatId: 'group-a', threadId: 'shared', prompt: 'test' })).rejects.toThrow('resume unavailable');
    expect(client.request.mock.calls.map(call => call[0])).toEqual(['thread/resume']);
  } finally { fs.rmSync(eventHome, { recursive: true, force: true }); }
});

test('stale reply cache cannot route to a thread without current group authorization', async () => {
  const { bridge, runs } = fixture();
  bridge.state.replyThread = () => 'revoked-thread';
  const replies = [];
  const task = job('b', 'shared', replies);
  bridge.pendingJobs = [task];
  bridge.drain();
  await task.done;
  expect(runs).toEqual([]);
  expect(replies).toHaveLength(1);
});

test('an unbound group does not hold an unrelated execution slot', async () => {
  const { bridge, runs } = fixture();
  await expect(bridge.router.resolve({ chatId: 'unassociated', messageId: 'waiting' })).rejects.toThrow('Group is not registered');
  const task = job('c', 'other', []);
  bridge.pendingJobs = [task];
  bridge.drain();
  await task.done;
  expect(runs).toEqual([{ chatId: 'c', threadId: 'other' }]);
});

test('after a shared cross-process lease wait, revoked authorization prevents resume and releases lease', async () => {
  const { acquireBridgeThreadLock } = await import('@askx/core/bridge-thread-lock');
  let unlockWait;
  const release = vi.fn(async () => {});
  vi.mocked(acquireBridgeThreadLock).mockImplementationOnce(() => new Promise(resolve => { unlockWait = () => resolve(release); }));
  const { bridge, runs, relations } = fixture();
  const replies = [];
  const task = job('b', 'shared', replies);
  bridge.pendingJobs = [task];
  bridge.drain();
  await vi.waitFor(() => expect(unlockWait).toBeTypeOf('function'));
  expect(runs).toEqual([]);
  expect(acquireBridgeThreadLock).toHaveBeenLastCalledWith('/mock-state', 'shared', { signal: expect.any(AbortSignal) });
  const state = await relations.read();
  await relations.replace({ groups: state.groups, projectGroups: state.projectGroups.filter(row => row.chatId !== 'b'), threadGroups: state.threadGroups.filter(row => row.chatId !== 'b') }, state.revision);
  unlockWait();
  await task.done;
  expect(runs).toEqual([]);
  expect(release).toHaveBeenCalledTimes(1);
  expect(replies).toHaveLength(1);
});

test('every completed bridge job stops its Codex client to discard loaded history', async () => {
  const { bridge } = fixture();
  bridge.codex.stop = vi.fn();
  const task = job('c', 'other', []);
  bridge.pendingJobs = [task];
  bridge.drain();
  await task.done;
  expect(bridge.codex.stop).toHaveBeenCalledTimes(1);
});

test('new thread invokes lease hook after association and before turn/start', async () => {
  const { CodexClient } = await import('./codex_client.mjs');
  const eventHome = fs.mkdtempSync(path.join(os.tmpdir(), 'askx-runtime-events-'));
  const client = new CodexClient({ binary: 'mock', cwd: '/project', codexHome: eventHome });
  const order = [];
  client.start = async () => {};
  client.request = async (method) => {
    order.push(method);
    if (method === 'thread/start') return { thread: { id: 'new-thread' } };
    if (method === 'turn/start') {
      setImmediate(() => client.handle({ method: 'turn/completed', params: { threadId: 'new-thread', turn: { status: 'completed' } } }));
      return { turn: { id: 'turn' } };
    }
    throw new Error('Unexpected RPC');
  };
  await client.runTurn({ chatId: 'group-a', prompt: 'test', onThread: async () => order.push('associate'), beforeTurn: async () => order.push('lease') });
  fs.rmSync(eventHome, { recursive: true, force: true });
  expect(order).toEqual(['thread/start', 'associate', 'lease', 'thread/read', 'turn/start']);
});

/** 构建包含飞书消息与资源读取模拟的完整桥接测试夹具。 */
function imageFixture({ references = {} } = {}) {
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const jpgBytes = Buffer.from('ffd8ffe000104a464946', 'hex');
  const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
  const resourcePayloads = {
    'image:msg-post:img_1': pngBytes,
    'image:msg-post:img_2': jpgBytes,
    'image:msg-img-1:img_solo': pngBytes,
    'image:msg-quoted-img:img_q': jpgBytes,
    'file:msg-file-1:file_gif_1': gifBytes,
    'image:msg-child-1:img_mf_1': pngBytes,
    'file:msg-child-2:file_mf_2': gifBytes,
  };
  const resourceCalls = [];
  const runTurnInputs = [];
  const finishedTexts = [];
  const data = {
    revision: 0,
    groups: [{ chatId: 'a', name: 'Group A' }],
    projectGroups: [{ chatId: 'a', projectPath: '/project', active: true }],
    threadGroups: [{ chatId: 'a', projectPath: '/project', threadId: 'shared' }],
  };
  const relations = {
    read: async () => structuredClone(data),
    replace: async (next) => ({ ...next, revision: 1 }),
  };
  const client = {
    im: {
      message: {
        get: vi.fn(async ({ path: { message_id } }) => references[message_id] ?? { code: 0, data: { items: [] } }),
        reply: vi.fn(async (_req) => ({ code: 0, data: { message_id: 'reply-card-1' } })),
        patch: vi.fn(async ({ data: { content } }) => {
          const parsed = JSON.parse(content);
          const text = parsed?.elements?.[0]?.content ?? '';
          finishedTexts.push(text);
          return { code: 0 };
        }),
      },
      messageReaction: {
        create: vi.fn(async () => ({ code: 0, data: { reaction_id: 'react-1' } })),
        delete: vi.fn(async () => ({ code: 0 })),
      },
      messageResource: {
        get: vi.fn(async ({ path: { message_id, file_key }, params: { type } }) => {
          resourceCalls.push({ message_id, file_key, type });
          const bytes = resourcePayloads[`${type}:${message_id}:${file_key}`];
          if (!bytes) throw new Error(`Missing mock resource ${type}:${message_id}:${file_key}`);
          return {
            writeFile: async (targetPath) => {
              fs.writeFileSync(targetPath, bytes);
            },
          };
        }),
      },
    },
  };
  const seen = new Set();
  const makeClient = () => ({
    request: vi.fn(async () => ({ thread: { cwd: '/project' } })),
    start: vi.fn(async () => {}),
    stop() {},
    runTurn: vi.fn(async (input) => {
      const capturedImages = (input.images ?? []).map((entry) => ({
        name: entry.name,
        extension: entry.extension,
        size: entry.size,
        bytes: fs.readFileSync(entry.path),
      }));
      runTurnInputs.push({ prompt: input.prompt, images: capturedImages, rawImages: input.images });
      return { threadId: input.threadId, text: '已分析图片' };
    }),
  });
  const bridge = new Bridge({
    client,
    ws: { close() {} },
    botId: 'bot',
    stateDir: '/mock-state',
    normalizeProject: async (p) => p,
    state: {
      markSeen: (id) => (seen.has(id) ? false : (seen.add(id), true)),
      replyThread: () => null,
      setReplyThread() {},
      setReaction() {},
      clearReaction() {},
    },
    codex: makeClient(),
    codexFactory: makeClient,
    relations,
    adminOpenId: 'admin',
    listProjects: async () => ['/project'],
    maxConcurrent: 2,
    perGroupConcurrent: 1,
    imageWaitMs: 0,
  });
  return { bridge, resourceCalls, runTurnInputs, finishedTexts, pngBytes, jpgBytes, gifBytes };
}

test('模式 A：同一 post 富文本多张内嵌图片不会被同 messageId 覆盖', async () => {
  const f = imageFixture();
  await f.bridge.receive({
    sender: { sender_type: 'user', sender_id: { open_id: 'alice' } },
    message: {
      chat_type: 'group',
      chat_id: 'a',
      message_id: 'msg-post',
      message_type: 'post',
      mentions: [{ key: '@_user_1', id: { open_id: 'bot' } }],
      content: JSON.stringify({
        zh_cn: {
          title: '报错对比',
          content: [
            [{ tag: 'at', open_id: 'bot' }, { tag: 'text', text: ' 看看这两张图' }],
            [{ tag: 'img', image_key: 'img_1' }, { tag: 'img', image_key: 'img_2' }],
          ],
        },
      }),
    },
  });
  await f.bridge.queue;
  expect(f.resourceCalls).toEqual([
    { message_id: 'msg-post', file_key: 'img_1', type: 'image' },
    { message_id: 'msg-post', file_key: 'img_2', type: 'image' },
  ]);
  expect(f.runTurnInputs).toHaveLength(1);
  expect(f.runTurnInputs[0].images).toEqual([
    { name: 'feishu-image-1.png', extension: 'png', size: f.pngBytes.length, bytes: f.pngBytes },
    { name: 'feishu-image-2.jpg', extension: 'jpg', size: f.jpgBytes.length, bytes: f.jpgBytes },
  ]);
  // 临时目录在轮次结束后应自动清理。
  for (const raw of f.runTurnInputs[0].rawImages) {
    expect(fs.existsSync(raw.path)).toBe(false);
  }
});

test('模式 B：先发图后纯 @bot、回复图片纯 @bot 与无图空 @bot 边界', async () => {
  const f = imageFixture({
    references: {
      'msg-quoted-img': {
        code: 0,
        data: {
          items: [{
            message_id: 'msg-quoted-img',
            chat_id: 'a',
            msg_type: 'image',
            sender: { id: 'bob' },
            body: { content: JSON.stringify({ image_key: 'img_q' }) },
          }],
        },
      },
    },
  });
  // 1) 先发送单张图片再仅发送 @bot
  await f.bridge.receive({
    sender: { sender_type: 'user', sender_id: { open_id: 'alice' } },
    message: {
      chat_type: 'group',
      chat_id: 'a',
      message_id: 'msg-img-1',
      message_type: 'image',
      content: JSON.stringify({ image_key: 'img_solo' }),
    },
  });
  await f.bridge.receive({
    sender: { sender_type: 'user', sender_id: { open_id: 'alice' } },
    message: {
      chat_type: 'group',
      chat_id: 'a',
      message_id: 'msg-bare-1',
      message_type: 'text',
      mentions: [{ key: '@_user_1', id: { open_id: 'bot' } }],
      content: JSON.stringify({ text: '@_user_1 ' }),
    },
  });
  await f.bridge.queue;
  expect(f.runTurnInputs).toHaveLength(1);
  expect(f.runTurnInputs[0].images[0].bytes).toEqual(f.pngBytes);

  // 2) 回复历史图片消息且仅发送 @bot
  await f.bridge.receive({
    sender: { sender_type: 'user', sender_id: { open_id: 'alice' } },
    message: {
      chat_type: 'group',
      chat_id: 'a',
      message_id: 'msg-bare-reply',
      message_type: 'text',
      parent_id: 'msg-quoted-img',
      mentions: [{ key: '@_user_1', id: { open_id: 'bot' } }],
      content: JSON.stringify({ text: '@_user_1' }),
    },
  });
  await f.bridge.queue;
  expect(f.runTurnInputs).toHaveLength(2);
  expect(f.runTurnInputs[1].images[0].bytes).toEqual(f.jpgBytes);

  // 3) 既无文本也无图片和引用时提示用户，不启动 Codex 轮次
  await f.bridge.receive({
    sender: { sender_type: 'user', sender_id: { open_id: 'alice' } },
    message: {
      chat_type: 'group',
      chat_id: 'a',
      message_id: 'msg-bare-empty',
      message_type: 'text',
      mentions: [{ key: '@_user_1', id: { open_id: 'bot' } }],
      content: JSON.stringify({ text: '@_user_1  ' }),
    },
  });
  await f.bridge.queue;
  expect(f.runTurnInputs).toHaveLength(2);
  expect(f.finishedTexts.at(-1)).toContain('请附带问题内容或图片后重试');
});

test('模式 C：支持图片 file 消息（type=file）和 merge_forward 引用子消息中的多张图片', async () => {
  const f = imageFixture({
    references: {
      'msg-mf-1': {
        code: 0,
        data: {
          items: [
            { message_id: 'msg-mf-1', chat_id: 'a', msg_type: 'merge_forward', body: { content: '{}' } },
            { message_id: 'msg-child-1', chat_id: 'a', msg_type: 'image', sender: { id: 'bob' }, body: { content: JSON.stringify({ image_key: 'img_mf_1' }) } },
            { message_id: 'msg-child-2', chat_id: 'a', msg_type: 'file', sender: { id: 'bob' }, body: { content: JSON.stringify({ file_key: 'file_mf_2', file_name: 'trace.gif' }) } },
          ],
        },
      },
    },
  });
  await f.bridge.receive({
    sender: { sender_type: 'user', sender_id: { open_id: 'alice' } },
    message: {
      chat_type: 'group',
      chat_id: 'a',
      message_id: 'msg-file-1',
      message_type: 'file',
      content: JSON.stringify({ file_key: 'file_gif_1', file_name: 'error.gif' }),
    },
  });
  await f.bridge.receive({
    sender: { sender_type: 'user', sender_id: { open_id: 'alice' } },
    message: {
      chat_type: 'group',
      chat_id: 'a',
      message_id: 'msg-mf-mention',
      message_type: 'text',
      parent_id: 'msg-mf-1',
      mentions: [{ key: '@_user_1', id: { open_id: 'bot' } }],
      content: JSON.stringify({ text: '@_user_1 看一下这些报错图' }),
    },
  });
  await f.bridge.queue;
  expect(f.resourceCalls).toEqual([
    { message_id: 'msg-file-1', file_key: 'file_gif_1', type: 'file' },
    { message_id: 'msg-child-1', file_key: 'img_mf_1', type: 'image' },
    { message_id: 'msg-child-2', file_key: 'file_mf_2', type: 'file' },
  ]);
  expect(f.runTurnInputs).toHaveLength(1);
  expect(f.runTurnInputs[0].images).toEqual([
    { name: 'error.gif', extension: 'gif', size: f.gifBytes.length, bytes: f.gifBytes },
    { name: 'feishu-image-2.png', extension: 'png', size: f.pngBytes.length, bytes: f.pngBytes },
    { name: 'trace.gif', extension: 'gif', size: f.gifBytes.length, bytes: f.gifBytes },
  ]);
});
