import fs from "node:fs";
import path from "node:path";

/** 根据 SDK 实际发出的 Ping 等待 Pong，沿用飞书动态下发的心跳间隔。 */
export function observeFeishuSocketHeartbeat(health, replyTimeoutMs = 30_000) {
  let timer;
  let expired = false;
  let closed = false;
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    expired = false;
  };
  return {
    trace([scope, event] = []) {
      if (closed || scope !== "[ws]") return;
      if (event === "ping success" && timer === undefined && !expired) {
        timer = setTimeout(() => {
          timer = undefined;
          expired = true;
          health?.setConnection("reconnecting");
        }, replyTimeoutMs);
        timer.unref();
      } else if (event === "update wsConfig with pong data") {
        if (expired) health?.setConnection("connected");
        clear();
      }
    },
    disconnected(connection) {
      if (closed) return;
      clear();
      health?.setConnection(connection);
    },
    ready() {
      if (!closed && !expired) health?.setConnection("connected");
    },
    close() {
      closed = true;
      clear();
    },
  };
}

/** 在当前连接周期记录真实收发结果，并定期刷新进程心跳。 */
export class FeishuHealth {
  constructor(directory, supervisorPid, runId) {
    this.file = path.join(directory, `bridge-health-${supervisorPid}.json`);
    this.temporary = `${this.file}.${process.pid}.tmp`;
    this.connectionGeneration = 0;
    this.sendSequence = 0;
    this.lastCompletedSend = 0;
    this.closed = false;
    this.snapshot = { pid: supervisorPid, runId, connection: "connecting", lastReceivedAt: null, lastSentAt: null, sendFailed: false, ownershipUnknown: false };
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.publish();
    this.timer = setInterval(() => this.publish(), 10_000);
    this.timer.unref();
  }

  /** SDK 连接周期变化后需要重新确认收发。 */
  setConnection(connection) {
    if (this.closed || connection === this.snapshot.connection) return;
    this.connectionGeneration++;
    Object.assign(this.snapshot, { connection, lastReceivedAt: null, lastSentAt: null, sendFailed: false });
    this.publish();
  }

  setOwnershipUnknown(ownershipUnknown) {
    if (this.closed || this.snapshot.ownershipUnknown === ownershipUnknown) return;
    this.snapshot.ownershipUnknown = ownershipUnknown;
    this.publish();
  }

  received() {
    if (this.closed || this.snapshot.connection !== "connected") return;
    this.snapshot.lastReceivedAt = new Date().toISOString();
    this.publish();
  }

  /** 监测消息创建、回复和卡片更新，保持 SDK 响应及异常契约。 */
  observeSends(message) {
    for (const name of ["create", "reply", "patch"]) {
      const original = message[name].bind(message);
      message[name] = async (...args) => {
        const generation = this.connectionGeneration;
        const sequence = ++this.sendSequence;
        let success = false;
        try {
          const result = await original(...args);
          success = result?.code === 0 && (name === "patch" || Boolean(result?.data?.message_id));
          return result;
        } finally {
          this.recordSend(generation, sequence, success);
        }
      };
    }
  }

  /** 忽略旧连接或比已完成请求更早发起的结果。 */
  recordSend(generation, sequence, success) {
    if (this.closed || this.snapshot.connection !== "connected" || generation !== this.connectionGeneration || sequence <= this.lastCompletedSend) return;
    this.lastCompletedSend = sequence;
    this.snapshot.sendFailed = !success;
    if (success) this.snapshot.lastSentAt = new Date().toISOString();
    this.publish();
  }

  publish() {
    try {
      fs.writeFileSync(this.temporary, JSON.stringify({ ...this.snapshot, updatedAt: new Date().toISOString() }), { mode: 0o600 });
      fs.renameSync(this.temporary, this.file);
      this.writeFailed = false;
    } catch {
      if (!this.writeFailed) console.error("[bridge] Could not publish Feishu health");
      this.writeFailed = true;
    }
  }

  close() {
    if (this.closed) return;
    clearInterval(this.timer);
    this.closed = true;
    try {
      fs.rmSync(this.file, { force: true });
      fs.rmSync(this.temporary, { force: true });
    } catch {
      console.error("[bridge] Could not remove Feishu health snapshot");
    }
  }
}
