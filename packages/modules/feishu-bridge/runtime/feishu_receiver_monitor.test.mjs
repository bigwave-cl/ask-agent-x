import { expect, test, vi } from "vitest";
import { monitorFeishuReceiver } from "./feishu_receiver_monitor.mjs";

function fixture() {
  const callbacks = {
    probe: vi.fn().mockResolvedValue("clear"),
    acquire: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    resume: vi.fn().mockResolvedValue(undefined),
    setOwnershipUnknown: vi.fn(),
  };
  return { callbacks, stop: monitorFeishuReceiver(callbacks) };
}

test("unknown probe results back off without pausing the current Feishu connection", async () => {
  vi.useFakeTimers();
  const { callbacks, stop } = fixture();
  try {
    callbacks.probe.mockResolvedValueOnce("unknown").mockRejectedValueOnce(new Error("RPC timeout"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(callbacks.setOwnershipUnknown).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(callbacks.probe).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(callbacks.probe).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(callbacks.setOwnershipUnknown).toHaveBeenLastCalledWith(false);
    expect(callbacks.pause).not.toHaveBeenCalled();
    expect(callbacks.acquire).not.toHaveBeenCalled();
  } finally {
    await stop();
    vi.useRealTimers();
  }
});

test("a confirmed conflict pauses Feishu, and a failed takeover recovers on retry", async () => {
  vi.useFakeTimers();
  const { callbacks, stop } = fixture();
  try {
    callbacks.probe.mockResolvedValue("conflict");
    callbacks.acquire.mockRejectedValueOnce(new Error("temporary failure"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(callbacks.pause).toHaveBeenCalledBefore(callbacks.acquire);
    expect(callbacks.resume).not.toHaveBeenCalled();
    expect(callbacks.setOwnershipUnknown).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(callbacks.acquire).toHaveBeenCalledTimes(2);
    expect(callbacks.resume).toHaveBeenCalledTimes(1);
    expect(callbacks.pause).toHaveBeenCalledTimes(1);
    expect(callbacks.setOwnershipUnknown).toHaveBeenLastCalledWith(false);
  } finally {
    await stop();
    vi.useRealTimers();
  }
});

test("shutdown joins a takeover in progress and never resumes the socket", async () => {
  vi.useFakeTimers();
  const { callbacks, stop } = fixture();
  let completeTakeover;
  const takeover = new Promise(resolve => { completeTakeover = resolve; });
  try {
    callbacks.probe.mockResolvedValue("conflict");
    callbacks.acquire.mockReturnValue(takeover);
    await vi.advanceTimersByTimeAsync(60_000);
    let stopped = false;
    const shutdown = stop().then(() => { stopped = true; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(callbacks.acquire).toHaveBeenCalledTimes(1);
    expect(stopped).toBe(false);
    completeTakeover();
    await shutdown;
    expect(callbacks.resume).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(callbacks.probe).toHaveBeenCalledTimes(1);
  } finally {
    completeTakeover();
    await stop();
    vi.useRealTimers();
  }
});
