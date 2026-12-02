/** 持有应用锁后持续核对接收权，探测和接管串行执行。 */
export function monitorFeishuReceiver({ probe, acquire, pause, resume, setOwnershipUnknown }) {
  let timer;
  let pending;
  let stopped = false;
  let paused = false;
  let retryDelay = 5_000;
  const check = async () => {
    try {
      const status = await probe();
      if (stopped) return;
      if (status === "unknown") throw new Error("Receiver ownership check is unavailable");
      if (status === "conflict") {
        setOwnershipUnknown(true);
        if (!paused) {
          paused = true;
          pause();
        }
        await acquire();
      }
      if (stopped) return;
      if (paused) {
        await resume();
        paused = false;
      }
      if (stopped) return;
      setOwnershipUnknown(false);
      retryDelay = 5_000;
      schedule(60_000);
    } catch {
      if (stopped) return;
      setOwnershipUnknown(true);
      schedule(retryDelay);
      retryDelay = Math.min(60_000, retryDelay * 2);
    }
  };
  const schedule = (delay) => {
    timer = setTimeout(() => { pending = check(); }, delay);
    timer.unref();
  };
  schedule(60_000);
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await pending;
  };
}
