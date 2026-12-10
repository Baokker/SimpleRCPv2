import path from "node:path";
import type { GuardLlmMode } from "@simplercp/shared";
import { fileURLToPath } from "node:url";
import type { ProjectConflictGuardConfig } from "./conflictGuard/projectConflictGuard.js";
import { defaultAdjudicationConfig, validateAdjudicationConfig, defaultRoutingConfig, validateBodyUnrelatedMaxAdjacentLines } from "@simplercp/conflict-guard";

const defaultRepositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));

export interface ServerConfig {
  port: number;
  host: string;
  publicOrigin: string;
  dataDir: string;
  workspacesDir?: string;
  demoProjectRoot: string;
  terminalEnabled?: boolean;
  guardMode?: "full" | "human-only" | "native" | "off";
  guardLlmMode?: GuardLlmMode;
  guardApprovalTimeoutMs?: number;
  guardLlmTimeoutMs?: number;
  fakeAgentRuntime?: boolean;
  sensitiveValues?: string[];
  conflictGuard?: ProjectConflictGuardConfig;
  knowledge?: KnowledgeMode;
  knowledgeRecordEvents?: boolean;
  captureConfig?: import("@simplercp/knowledge").CaptureConfigInput;
  knowledgeLlm?: {
    provider: "minimax" | "deepseek";
    apiKey?: string;
    baseUrl: string;
    model: string;
    recapTimeoutMs?: number;
  };
  importRoots?: string[];
  agent?: {
    provider?: "deepseek" | "minimax";
    apiKey?: string;
    baseUrl: string;
    model: string;
    openCodePort?: number;
    openCodeIdleMs?: number;
    runTimeoutMs?: number;
    maxConcurrentRuns?: number;
    activityConfig?: { waitingMs: number; stalledMs: number };
  };
}

