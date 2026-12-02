import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const entry = fileURLToPath(new URL("../src/runtime-entry.ts", import.meta.url));

test("exits when the runtime bundle is missing", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "askx-runtime-entry-"));
  try {
    const child = spawn(process.execPath, ["--experimental-strip-types", entry], {
      env: { ...process.env, ASKX_FEISHU_BRIDGE_BUNDLE: path.join(directory, "missing.mjs") },
      stdio: "ignore",
    });
    try {
      await expect(once(child, "exit")).resolves.toEqual([1, null]);
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("forwards worker readiness and preserves the worker after manager IPC disconnect", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "askx-runtime-entry-"));
  try {
    const mockBundle = path.join(directory, "fake-bundle.mjs");
    await writeFile(mockBundle, [
      'process.once("SIGTERM", () => process.exit(0));',
      'process.send({ type: "bridge-started" });',
      'setInterval(() => {}, 1000);',
    ].join("\n"));
    const child = spawn(process.execPath, ["--experimental-strip-types", entry], {
      env: { ...process.env, ASKX_FEISHU_BRIDGE_BUNDLE: mockBundle },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    try {
      await expect(once(child, "message")).resolves.toEqual([{ type: "bridge-started" }, undefined]);
      child.disconnect();
      await once(child, "disconnect");
      const exited = once(child, "exit");
      expect(child.kill("SIGTERM")).toBe(true);
      await expect(exited).resolves.toEqual([0, null]);
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
