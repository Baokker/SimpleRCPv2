import type { Decision, ZoneVerdict } from "../routing/classifier.js";
import type { ConflictGuardClock } from "../tracking/tracker.js";

export type GreyStrategy = "G0" | "G1" | "G2" | "G3" | "G3a" | "G4";
export type ProviderMode = "live" | "record" | "replay";
export type ProviderStatus = "success" | "timeout" | "failed" | "invalid-format" | "cancelled" | "cache-hit";
export interface AdjudicationInput {
  inputVersion?: "declaration-evidence-v1";
  point?: "T1" | "T2" | "T3";
  reasoning?: boolean;
  promptVersion: string;
  left: { actorKind: string; file: string; symbol: string; before: string; after: string };
  right: AdjudicationInput["left"];
  relationship: string;
  invariants: string;
  invariantCoverage?: { callers: boolean; tests: boolean; comments: boolean; usage: boolean };
  structuredEvidence?: {
    left: SymbolEvidence;
    right: SymbolEvidence;
    symbols?: Array<SymbolEvidence & { symbol: string }>;
    fourState?: FourStateEvidence;
  };
  syntax?: {
    left: { complete: boolean; reason?: string };
    right: { complete: boolean; reason?: string };
    deferred: boolean;
    batchClosed?: boolean;
  };
  local: { excludedRules: string[]; typecheck?: ZoneVerdict["typecheck"] };
}
export interface SymbolEvidence {
  signature: { before: string; after: string };
  status: { beforeExported: boolean; afterExported: boolean; deleted: boolean; becameNonExported: boolean };
  uses: Array<{ file: string; line: number; functionName: string; text: string }>;
}
export interface FourStateEvidence {
  baseline: { diagnostics: string[] };
  leftOnly: { diagnostics: string[] };
  rightOnly: { diagnostics: string[] };
  merged: { diagnostics: string[] };
  mergedOnlyDiagnostics: string[];
}
export interface JudgeResult {
  decision: Decision;
  confidence: number;
  latencyMs: number;
  raw: unknown;
  probabilities?: Record<Decision, number>;
  evidence?: Array<{ path: string; symbol: string; reason: string }>;
  userExplanation?: string;
  suggestedAction?: string;
  usage?: { inputTokens: number; outputTokens: number };
}
export interface FastJudge { name: string; model: string; cacheParameters?: Record<string, unknown>; judge(input: AdjudicationInput, signal: AbortSignal): Promise<JudgeResult> }
export interface DeepJudge { name: string; model: string; cacheParameters?: Record<string, unknown>; judge(input: AdjudicationInput, options: { reasoning: boolean }, signal: AbortSignal): Promise<JudgeResult> }
export interface ProviderCall {
  errorType?: string;
  point?: "T1" | "T2" | "T3";
  adapter: string;
  role?: "fast" | "deep";
  model: string;
  promptVersion: string;
  inputHash: string;
  cacheKey?: string;
  status: ProviderStatus;
  latencyMs: number;
  decision?: Decision;
  confidence?: number;
  usage?: JudgeResult["usage"];
  costUsd: number;
}
export interface ProviderSubscription {
  point?: "T1" | "T2" | "T3";
  role: "fast" | "deep";
  adapter: string;
  model: string;
  promptVersion: string;
  inputHash: string;
  cacheKey: string;
  occurrence: number;
  status: ProviderStatus;
  latencyMs: number;
  budgetMs: number;
}
export interface ModelVerdictMetadata {
  point?: "T1" | "T2" | "T3";
  strategy: GreyStrategy;
  source: "fast" | "deep" | "fallback";
  adapter?: string;
  model?: string;
  confidence?: number;
  latencyMs: number;
  status: "success" | "degraded";
  escalated: boolean;
  userExplanation: string;
  suggestedAction: string;
  inputHash: string;
  promptVersion: string;
}
export interface CachedCall { key: string; input: AdjudicationInput; call: ProviderCall; parameters?: Record<string, unknown>; result?: JudgeResult }
export interface ModelCache { get(key: string): Promise<CachedCall | undefined>; put(value: CachedCall): Promise<void> }
export interface AdjudicationConfig {
  inputVersion?: "declaration-evidence-v1";
  language?: "zh" | "en";
  version: string;
  promptVersion: string;
  strategy: GreyStrategy;
  fast: string;
  deep: string;
  fastModel: string;
  fastSamplingCount?: number;
  threshold: number;
  t1Strategy: "G2" | "G3" | "G3a";
  t2Strategy?: "G1" | "G2" | "G3";
  t3Strategy?: "G1" | "G2" | "G3";
  t2Reasoning?: boolean;
  t3Reasoning?: boolean;
  point?: "T1" | "T2" | "T3";
  reasoning?: boolean;
  contextLimit: number;
  topK: number;
  invariants: boolean;
  softDeadlineMs: number;
  hardDeadlineMs: number;
  deepDeadlineMs?: number;
  prices: { date: string; site?: string; currency?: string; fastCurrency?: string; usdPerCurrencyUnit?: number; deepCacheReadPerMillion?: number; fastInputPerMillion: number; fastOutputPerMillion: number; deepInputPerMillion: number; deepOutputPerMillion: number };
}
export interface AdjudicationDependencies {
  clock: ConflictGuardClock;
  config: AdjudicationConfig;
  mode: ProviderMode;
  fast: FastJudge;
  deep: DeepJudge;
  cache?: ModelCache;
  sensitiveValues?: string[];
  onCall?(call: ProviderCall): void;
  onSubscription?(subscription: ProviderSubscription): void;
  recordedSubscriptions?: readonly ProviderSubscription[];
  cacheReadRoles?: ReadonlySet<"fast" | "deep">;
  cacheMissAsFailure?: boolean;
  onError?(stage: "trace" | "cache"): void;
}
export class ProviderError extends Error {
  constructor(public readonly status: Exclude<ProviderStatus, "success" | "cache-hit">, message = `provider ${status}`, public readonly errorType = message) { super(message); }
}