export type KnowledgeMode = "off" | "capture" | "inject" | "full";

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  repositoryRoot = defaultRepositoryRoot
): ServerConfig {
  const port = Number(env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }

  const configuredDataDir = env.SIMPLERCP_DATA_DIR?.trim() || undefined;
  if (configuredDataDir && !path.isAbsolute(configuredDataDir)) {
    throw new Error("SIMPLERCP_DATA_DIR must be an absolute path");
  }

  const publicOrigin = env.SIMPLERCP_PUBLIC_URL ?? "http://127.0.0.1:5173";
  const publicUrl = new URL(publicOrigin);
  if (!["http:", "https:"].includes(publicUrl.protocol)) {
    throw new Error("SIMPLERCP_PUBLIC_URL must use http or https");
  }

  const llmProvider = env.SIMPLERCP_LLM_PROVIDER?.trim().toLowerCase();
  if (llmProvider && llmProvider !== "deepseek" && llmProvider !== "minimax") {
    throw new Error("SIMPLERCP_LLM_PROVIDER must be deepseek or minimax");
  }
  const configuredAgentProvider = env.SIMPLERCP_AGENT_PROVIDER?.trim();
  if (configuredAgentProvider && configuredAgentProvider !== "minimax" && configuredAgentProvider !== "deepseek") throw new Error("SIMPLERCP_AGENT_PROVIDER 必须为 minimax 或 deepseek");
  const agentProvider = env.AGENT_LLM_PROVIDER?.trim() || llmProvider || configuredAgentProvider || "minimax";
  if (agentProvider !== "minimax" && agentProvider !== "deepseek") throw new Error("AGENT_LLM_PROVIDER must be minimax or deepseek");
  const providerPrefix = agentProvider === "minimax" ? "MINIMAX" : "DEEPSEEK";
  const agentApiKey = env[`${providerPrefix}_API_KEY`]?.trim() || undefined;
  const agentBaseUrl = new URL(
    env[`${providerPrefix}_BASE_URL`]?.trim() || (agentProvider === "minimax" ? "https://api.minimaxi.com/v1" : "https://api.deepseek.com/v1")
  );
  const deepJudge = env.CONFLICT_GUARD_DEEP_JUDGE ?? env.CONFLICT_GUARD_DEEP ?? "minimax";
  if (!["minimax", "deepseek", "openai-compatible"].includes(deepJudge)) throw new Error("CONFLICT_GUARD_DEEP_JUDGE 必须为 minimax 或 deepseek");
  if (!["http:", "https:"].includes(agentBaseUrl.protocol)) {
    throw new Error(`${providerPrefix}_BASE_URL must use http or https`);
  }
  if (agentBaseUrl.username || agentBaseUrl.password || agentBaseUrl.search) throw new Error("模型地址不能包含认证信息与查询参数");
  const deepseekModel = env.DEEPSEEK_MODEL?.trim() || "deepseek-flash";
  const minimaxModel = env.MINIMAX_MODEL?.trim() || "MiniMax-M3";
  const agentModel = agentProvider === "minimax"
    ? (env.AGENT_MINIMAX_MODEL?.trim() || minimaxModel)
    : deepseekModel;
  const openCodePort = Number(env.SIMPLERCP_OPENCODE_PORT ?? 4096);
  if (!Number.isInteger(openCodePort) || openCodePort < 1 || openCodePort > 65_535) {
    throw new Error("SIMPLERCP_OPENCODE_PORT must be an integer between 1 and 65535");
  }
  const runTimeoutMs = Number(env.SIMPLERCP_AGENT_RUN_TIMEOUT_MS ?? 600_000);
  if (!Number.isInteger(runTimeoutMs) || runTimeoutMs < 1) {
    throw new Error("SIMPLERCP_AGENT_RUN_TIMEOUT_MS must be a positive integer");
  }
  const maxConcurrentRuns = Number(env.SIMPLERCP_AGENT_MAX_CONCURRENT_RUNS ?? 3);
  if (!Number.isInteger(maxConcurrentRuns) || maxConcurrentRuns < 1) {
    throw new Error("SIMPLERCP_AGENT_MAX_CONCURRENT_RUNS must be a positive integer");
  }
  const terminalEnabled = readBoolean(
    env.SIMPLERCP_TERMINAL_ENABLED,
    "SIMPLERCP_TERMINAL_ENABLED",
    true
  );
  const guardMode = env.SIMPLERCP_GUARD_MODE ?? "full";
  if (!["full", "human-only", "native", "off"].includes(guardMode)) {
    throw new Error("SIMPLERCP_GUARD_MODE must be full, human-only, native, or off");
  }
  const guardLlmMode = env.SIMPLERCP_GUARD_LLM_MODE?.trim() || undefined;
  if (guardLlmMode !== undefined && !["off", "suggest", "auto"].includes(guardLlmMode)) {
    throw new Error("SIMPLERCP_GUARD_LLM_MODE must be off, suggest, or auto");
  }
  const guardApprovalTimeoutMs = Number(env.SIMPLERCP_GUARD_APPROVAL_TIMEOUT_MS ?? 120_000);
  if (!Number.isInteger(guardApprovalTimeoutMs) || guardApprovalTimeoutMs < 1) {
    throw new Error("SIMPLERCP_GUARD_APPROVAL_TIMEOUT_MS must be a positive integer");
  }
  const guardLlmTimeoutMs = Number(env.SIMPLERCP_GUARD_LLM_TIMEOUT_MS ?? 15_000);
  if (!Number.isInteger(guardLlmTimeoutMs) || guardLlmTimeoutMs < 1) {
    throw new Error("SIMPLERCP_GUARD_LLM_TIMEOUT_MS must be a positive integer");
  }
  const fakeAgentRuntime = readBoolean(
    env.SIMPLERCP_FAKE_AGENT_RUNTIME,
    "SIMPLERCP_FAKE_AGENT_RUNTIME",
    false
  );
  const knowledge = readKnowledgeMode(env.KNOWLEDGE);
  const knowledgeLlm = knowledge === "off" ? undefined : readKnowledgeLlm(env);
  // Extra wording that marks a follow-up prompt as a correction; the engine default applies when unset.
  const correctionTerms = !env.KNOWLEDGE_CORRECTION_TERMS?.trim()
    ? undefined
    : [...new Set(env.KNOWLEDGE_CORRECTION_TERMS.split(",").map((value) => value.trim()).filter(Boolean))];
  const conflictGuardMode = env.CONFLICT_GUARD ?? "off";
  if (!(["off", "observe", "rules", "full"] as const).includes(conflictGuardMode as never)) {
    throw new Error("CONFLICT_GUARD must be off, observe, rules, or full");
  }
  const deepseekBaseUrl = conflictGuardMode === "full" ? readAdjudicationUrl(env.DEEPSEEK_BASE_URL, "https://api.deepseek.com/v1") : undefined;
  const minimaxBaseUrl = conflictGuardMode === "full" ? readAdjudicationUrl(env.MINIMAX_BASE_URL, "https://api.minimax.io/v1") : undefined;
  const importRoots = !env.SIMPLERCP_IMPORT_ROOTS?.trim()
    ? undefined
    : env.SIMPLERCP_IMPORT_ROOTS.split(",").map((value) => value.trim()).filter(Boolean);
  if (importRoots?.some((root) => !path.isAbsolute(root))) throw new Error("SIMPLERCP_IMPORT_ROOTS must contain absolute paths");
  const dataDir = configuredDataDir ?? path.resolve(repositoryRoot, ".simplercp-data");
  const workspacesDir = env.SIMPLERCP_WORKSPACES_DIR?.trim() || path.join(dataDir, "workspaces");
  if (!path.isAbsolute(workspacesDir)) throw new Error("SIMPLERCP_WORKSPACES_DIR must be an absolute path");
  const conflictGuardStrategy = (env.CONFLICT_GUARD_STRATEGY ?? "G3") as typeof defaultAdjudicationConfig.strategy;

  const config: ServerConfig = {
    port,
    host: env.SIMPLERCP_HOST ?? "127.0.0.1",
    publicOrigin: publicUrl.origin,
    dataDir,
    workspacesDir,
    importRoots,
    demoProjectRoot: path.resolve(repositoryRoot, "demo/workspace"),
    terminalEnabled,
    ...(guardLlmMode ? { guardLlmMode: guardLlmMode as GuardLlmMode } : {}),
    fakeAgentRuntime,
    sensitiveValues: Object.entries(env).filter(([name, value]) => /(?:KEY|TOKEN|SECRET)(?:_|$)/i.test(name) && value).map(([, value]) => value!),
    knowledge,
    ...(knowledge !== "off" ? { knowledgeRecordEvents: readBoolean(env.KNOWLEDGE_RECORD_EVENTS, "KNOWLEDGE_RECORD_EVENTS", true) } : {}),
    ...(knowledgeLlm ? { knowledgeLlm } : {}),
    ...(knowledge !== "off" && correctionTerms ? { captureConfig: { correctionTerms } } : {}),
    conflictGuard: {
      mode: conflictGuardMode as ProjectConflictGuardConfig["mode"],
      idleMs: 1_500,
      cursorLeaveLines: 3,
      maxBatchDurationMs: 5_000,
      activeIdleMs: 600_000,
      cursorDebounceMs: 200,
      bodyUnrelatedMaxAdjacentLines: validateBodyUnrelatedMaxAdjacentLines(Number(env.CONFLICT_GUARD_BODY_ADJACENT_LINES ?? defaultRoutingConfig.bodyUnrelatedMaxAdjacentLines)),
      judgementFrameMs: positiveInteger(env.CONFLICT_GUARD_JUDGEMENT_FRAME_MS, "CONFLICT_GUARD_JUDGEMENT_FRAME_MS", defaultRoutingConfig.judgementFrameMs),
      maxJudgementsPerFrame: positiveInteger(env.CONFLICT_GUARD_MAX_JUDGEMENTS_PER_FRAME, "CONFLICT_GUARD_MAX_JUDGEMENTS_PER_FRAME", defaultRoutingConfig.maxJudgementsPerFrame),
      arbitration: (() => { const mode = env.CONFLICT_GUARD_ARBITRATION ?? "owner"; if (!["owner", "all-human", "all-auto"].includes(mode)) throw new Error("CONFLICT_GUARD_ARBITRATION must be owner, all-human, or all-auto"); return mode as "owner" | "all-human" | "all-auto"; })(),
      intentInjection: (() => { const value = env.CONFLICT_GUARD_INTENT_INJECTION ?? "on"; if (!["on", "off"].includes(value)) throw new Error("CONFLICT_GUARD_INTENT_INJECTION must be on or off"); return value === "on"; })(),
      ...(conflictGuardMode === "full" ? { adjudication: {
        settings: validateAdjudicationConfig({ ...defaultAdjudicationConfig, strategy: conflictGuardStrategy, ...(conflictGuardStrategy === "G3a" ? { promptVersion: "pair-v5", reasoning: true, deepDeadlineMs: 30_000 } : {}), threshold: Number(env.CONFLICT_GUARD_THRESHOLD ?? defaultAdjudicationConfig.threshold), invariants: readBoolean(env.CONFLICT_GUARD_INVARIANTS, "CONFLICT_GUARD_INVARIANTS", true), deep: deepJudge, t2Strategy: (env.CONFLICT_GUARD_T2_STRATEGY ?? "G1") as "G1" | "G2" | "G3", t3Strategy: (env.CONFLICT_GUARD_T3_STRATEGY ?? "G1") as "G1" | "G2" | "G3", t2Reasoning: readBoolean(env.CONFLICT_GUARD_T2_REASONING, "CONFLICT_GUARD_T2_REASONING", true), t3Reasoning: readBoolean(env.CONFLICT_GUARD_T3_REASONING, "CONFLICT_GUARD_T3_REASONING", true) }),
        mode: (env.CONFLICT_GUARD_PROVIDER_MODE ?? "live") as "live" | "record" | "replay",
        cacheDirectory: path.resolve(repositoryRoot, "packages/conflict-guard/bench/model-cache"),
        jev: { apiKey: env.TYPESAFE_API_KEY, baseUrl: env.TYPESAFE_BASE_URL, proxyUrl: env.TYPESAFE_PROXY_URL },
        deepseek: { apiKey: env.DEEPSEEK_API_KEY, baseUrl: deepseekBaseUrl!, model: deepseekModel },
        minimax: { apiKey: env.MINIMAX_API_KEY, baseUrl: minimaxBaseUrl!, model: minimaxModel, jsonMode: readBoolean(env.MINIMAX_JSON_MODE, "MINIMAX_JSON_MODE", true), temperature: Number(env.MINIMAX_TEMPERATURE ?? 0) },
        ...(env.ADJUDICATION_COMPATIBLE_BASE_URL && env.ADJUDICATION_COMPATIBLE_MODEL ? { compatible: { apiKey: env.ADJUDICATION_COMPATIBLE_API_KEY, baseUrl: env.ADJUDICATION_COMPATIBLE_BASE_URL, model: env.ADJUDICATION_COMPATIBLE_MODEL } } : {})
      } } : {})
    },
    agent: {
      provider: agentProvider,
      apiKey: agentApiKey,
      baseUrl: agentBaseUrl.toString().replace(/\/$/, ""),
      model: agentModel,
      openCodePort,
      ...(env.SIMPLERCP_OPENCODE_IDLE_MS === undefined ? {} : { openCodeIdleMs: positiveInteger(env.SIMPLERCP_OPENCODE_IDLE_MS, "SIMPLERCP_OPENCODE_IDLE_MS", 1) }),
      runTimeoutMs,
      maxConcurrentRuns,
      activityConfig: {
        waitingMs: positiveInteger(env.SIMPLERCP_AGENT_WAITING_MS, "SIMPLERCP_AGENT_WAITING_MS", 20_000),
        stalledMs: positiveInteger(env.SIMPLERCP_AGENT_STALLED_MS, "SIMPLERCP_AGENT_STALLED_MS", 60_000)
      }
    }
  };
  Object.defineProperties(config, {
    guardMode: { value: guardMode, enumerable: env.SIMPLERCP_GUARD_MODE !== undefined },
    guardApprovalTimeoutMs: { value: guardApprovalTimeoutMs, enumerable: env.SIMPLERCP_GUARD_APPROVAL_TIMEOUT_MS !== undefined },
    guardLlmTimeoutMs: { value: guardLlmTimeoutMs, enumerable: env.SIMPLERCP_GUARD_LLM_TIMEOUT_MS !== undefined }
  });
  if (config.agent!.activityConfig!.stalledMs <= config.agent!.activityConfig!.waitingMs) throw new Error("SIMPLERCP_AGENT_STALLED_MS 必须大于 SIMPLERCP_AGENT_WAITING_MS");
  if (!agentApiKey && !fakeAgentRuntime) throw new Error(`${providerPrefix}_API_KEY is required for the Agent`);
  return config;
}

