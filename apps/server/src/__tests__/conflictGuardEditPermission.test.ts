import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../createApp.js";
import { createTestWorkspace } from "./testWorkspace.js";

// createApp 把 conflict guard 模式映射为传给 OpenCode 的 editPermission。
// 这里只包住 createOpenCodeRuntime 以观察实参，产品代码保持不变。
const { editPermissions } = vi.hoisted(() => ({ editPermissions: [] as Array<"allow" | "ask" | undefined> }));
vi.mock("../agent/openCodeRuntime.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/openCodeRuntime.js")>();
  return {
    ...actual,
    createOpenCodeRuntime: (...args: Parameters<typeof actual.createOpenCodeRuntime>) => {
      editPermissions.push(args[0].editPermission);
      return actual.createOpenCodeRuntime(...args);
    }
  };
});

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

for (const [mode, expected] of [["off", "allow"], ["observe", "allow"], ["rules", "ask"], ["full", "ask"]] as const) {
  it(`maps conflict guard mode ${mode} to OpenCode editPermission ${expected}`, async () => {
    editPermissions.length = 0;
    const root = await createTestWorkspace(`edit-permission-${mode}-`);
    roots.push(root);
    const demoRoot = path.join(root, "demo");
    await fs.mkdir(demoRoot, { recursive: true });
    const app = await createApp({
      port: 0,
      host: "127.0.0.1",
      publicOrigin: "http://127.0.0.1:5173",
      dataDir: path.join(root, "data"),
      demoProjectRoot: demoRoot,
      terminalEnabled: false,
      fakeAgentRuntime: true,
      conflictGuard: { mode, idleMs: 1500, cursorLeaveLines: 3, maxBatchDurationMs: 5000, activeIdleMs: 600000, cursorDebounceMs: 200 }
    });
    try {
      expect(editPermissions).toEqual([expected]);
    } finally {
      await app.locals.agentRuns.dispose();
      await app.locals.runtimeManager.dispose();
    }
  });
}
