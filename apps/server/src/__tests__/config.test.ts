import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";

describe("server config", () => {
  it("仅在设置正整数时启用 OpenCode 空闲回收", () => {
    const env = { SIMPLERCP_FAKE_AGENT_RUNTIME: "true" };
    expect(loadConfig(env).agent?.openCodeIdleMs).toBeUndefined();
    expect(loadConfig({ ...env, SIMPLERCP_OPENCODE_IDLE_MS: "300000" }).agent?.openCodeIdleMs).toBe(300000);
    for (const value of ["", "0", "-1", "1.5", "abc", "Infinity"]) {
      expect(() => loadConfig({ ...env, SIMPLERCP_OPENCODE_IDLE_MS: value })).toThrow("SIMPLERCP_OPENCODE_IDLE_MS");
    }
  });
  it("MiniMax 深判和 Agent 配置读取独立环境变量", () => {
    const config = loadConfig({ CONFLICT_GUARD: "full", SIMPLERCP_AGENT_PROVIDER: "minimax", MINIMAX_API_KEY: "minimax-credential", MINIMAX_BASE_URL: "https://api.minimax.io/v1", MINIMAX_MODEL: "MiniMax-M3", DEEPSEEK_API_KEY: "deepseek-credential" });
    expect(config.agent).toEqual({ provider: "minimax", apiKey: "minimax-credential", baseUrl: "https://api.minimax.io/v1", model: "MiniMax-M3", openCodePort: 4096, runTimeoutMs: 600000, maxConcurrentRuns: 3, activityConfig: { waitingMs: 20000, stalledMs: 60000 } });
    expect(config.conflictGuard?.adjudication?.settings).toMatchObject({ deep: "minimax", version: "adjudication-v2", t2Reasoning: true, t3Reasoning: true });
    expect(config.conflictGuard?.adjudication?.minimax).toEqual({ apiKey: "minimax-credential", baseUrl: "https://api.minimax.io/v1", model: "MiniMax-M3", jsonMode: true, temperature: 0 });
    expect(loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", CONFLICT_GUARD: "full", CONFLICT_GUARD_DEEP_JUDGE: "deepseek" }).conflictGuard?.adjudication?.settings?.deep).toBe("deepseek");
    expect(() => loadConfig({ SIMPLERCP_AGENT_PROVIDER: "unknown" })).toThrow("SIMPLERCP_AGENT_PROVIDER");
  });
  it("uses stable local defaults when no environment variables are set", () => {
    expect(loadConfig({ MINIMAX_API_KEY: "configured-key" }, "/srv/simplercp")).toEqual({
      port: 4000,
      host: "127.0.0.1",
      publicOrigin: "http://127.0.0.1:5173",
      dataDir: "/srv/simplercp/.simplercp-data",
      workspacesDir: "/srv/simplercp/.simplercp-data/workspaces",
      importRoots: undefined,
      demoProjectRoot: "/srv/simplercp/demo/workspace",
      terminalEnabled: true,
      fakeAgentRuntime: false,
      knowledge: "off",
      sensitiveValues: ["configured-key"],
      conflictGuard: {
        mode: "off",
        arbitration: "owner",
        intentInjection: true,
        idleMs: 1_500,
        cursorLeaveLines: 3,
        maxBatchDurationMs: 5_000,
        activeIdleMs: 600_000,
        cursorDebounceMs: 200,
        bodyUnrelatedMaxAdjacentLines: 3,
        judgementFrameMs: 200,
        maxJudgementsPerFrame: 20
      },
      agent: {
        provider: "minimax",
        apiKey: "configured-key",
        baseUrl: "https://api.minimaxi.com/v1",
        model: "MiniMax-M3",
        openCodePort: 4096,
        runTimeoutMs: 600_000,
        maxConcurrentRuns: 3,
        activityConfig: { waitingMs: 20000, stalledMs: 60000 }
      }
    });
  });

  it("loads deployment settings from environment", () => {
    expect(
      loadConfig({
        PORT: "4500",
        SIMPLERCP_HOST: "0.0.0.0",
        SIMPLERCP_PUBLIC_URL: "https://code.example.com",
        SIMPLERCP_DATA_DIR: "/srv/simplercp-data",
        SIMPLERCP_TERMINAL_ENABLED: "false",
        SIMPLERCP_GUARD_LLM_MODE: "auto",
        AGENT_LLM_PROVIDER: "deepseek",
        DEEPSEEK_API_KEY: "configured-key",
        DEEPSEEK_BASE_URL: "https://models.example.com/v1",
        DEEPSEEK_MODEL: "DeepSeek-V4-Flash"
      }, "/srv/simplercp")
    ).toEqual({
      port: 4500,
      host: "0.0.0.0",
      publicOrigin: "https://code.example.com",
      dataDir: "/srv/simplercp-data",
      workspacesDir: "/srv/simplercp-data/workspaces",
      importRoots: undefined,
      demoProjectRoot: path.resolve("/srv/simplercp/demo/workspace"),
      terminalEnabled: false,
      guardLlmMode: "auto",
      fakeAgentRuntime: false,
      knowledge: "off",
      sensitiveValues: ["configured-key"],
      conflictGuard: {
        mode: "off",
        arbitration: "owner",
        intentInjection: true,
        idleMs: 1_500,
        cursorLeaveLines: 3,
        maxBatchDurationMs: 5_000,
        activeIdleMs: 600_000,
        cursorDebounceMs: 200,
        bodyUnrelatedMaxAdjacentLines: 3,
        judgementFrameMs: 200,
        maxJudgementsPerFrame: 20
      },
      agent: {
        provider: "deepseek",
        apiKey: "configured-key",
        baseUrl: "https://models.example.com/v1",
        model: "DeepSeek-V4-Flash",
        openCodePort: 4096,
        runTimeoutMs: 600_000,
        maxConcurrentRuns: 3,
        activityConfig: { waitingMs: 20_000, stalledMs: 60_000 }
      }
    });
  });

  it("rejects a relative data directory", () => {
    expect(() =>
      loadConfig({ SIMPLERCP_DATA_DIR: "runtime-data" }, "/srv/simplercp")
    ).toThrow("SIMPLERCP_DATA_DIR must be an absolute path");
  });

  it("rejects an invalid conflict guard mode", () => {
    expect(() => loadConfig({ CONFLICT_GUARD: "invalid" })).toThrow(
      "CONFLICT_GUARD must be off, observe, rules, or full"
    );
  });

  it("读取相邻行参数并拒绝无效数值", () => {
    const env = { SIMPLERCP_FAKE_AGENT_RUNTIME: "true" };
    expect(loadConfig({ ...env, CONFLICT_GUARD_BODY_ADJACENT_LINES: "5" }).conflictGuard?.bodyUnrelatedMaxAdjacentLines).toBe(5);
    expect(loadConfig({ ...env, CONFLICT_GUARD_BODY_ADJACENT_LINES: "0" }).conflictGuard?.bodyUnrelatedMaxAdjacentLines).toBe(0);
    for (const value of ["-1", "1.5", "abc"]) expect(() => loadConfig({ CONFLICT_GUARD_BODY_ADJACENT_LINES: value })).toThrow();
  });
  it("活动提示与判定队列参数必须为正整数且停滞时间大于等待时间", () => {
    const env = { SIMPLERCP_FAKE_AGENT_RUNTIME: "true" };
    expect(loadConfig({ ...env, SIMPLERCP_AGENT_WAITING_MS: "1000", SIMPLERCP_AGENT_STALLED_MS: "2000", CONFLICT_GUARD_MAX_JUDGEMENTS_PER_FRAME: "7" }).agent?.activityConfig).toEqual({ waitingMs: 1000, stalledMs: 2000 });
    expect(loadConfig({ ...env, CONFLICT_GUARD_MAX_JUDGEMENTS_PER_FRAME: "7" }).conflictGuard?.maxJudgementsPerFrame).toBe(7);
    for (const value of ["0", "-1", "abc", "1.5"]) {
      expect(() => loadConfig({ SIMPLERCP_AGENT_WAITING_MS: value })).toThrow();
      expect(() => loadConfig({ CONFLICT_GUARD_MAX_JUDGEMENTS_PER_FRAME: value })).toThrow();
    }
    expect(() => loadConfig({ SIMPLERCP_AGENT_WAITING_MS: "2000", SIMPLERCP_AGENT_STALLED_MS: "1000" })).toThrow();
  });

  it("rejects an invalid terminal setting", () => {
    expect(() =>
      loadConfig({ MINIMAX_API_KEY: "configured", SIMPLERCP_TERMINAL_ENABLED: "disabled" }, "/srv/simplercp")
    ).toThrow("SIMPLERCP_TERMINAL_ENABLED must be true or false");
  });

  it("rejects an invalid Guard model mode", () => {
    expect(() => loadConfig({ SIMPLERCP_GUARD_LLM_MODE: "sometimes" })).toThrow(
      "SIMPLERCP_GUARD_LLM_MODE must be off, suggest, or auto"
    );
  });

  it("rejects an invalid Agent concurrency limit", () => {
    expect(() => loadConfig({ SIMPLERCP_AGENT_MAX_CONCURRENT_RUNS: "0" }, "/srv/simplercp"))
      .toThrow("SIMPLERCP_AGENT_MAX_CONCURRENT_RUNS must be a positive integer");
  });

  it("校验并发数量与活动提示时间", () => {
    expect(loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", SIMPLERCP_AGENT_WAITING_MS: "1000", SIMPLERCP_AGENT_STALLED_MS: "2000" }).agent?.activityConfig).toEqual({ waitingMs: 1000, stalledMs: 2000 });
    for (const value of ["0", "-1", "abc", "1.5"]) {
      expect(() => loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", SIMPLERCP_AGENT_WAITING_MS: value })).toThrow();
      expect(() => loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", SIMPLERCP_AGENT_MAX_CONCURRENT_RUNS: value })).toThrow();
    }
    expect(() => loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", SIMPLERCP_AGENT_WAITING_MS: "2000", SIMPLERCP_AGENT_STALLED_MS: "1000" })).toThrow("必须大于");
  });

  it("does not read knowledge model settings when knowledge is off", () => {
    expect(() => loadConfig({ AGENT_LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "configured", KNOWLEDGE: "off", KNOWLEDGE_LLM_PROVIDER: "invalid", MINIMAX_BASE_URL: "not-a-url" })).not.toThrow();
  });

  it("uses defaults for blank optional paths and validates workspace and import paths", () => {
    const config = loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", SIMPLERCP_DATA_DIR: "", SIMPLERCP_WORKSPACES_DIR: "", SIMPLERCP_IMPORT_ROOTS: "" }, "/srv/simplercp");
    expect(config.dataDir).toBe("/srv/simplercp/.simplercp-data");
    expect(config.workspacesDir).toBe("/srv/simplercp/.simplercp-data/workspaces");
    expect(config.importRoots).toBeUndefined();
    expect(() => loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", SIMPLERCP_WORKSPACES_DIR: "relative" })).toThrow("absolute path");
    expect(() => loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", SIMPLERCP_IMPORT_ROOTS: "relative" })).toThrow("absolute paths");
    expect(loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", SIMPLERCP_IMPORT_ROOTS: "/srv/imports,/srv/examples" }).importRoots).toEqual(["/srv/imports", "/srv/examples"]);
  });

  it("parses the knowledge feature mode and rejects invalid values", () => {
    expect(loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE: "capture" }).knowledge).toBe("capture");
    expect(loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE: "inject" }).knowledge).toBe("inject");
    expect(loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE: "full" }).knowledge).toBe("full");
    expect(() => loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE: "invalid" })).toThrow("KNOWLEDGE must be one of off, capture, inject, full");
  });

  it("reads extra correction terms for knowledge capture", () => {
    expect(loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE: "full" }).captureConfig).toBeUndefined();
    expect(loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE: "full", KNOWLEDGE_CORRECTION_TERMS: " 改, 不对 ,don't,改,, " }).captureConfig).toEqual({ correctionTerms: ["改", "不对", "don't"] });
    expect(loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE_CORRECTION_TERMS: "改" }).captureConfig).toBeUndefined();
  });

  it("selects MiniMax for knowledge calls when its key is configured", () => {
    expect(loadConfig({ KNOWLEDGE: "full", MINIMAX_API_KEY: "configured", MINIMAX_BASE_URL: "https://api.minimaxi.com/v1" }).knowledgeLlm).toEqual({
      provider: "minimax", apiKey: "configured", baseUrl: "https://api.minimaxi.com/v1", model: "MiniMax-M3", recapTimeoutMs: 120_000
    });
    expect(loadConfig({ AGENT_LLM_PROVIDER: "deepseek", KNOWLEDGE: "full", DEEPSEEK_API_KEY: "configured" }).knowledgeLlm).toMatchObject({ provider: "deepseek", apiKey: "configured" });
    expect(() => loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE: "full", KNOWLEDGE_LLM_PROVIDER: "invalid" })).toThrow("KNOWLEDGE_LLM_PROVIDER must be minimax or deepseek");
    expect(loadConfig({SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE: "full", KNOWLEDGE_RECAP_TIMEOUT_MS: "180000"}).knowledgeLlm?.recapTimeoutMs).toBe(180000);
    expect(() => loadConfig({SIMPLERCP_FAKE_AGENT_RUNTIME: "true", KNOWLEDGE: "full", KNOWLEDGE_RECAP_TIMEOUT_MS: "0"})).toThrow("KNOWLEDGE_RECAP_TIMEOUT_MS");
  });

  it("requires the selected provider key and accepts a separate Agent model", () => {
    expect(() => loadConfig({ DEEPSEEK_API_KEY: "configured" })).toThrow("MINIMAX_API_KEY is required");
    expect(() => loadConfig({ AGENT_LLM_PROVIDER: "deepseek", MINIMAX_API_KEY: "configured" })).toThrow("DEEPSEEK_API_KEY is required");
    expect(loadConfig({ MINIMAX_API_KEY: "configured", AGENT_MINIMAX_MODEL: "MiniMax-M2.1" }).agent?.model).toBe("MiniMax-M2.1");
  });

  it("loads Agent adjudication strategies and reasoning settings", () => {
    const config = loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", CONFLICT_GUARD: "full", CONFLICT_GUARD_T2_STRATEGY: "G3", CONFLICT_GUARD_T3_STRATEGY: "G2", CONFLICT_GUARD_T2_REASONING: "true", CONFLICT_GUARD_T3_REASONING: "false" });
    expect(config.conflictGuard?.adjudication?.settings).toMatchObject({ t2Strategy: "G3", t3Strategy: "G2", t2Reasoning: true, t3Reasoning: false });
    expect(() => loadConfig({ CONFLICT_GUARD: "full", CONFLICT_GUARD_T2_STRATEGY: "G9" })).toThrow();
    expect(() => loadConfig({ CONFLICT_GUARD: "full", CONFLICT_GUARD_T2_REASONING: "yes" })).toThrow();
  });

  it("G3a 使用 pair-v5 快判标准、自适应推理与 30 秒深判时限", () => {
    const config = loadConfig({ SIMPLERCP_FAKE_AGENT_RUNTIME: "true", CONFLICT_GUARD: "full", CONFLICT_GUARD_STRATEGY: "G3a" });
    expect(config.conflictGuard?.adjudication?.settings).toMatchObject({ strategy: "G3a", promptVersion: "pair-v5", inputVersion: "declaration-evidence-v1", reasoning: true, deepDeadlineMs: 30_000 });
  });
});