function positiveInteger(value: string | undefined, name: string, defaultValue: number) {
  const number = Number(value ?? defaultValue);
  if (!Number.isInteger(number) || number < 1) throw new Error(`${name} must be a positive integer`);
  return number;
}

function readKnowledgeLlm(env: NodeJS.ProcessEnv): NonNullable<ServerConfig["knowledgeLlm"]> {
  const minimaxApiKey = env.MINIMAX_API_KEY?.trim() || undefined;
  const knowledgeProvider = env.KNOWLEDGE_LLM_PROVIDER?.trim() || (minimaxApiKey ? "minimax" : "deepseek");
  if (knowledgeProvider !== "minimax" && knowledgeProvider !== "deepseek") throw new Error("KNOWLEDGE_LLM_PROVIDER must be minimax or deepseek");
  const knowledgeBaseUrl = knowledgeProvider === "minimax"
    ? new URL(env.MINIMAX_BASE_URL ?? "https://api.minimaxi.com/v1")
    : new URL(env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com/v1");
  if (!["http:", "https:"].includes(knowledgeBaseUrl.protocol)) throw new Error("Knowledge LLM base URL must use http or https");
  return {
    provider: knowledgeProvider,
    apiKey: knowledgeProvider === "minimax" ? minimaxApiKey : env.DEEPSEEK_API_KEY?.trim() || undefined,
    baseUrl: knowledgeBaseUrl.toString().replace(/\/$/, ""),
    model: knowledgeProvider === "minimax" ? (env.MINIMAX_MODEL?.trim() || "MiniMax-M3") : (env.DEEPSEEK_MODEL?.trim() || "deepseek-chat"),
    recapTimeoutMs: positiveInteger(env.KNOWLEDGE_RECAP_TIMEOUT_MS, "KNOWLEDGE_RECAP_TIMEOUT_MS", 120_000)
  };
}

function readKnowledgeMode(value: string | undefined): KnowledgeMode {
  const mode = value?.trim() || "off";
  if (mode === "off" || mode === "capture" || mode === "inject" || mode === "full") return mode;
  throw new Error("KNOWLEDGE must be one of off, capture, inject, full");
}

function readAdjudicationUrl(value: string | undefined, defaultUrl: string) {
  const url = new URL(value?.trim() || defaultUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search) throw new Error("模型地址必须使用 http 或 https，不能包含认证信息与查询参数");
  return url.toString().replace(/\/$/, "");
}

function readBoolean(
  value: string | undefined,
  name: string,
  defaultValue: boolean
) {
  if (value === undefined) return defaultValue;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be true or false`);
}
