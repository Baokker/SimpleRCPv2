import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createProjectConflictGuard } from "../conflictGuard/projectConflictGuard.js";
import { createTestWorkspace } from "./testWorkspace.js";

// 记录论文中写明的限制：冲突检查内部异常时 persistGate 会 fail open。
// 这不是期望行为，只用于固定“降级后放行”的现状，防止论文描述与实现脱节。
it("fails open when degraded: persistGate allows the write after an internal error", async () => {
  const root = await createTestWorkspace("conflict-guard-degraded-");
  const guard = createProjectConflictGuard({
    projectId: path.basename(root),
    metadataPath: path.join(root, "metadata"),
    workspacePath: root,
    getRevision: () => 0,
    config: { mode: "rules", idleMs: 1500, cursorLeaveLines: 3, maxBatchDurationMs: 30_000, activeIdleMs: 600_000, cursorDebounceMs: 200 }
  })!;
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const pendingFile = vi.spyOn(guard.agentGuard, "pendingFile").mockImplementation(() => { throw new Error("agent guard unavailable"); });
  try {
    expect(guard.persistGate("src/checkout.ts")).toEqual({ allowed: true, reason: undefined });
    expect(guard.state()).toMatchObject({ degraded: true, degradedReason: "agent guard unavailable" });
  } finally {
    pendingFile.mockRestore();
    consoleError.mockRestore();
    await guard.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
