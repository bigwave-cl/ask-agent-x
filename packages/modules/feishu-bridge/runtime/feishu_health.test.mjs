import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { FeishuHealth, observeFeishuSocketHeartbeat } from "./feishu_health.mjs";

test("degrades after a missing Feishu pong while local heartbeat continues", () => {
  vi.useFakeTimers();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "askx-bridge-pong-"));
  const health = new FeishuHealth(directory, 500, "test-run");
  const heartbeat = observeFeishuSocketHeartbeat(health);
  const read = () => JSON.parse(fs.readFileSync(health.file, "utf8"));
  const ping = ["[ws]", "ping success"];
  const pong = ["[ws]", "update wsConfig with pong data"];
  try {
    heartbeat.trace(ping);
    heartbeat.ready();
    heartbeat.trace(pong);
    health.received();
    vi.advanceTimersByTime(5 * 60_000);
    expect(read().connection).toBe("connected");

    heartbeat.trace(ping);
    vi.advanceTimersByTime(20_000);
    heartbeat.trace(ping);
    vi.advanceTimersByTime(10_000);
    expect(read()).toMatchObject({ connection: "reconnecting", lastReceivedAt: null });
    const expired = read().updatedAt;
    vi.advanceTimersByTime(10_000);
    expect(read()).toMatchObject({ connection: "reconnecting" });
    expect(read().updatedAt).not.toBe(expired);
    heartbeat.trace(pong);
    expect(read().connection).toBe("connected");

    heartbeat.trace(ping);
    heartbeat.disconnected("failed");
    vi.advanceTimersByTime(30_000);
    expect(read().connection).toBe("failed");
    heartbeat.close();
    heartbeat.trace(ping);
    heartbeat.ready();
    vi.advanceTimersByTime(30_000);
    expect(read().connection).toBe("failed");
  } finally {
    heartbeat.close();
    health.close();
    vi.useRealTimers();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("tracks current connection evidence and ignores completions from old connections", async () => {
  vi.useFakeTimers();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "askx-bridge-health-"));
  const supervisorPid = 500;
  const health = new FeishuHealth(directory, supervisorPid, "test-run");
  const read = () => JSON.parse(fs.readFileSync(path.join(directory, "bridge-health-500.json"), "utf8"));
  let resolveReply;
  const message = {
    create: async () => ({ code: 0, data: { message_id: "created" } }),
    reply: () => new Promise(resolve => { resolveReply = resolve; }),
    patch: async () => { throw new Error("card update failed"); },
  };
  try {
    expect(read()).toMatchObject({ pid: supervisorPid, runId: "test-run", connection: "connecting", lastReceivedAt: null, lastSentAt: null, sendFailed: false });
    health.setConnection("connected");
    health.received();
    expect(read().lastReceivedAt).toEqual(expect.any(String));
    expect(await message.create()).toEqual({ code: 0, data: { message_id: "created" } });
    health.observeSends(message);
    await message.create();
    expect(read().lastSentAt).toEqual(expect.any(String));
    await expect(message.patch()).rejects.toThrow("card update failed");
    expect(read().sendFailed).toBe(true);
    const oldReply = message.reply();
    health.setConnection("reconnecting");
    health.setConnection("connected");
    resolveReply({ code: 0, data: { message_id: "old-reply" } });
    await oldReply;
    expect(read()).toMatchObject({ connection: "connected", lastReceivedAt: null, lastSentAt: null, sendFailed: false });
    const previousTimestamp = read().updatedAt;
    vi.advanceTimersByTime(10_000);
    expect(read().updatedAt).not.toBe(previousTimestamp);
    health.close();
    health.received();
    expect(fs.existsSync(health.file)).toBe(false);
  } finally {
    health.close();
    vi.useRealTimers();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
