import { expect, it } from "vitest";
import { agentInputRevision, changedAgentDependencies, classifyForPair, evaluateAgentChanges, selectAgentReverts, mergeAgentProposal, proposalFileChange, proposalSymbolKeys, symbolSignature } from "./agentGuard.js";
import { VirtualClock } from "../replay/clock.js";
import { MemoryFileProvider } from "../replay/files.js";
import { replayLibraries } from "../../scripts/replay-libs.ts";
import { ConflictGuardTracker } from "../tracking/tracker.js";
import { createSemanticIndex } from "../semantic/index.js";
import { mapSymbolChanges } from "../semantic/changes.js";
import { createAdjudicationService } from "../adjudication/service.js";
import { buildAdjudicationInput } from "../adjudication/invariants.js";
import { defaultAdjudicationConfig } from "../adjudication/config.js";
import { ProviderError } from "../adjudication/types.js";

it("includes multiline parameters in function and method signatures", () => {
  expect(symbolSignature("export function price(\n value: number,\n currency: string\n): number { return value; }")).toBe("export function price( value: number, currency: string ): number");
  expect(symbolSignature("total(\n currency: string\n): number { return 1; }")).toContain("currency: string");
});

it("待审批插入声明保持另一位 Agent 的文本坐标与符号归属", async () => {
  const file = "types.ts";
  const before = "export type Money = number;\n";
  const first = `${before}export interface DoubleElevenPromotion { threshold: Money; discount: Money; }\n`;
  const proposed = `${before}export interface Promotion618Options { rate: number; }\n${first.slice(before.length)}`;
  const result = await evaluateAgentChanges({ actor: { kind: "agent", runId: "618", ownerId: "bob" }, proposals: [{ file, before: first, after: proposed }], active: [{ actor: { kind: "agent", runId: "double-eleven", ownerId: "alice" }, status: "settled", files: new Map([[file, { ...proposalFileChange({ file, before, after: first }, 1), proposalText: undefined }]]) }], files: new MemoryFileProvider({ [file]: first }), now: () => 2, signal: new AbortController().signal });
  expect(result.decision).toBe("allow");
  expect(result.records).toEqual([]);
});

it("uses the product signature rule and state machine for an Agent proposal against a human", async () => {
  const baseline = "export function price(value: number) { return value; }\n";
  const current = baseline.replace("value: number", "value: number, currency: string");
  const consumer = 'import { price } from "./pricing";\nexport function total() { return price(10); }\n';
  const files = new Map([["pricing.ts", current], ["cart.ts", consumer]]);
  const clock = new VirtualClock();
  const result = await evaluateAgentChanges({ actor: { kind: "agent", runId: "run-b", ownerId: "bob" }, proposals: [{ file: "cart.ts", before: consumer, after: consumer.replace("price(10)", "price(20)") }], active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", { file: "pricing.ts", baseText: baseline, ranges: [{ start: 0, end: current.length }], firstTouchedAt: 0, lastTouchedAt: 1 }]]) }], files: { listFiles: () => [...files.keys()], readFile: (file) => files.get(file)!, version: () => 1 }, now: () => clock.now(), signal: new AbortController().signal });
  expect(result.decision).toBe("lock");
  expect(result.records).toMatchObject([{ status: "judged", verdict: { ruleId: "call-signature-incompatible", decision: "lock" } }]);
});

it("静态依赖判定把所有候选对判为拦截，默认关闭", async () => {
  const before = "export function price(value: number) { return value; }\n";
  const after = "export function price(value: number) { return value * 2; }\n";
  const consumer = 'import { price } from "./pricing";\nexport function total() { return price(10); }\n';
  const libs = await replayLibraries();
  const evaluate = (staticDal: boolean) => evaluateAgentChanges({
    actor: { kind: "agent", runId: "run-static", ownerId: "bob" },
    proposals: [{ file: "cart.ts", before: consumer, after: consumer.replace("price(10)", "price(20)") }],
    active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", proposalFileChange({ file: "pricing.ts", before, after }, 1)]]) }],
    files: new MemoryFileProvider({ "pricing.ts": after, "cart.ts": consumer }, libs),
    now: () => 2, signal: new AbortController().signal, staticDal
  });
  const local = await evaluate(false);
  expect(local.decision).not.toBe("lock");
  expect(local.records[0]!.verdict?.ruleId).not.toBe("p2-static-dal");
  const locked = await evaluate(true);
  expect(locked.decision).toBe("lock");
  expect(locked.records).toHaveLength(1);
  expect(locked.records[0]!.verdict).toMatchObject({ zone: "black", decision: "lock", ruleId: "p2-static-dal" });
});

it("localOnlyJudgement 的灰区决定与 rules 模式一致，且不调用判定模型", async () => {
  const before = "export function price(value: number) { return value; }\nexport function discount(value: number) { return price(value); }\n";
  const after = before.replace("return value;", "return value * 2;");
  const consumer = 'import { discount } from "./pricing";\nexport function total() { return discount(10); }\n';
  const libs = await replayLibraries();
  const build = (extra: { localOnlyJudgement?: boolean; adjudicate?: () => Promise<never> }) => evaluateAgentChanges({
    actor: { kind: "agent", runId: "run-local-only", ownerId: "bob" },
    proposals: [{ file: "cart.ts", before: consumer, after: consumer.replace("discount(10)", "discount(20)") }],
    active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", proposalFileChange({ file: "pricing.ts", before, after }, 1)]]) }],
    files: new MemoryFileProvider({ "pricing.ts": after, "cart.ts": consumer }, libs),
    now: () => 2, signal: new AbortController().signal, ...extra
  });
  // rules 模式：不传 adjudicate，灰区修改对保留本地决定（警告）。
  const rules = await build({});
  expect(rules.decision).toBe("warn");
  expect(rules.records[0]!.verdict).toMatchObject({ zone: "grey", decision: "warn" });
  let calls = 0;
  const localOnly = await build({ localOnlyJudgement: true, adjudicate: async () => { calls += 1; throw new Error("判定模型不应被调用"); } });
  expect(calls).toBe(0);
  expect(localOnly.decision).toBe(rules.decision);
  expect(localOnly.records.map((record) => record.verdict)).toEqual(rules.records.map((record) => record.verdict));
});

const t3FallbackWorkspace = async () => {
  const libs = await replayLibraries();
  const pricingBefore = "export function price(value: number) { return value; }\n";
  const pricingAfter = "export function price(value: number) { return value * 2; }\n";
  const cart = 'import { price } from "./pricing";\nexport function total() { return price(10); }\n';
  const widthBefore = "export function span(value: number) { return value; }\n";
  const widthAfter = "export function span(value: number) { return value + 1; }\n";
  const layout = 'import { span } from "./width";\nexport function columns() { return span(10); }\n';
  return {
    libs,
    proposal: (file: string, before: string, from: string, to: string) => ({ file, before, after: before.replace(from, to) }),
    pricing: { before: pricingBefore, after: pricingAfter, consumer: cart },
    width: { before: widthBefore, after: widthAfter, consumer: layout },
    // T2：写入前的磁盘内容；T3：Agent 的写入已经落地。
    files: new MemoryFileProvider({ "pricing.ts": pricingAfter, "cart.ts": cart, "width.ts": widthAfter, "layout.ts": layout }, libs),
    applied: new MemoryFileProvider({ "pricing.ts": pricingAfter, "cart.ts": cart.replace("price(10)", "price(20)"), "width.ts": widthAfter, "layout.ts": layout.replace("span(10)", "span(20)") }, libs)
  };
};

it("T3 深判超时时退回灰区本地裁决：warn，不撤回", async () => {
  const workspace = await t3FallbackWorkspace();
  const fallbacks: Array<{ reason: string; localDecision: string }> = [];
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "t3-timeout", ownerId: "bob" },
    proposals: [workspace.proposal("cart.ts", workspace.pricing.consumer, "price(10)", "price(20)")],
    active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", proposalFileChange({ file: "pricing.ts", before: workspace.pricing.before, after: workspace.pricing.after }, 1)]]) }],
    files: workspace.applied, now: () => 2, signal: new AbortController().signal, currentView: true,
    adjudicate: async () => { throw Object.assign(new Error("timeout"), { status: "timeout" }); },
    onFallback: (event) => fallbacks.push(event)
  });
  expect(result.decision).toBe("warn");
  expect(result.records[0]!.verdict).toMatchObject({ decision: "warn", ruleId: "agent-analysis-local-fallback" });
  expect(fallbacks).toEqual([expect.objectContaining({ reason: "timeout", localDecision: "warn" })]);
});

it("T3 深判截断时黑区本地裁决仍为 lock：撤回", async () => {
  const workspace = await t3FallbackWorkspace();
  const fallbacks: unknown[] = [];
  let adjudications = 0;
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "t3-truncated", ownerId: "bob" },
    proposals: [workspace.proposal("cart.ts", workspace.pricing.consumer, "price(10)", "price(20)")],
    active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", proposalFileChange({ file: "pricing.ts", before: "export function price(value: number) { return value; }\n", after: "export function price(value: number, currency: string) { return value; }\n" }, 1)]]) }],
    files: new MemoryFileProvider({ "pricing.ts": "export function price(value: number, currency: string) { return value; }\n", "cart.ts": workspace.pricing.consumer.replace("price(10)", "price(20)") }, workspace.libs),
    now: () => 2, signal: new AbortController().signal, currentView: true,
    adjudicate: async () => { adjudications += 1; throw Object.assign(new Error("truncated"), { status: "invalid-format" }); },
    onFallback: (event) => fallbacks.push(event)
  });
  // 黑区本地裁决不会请求深判，截断也就无从影响它。
  expect(adjudications).toBe(0);
  expect(result.decision).toBe("lock");
  expect(result.records[0]!.verdict).toMatchObject({ decision: "lock", ruleId: "call-signature-incompatible" });
  expect(fallbacks).toEqual([]);
});

it("T3 预算到期后剩下的修改对按本地裁决补齐", async () => {
  const workspace = await t3FallbackWorkspace();
  const controller = new AbortController();
  const fallbacks: Array<{ reason: string; localDecision: string }> = [];
  let calls = 0;
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "t3-budget", ownerId: "bob" },
    proposals: [
      workspace.proposal("cart.ts", workspace.pricing.consumer, "price(10)", "price(20)"),
      workspace.proposal("layout.ts", workspace.width.consumer, "span(10)", "span(20)")
    ],
    active: [
      { actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", proposalFileChange({ file: "pricing.ts", before: workspace.pricing.before, after: workspace.pricing.after }, 1)]]) },
      { actor: { kind: "human", memberId: "carol" }, status: "settled", files: new Map([["width.ts", proposalFileChange({ file: "width.ts", before: workspace.width.before, after: workspace.width.after }, 1)]]) }
    ],
    files: workspace.applied, now: () => 2, signal: controller.signal, currentView: true,
    adjudicate: () => {
      calls += 1;
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
      return new Promise(() => {});
    },
    onFallback: (event) => fallbacks.push(event)
  });
  expect(result.records).toHaveLength(2);
  expect(result.records.every((record) => record.verdict?.ruleId === "agent-analysis-local-fallback" && record.verdict.decision === "warn")).toBe(true);
  expect(result.decision).toBe("warn");
  expect(calls).toBe(1);
  expect(fallbacks.length).toBe(2);
  expect(fallbacks.map((event) => event.reason)).toEqual(["budget-expired", "budget-expired"]);
});

it("T2 深判超时仍然拒绝", async () => {
  const workspace = await t3FallbackWorkspace();
  const fallbacks: unknown[] = [];
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "t2-timeout", ownerId: "bob" },
    proposals: [workspace.proposal("cart.ts", workspace.pricing.consumer, "price(10)", "price(20)")],
    active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", proposalFileChange({ file: "pricing.ts", before: workspace.pricing.before, after: workspace.pricing.after }, 1)]]) }],
    files: workspace.files, now: () => 2, signal: new AbortController().signal, currentView: false,
    adjudicate: async () => { throw Object.assign(new Error("timeout"), { status: "timeout" }); },
    onFallback: (event) => fallbacks.push(event)
  });
  expect(result.decision).toBe("lock");
  expect(result.records[0]!.verdict).toMatchObject({ decision: "lock", ruleId: "agent-analysis-unavailable" });
  expect(fallbacks).toEqual([]);
});

it("本地分析抛错时仍然使用 unavailable 的 lock", () => {
  const unavailable = { zone: "grey" as const, decision: "lock" as const, ruleId: "agent-analysis-unavailable", summary: "冲突检查暂不可用。", evidence: [], contractChanged: { left: false, right: false } };
  const errors: unknown[] = [];
  expect(classifyForPair(() => { throw new Error("classify failed"); }, (error) => errors.push(error), unavailable)).toBe(unavailable);
  expect(errors).toHaveLength(1);
});

it("运行被取消等非预算中止保持原有行为", async () => {
  const workspace = await t3FallbackWorkspace();
  const controller = new AbortController();
  controller.abort(new Error("run cancelled"));
  const fallbacks: unknown[] = [];
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "t3-cancelled", ownerId: "bob" },
    proposals: [workspace.proposal("cart.ts", workspace.pricing.consumer, "price(10)", "price(20)")],
    active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", proposalFileChange({ file: "pricing.ts", before: workspace.pricing.before, after: workspace.pricing.after }, 1)]]) }],
    files: workspace.applied, now: () => 2, signal: controller.signal, currentView: true,
    adjudicate: async () => { throw new Error("should not run"); },
    onFallback: (event) => fallbacks.push(event)
  });
  expect(result.decision).toBe("lock");
  expect(fallbacks).toEqual([]);
});

const recheckWorkspace = async () => {
  const libs = await replayLibraries();
  const body = "export function price(value: number) { return value; }\n";
  const bodyChanged = "export function price(value: number) { return value * 2; }\n";
  const signatureChanged = "export function price(value: number, currency: string) { return value; }\n";
  const cart = 'import { price } from "./pricing";\nexport function total() { return price(10); }\n';
  const cartAfter = cart.replace("price(10)", "price(20)");
  const width = "export function span(value: number) { return value; }\n";
  const widthChanged = "export function span(value: number) { return value + 1; }\n";
  const layout = 'import { span } from "./width";\nexport function columns() { return span(10); }\n';
  const layoutAfter = layout.replace("span(10)", "span(20)");
  // T3：Agent 的写入与对方已落地的修改都在磁盘上。
  const state = new Map<string, string>([["pricing.ts", bodyChanged], ["cart.ts", cartAfter], ["width.ts", widthChanged], ["layout.ts", layoutAfter]]);
  const provider = {
    readLib: libs.readLib?.bind(libs),
    listFiles: () => [...state.keys()],
    readFile: (file: string) => state.get(file)!,
    version: (file: string) => state.get(file)!
  };
  const human = (memberId: string) => ({ kind: "human" as const, memberId });
  const change = (file: string, before: string, after: string) => ({ actor: human("alice"), status: "settled" as const, files: new Map([[file, proposalFileChange({ file, before, after }, 1)]]) });
  return {
    libs, provider, body, bodyChanged, signatureChanged, cart, cartAfter, width, widthChanged, layout, layoutAfter,
    proposal: { file: "cart.ts", before: cart, after: cartAfter },
    layoutProposal: { file: "layout.ts", before: layout, after: layoutAfter },
    bodyChange: change("pricing.ts", body, bodyChanged),
    signatureChange: change("pricing.ts", body, signatureChanged),
    widthChange: { actor: human("carol"), status: "settled" as const, files: new Map([["width.ts", proposalFileChange({ file: "width.ts", before: width, after: widthChanged }, 1)]]) },
    setPricing: (text: string) => state.set("pricing.ts", text),
    setLayout: (text: string) => state.set("layout.ts", text)
  };
};

const allowVerdict = { zone: "grey" as const, decision: "allow" as const, ruleId: "model-deep", summary: "合并后行为等价。", evidence: [], contractChanged: { left: false, right: false } };

it("T3 预算期间他人改出黑区冲突：按最新输入重评并拦截", async () => {
  const workspace = await recheckWorkspace();
  const controller = new AbortController();
  controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
  const reevaluations: Array<{ stable: boolean; attempts: number; changed: boolean }> = [];
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "recheck-black", ownerId: "bob" },
    proposals: [workspace.proposal], active: [workspace.bodyChange], files: workspace.provider,
    now: () => 2, signal: controller.signal, currentView: true,
    adjudicate: async () => { throw Object.assign(new Error("timeout"), { status: "timeout" }); },
    latest: () => { workspace.setPricing(workspace.signatureChanged); return { proposals: [workspace.proposal], active: [workspace.signatureChange] }; },
    onReevaluation: (event) => reevaluations.push(event)
  });
  expect(result.decision).toBe("lock");
  expect(reevaluations).toEqual([expect.objectContaining({ stable: true, changed: true })]);
});

it("T3 预算期间新增灰区修改对：重评后为 warn", async () => {
  const workspace = await recheckWorkspace();
  const controller = new AbortController();
  controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
  const reevaluations: Array<{ stable: boolean }> = [];
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "recheck-grey", ownerId: "bob" },
    proposals: [workspace.proposal], active: [workspace.bodyChange], files: workspace.provider,
    now: () => 2, signal: controller.signal, currentView: true,
    adjudicate: async () => { throw Object.assign(new Error("timeout"), { status: "timeout" }); },
    latest: () => {
      workspace.setLayout(workspace.layoutAfter);
      return { proposals: [workspace.proposal, workspace.layoutProposal], active: [workspace.bodyChange, workspace.widthChange] };
    },
    onReevaluation: (event) => reevaluations.push(event)
  });
  expect(result.decision).toBe("warn");
  expect(result.records).toHaveLength(2);
  expect(reevaluations[0]!.stable).toBe(true);
});

it("T3 预算到期但输入未变：重评结论与 C3c 的本地兜底一致", async () => {
  const workspace = await recheckWorkspace();
  const controller = new AbortController();
  controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
  const reevaluations: Array<{ stable: boolean; changed: boolean }> = [];
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "recheck-same", ownerId: "bob" },
    proposals: [workspace.proposal], active: [workspace.bodyChange], files: workspace.provider,
    now: () => 2, signal: controller.signal, currentView: true,
    adjudicate: async () => { throw Object.assign(new Error("timeout"), { status: "timeout" }); },
    latest: () => ({ proposals: [workspace.proposal], active: [workspace.bodyChange] }),
    onReevaluation: (event) => reevaluations.push(event)
  });
  expect(result.decision).toBe("warn");
  expect(reevaluations).toEqual([expect.objectContaining({ stable: true, changed: false })]);
});

it("T3 重评期间输入连续变化：最多三次后保守 lock", async () => {
  const workspace = await recheckWorkspace();
  const controller = new AbortController();
  controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
  let calls = 0;
  const reevaluations: Array<{ stable: boolean; attempts: number }> = [];
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "recheck-unstable", ownerId: "bob" },
    proposals: [workspace.proposal], active: [workspace.bodyChange], files: workspace.provider,
    now: () => 2, signal: controller.signal, currentView: true,
    adjudicate: async () => { throw Object.assign(new Error("timeout"), { status: "timeout" }); },
    latest: () => {
      calls += 1;
      const signature = calls % 2 === 0;
      workspace.setPricing(signature ? workspace.signatureChanged : workspace.bodyChanged);
      return { proposals: [workspace.proposal], active: [signature ? workspace.signatureChange : workspace.bodyChange] };
    },
    onReevaluation: (event) => reevaluations.push(event)
  });
  expect(result.decision).toBe("lock");
  expect(reevaluations).toEqual([expect.objectContaining({ stable: false, attempts: 3 })]);
});

it("深判返回 allow 后输入已变、预算到期：仍按最新输入重评", async () => {
  const workspace = await recheckWorkspace();
  const controller = new AbortController();
  let calls = 0;
  const reevaluations: Array<{ stable: boolean }> = [];
  setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), 5);
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "recheck-allow", ownerId: "bob" },
    proposals: [workspace.proposal, workspace.layoutProposal], active: [workspace.bodyChange, workspace.widthChange], files: workspace.provider,
    now: () => 2, signal: controller.signal, currentView: true,
    adjudicate: async () => {
      calls += 1;
      if (calls === 1) return allowVerdict;
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw Object.assign(new Error("cancelled"), { status: "cancelled" });
    },
    latest: () => { workspace.setPricing(workspace.signatureChanged); return { proposals: [workspace.proposal, workspace.layoutProposal], active: [workspace.signatureChange, workspace.widthChange] }; },
    onReevaluation: (event) => reevaluations.push(event)
  });
  expect(result.decision).toBe("lock");
  expect(result.records.every((record) => record.verdict?.ruleId !== "model-deep")).toBe(true);
  expect(reevaluations).toHaveLength(1);
});

it("T3 每个修改对每次复检只发一条 agent_analysis_fallback", async () => {
  const workspace = await recheckWorkspace();
  const controller = new AbortController();
  const fallbacks: Array<{ pairId: string; reason: string }> = [];
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "single-fallback", ownerId: "bob" },
    proposals: [workspace.proposal], active: [workspace.bodyChange], files: workspace.provider,
    now: () => 2, signal: controller.signal, currentView: true,
    adjudicate: async () => { controller.abort(new DOMException("The operation timed out.", "TimeoutError")); throw Object.assign(new Error("cancelled"), { status: "cancelled" }); },
    onFallback: (event) => fallbacks.push(event)
  });
  expect(result.decision).toBe("warn");
  expect(fallbacks).toHaveLength(1);
});

it("T3 深判真正返回 invalid-format 时回退灰区 warn", async () => {
  const workspace = await recheckWorkspace();
  const fallbacks: Array<{ reason: string; localDecision: string }> = [];
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "invalid-format", ownerId: "bob" },
    proposals: [workspace.proposal], active: [workspace.bodyChange], files: workspace.provider,
    now: () => 2, signal: new AbortController().signal, currentView: true,
    adjudicate: async () => { throw Object.assign(new Error("invalid"), { status: "invalid-format" }); },
    onFallback: (event) => fallbacks.push(event)
  });
  expect(result.decision).toBe("warn");
  expect(result.records[0]!.verdict).toMatchObject({ decision: "warn", ruleId: "agent-analysis-local-fallback" });
  expect(fallbacks).toEqual([expect.objectContaining({ reason: "invalid-format", localDecision: "warn" })]);
});

it("staticDal 与 localOnlyJudgement 不能同时打开", async () => {
  await expect(evaluateAgentChanges({
    actor: { kind: "agent", runId: "run-both", ownerId: "bob" },
    proposals: [], active: [], files: new MemoryFileProvider({}),
    now: () => 2, signal: new AbortController().signal, staticDal: true, localOnlyJudgement: true
  })).rejects.toThrow("不能同时打开");
});

for (const signatureChanged of [false, true]) it(`符号簇保留全部灰区输入，任一签名不兼容控制整簇：${signatureChanged}`, async () => {
  const before = "export function price(value: number) { return value; }\nexport function discount(value: number) { return price(value); }\n";
  const after = before.replace("return value;", "return value * 2;").replace("return price(value);", "return price(value) - 1;").replace("discount(value: number)", signatureChanged ? "discount(value: number, currency: string)" : "discount(value: number)");
  const consumer = 'import { discount } from "./pricing";\nexport function total() { return discount(10); }\n';
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "cluster-consumer", ownerId: "bob" },
    proposals: [{ file: "cart.ts", before: consumer, after: consumer.replace("discount(10)", "discount(20)") }],
    active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", proposalFileChange({ file: "pricing.ts", before, after }, 1)]]) }],
    files: new MemoryFileProvider({ "pricing.ts": after, "cart.ts": consumer }, await replayLibraries()),
    now: () => 2, signal: new AbortController().signal
  });
  expect(result.records).toHaveLength(1);
  expect(result.records[0]!.pair.left.symbols).toEqual(["cart.ts#total"]);
  expect(result.records[0]!.pair.right.symbols).toEqual(["pricing.ts#discount", "pricing.ts#price"]);
  expect(result.inputs[0]!.cluster?.right.map((symbol) => symbol.key)).toEqual(["pricing.ts#discount", "pricing.ts#price"]);
  expect(result.decision).toBe(signatureChanged ? "lock" : "warn");
  if (signatureChanged) expect(result.records[0]!.verdict?.ruleId).toBe("call-signature-incompatible");
});

it("reverts unchanged Agent blocks while preserving other participants' changes", () => {
  const result = selectAgentReverts("alpha = 1;\nbeta = 2;\n", "alpha = 10;\nbeta = 20;\n", "// Bob\nalpha = 10;\nbeta = 25;\n");
  expect(result.text).toBe("// Bob\nalpha = 1;\nbeta = 25;\n");
  expect(result.reverted).toHaveLength(1);
  expect(result.skipped).toHaveLength(1);
});

it("keeps a changed numeric expression as a complete line during selective revert", () => {
  const result = selectAgentReverts("amount = 0;\nrate = 0.1;\n", "amount = 10;\nrate = 0.2;\n", "amount = 10;\nrate = 0.25;\n");
  expect(result.text).toBe("amount = 0;\nrate = 0.25;\n");
  expect(result.skipped).toHaveLength(1);
});

it("merges a proposal with unsaved changes outside its region and rejects overlapping shared edits", () => {
  const proposal = { file: "a.ts", before: "first = 1;\nsecond = 2;\n", after: "first = 1;\nsecond = 3;\n" };
  expect(mergeAgentProposal(proposal, "first = 10;\nsecond = 2;\n").after).toBe("first = 10;\nsecond = 3;\n");
  expect(() => mergeAgentProposal(proposal, "first = 1;\nsecond = 4;\n")).toThrow("修改范围内已有其他参与者的编辑");
});

it("keeps dependency edges when the proposal deletes an exported file", async () => {
  const producer = "export function price(value: number) { return value; }\n";
  const before = 'import { price } from "./pricing";\nexport function total() { return price(10); }\n';
  const current = before.replace("price(10)", "price(20)");
  const files = new Map([["pricing.ts", producer], ["cart.ts", current]]);
  const result = await evaluateAgentChanges({ actor: { kind: "agent", runId: "delete-run", ownerId: "bob" }, proposals: [{ file: "pricing.ts", before: producer, after: "", deleted: true }], active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["cart.ts", { file: "cart.ts", baseText: before, ranges: [{ start: 0, end: current.length }], firstTouchedAt: 0, lastTouchedAt: 1 }]]) }], files: { listFiles: () => [...files.keys()], readFile: (file) => files.get(file)!, version: () => 1 }, now: () => 2, signal: new AbortController().signal });
  expect(result.decision).toBe("lock");
  expect(result.records).toHaveLength(1);
});

it("keeps container declarations in added and deleted Agent symbol sets", () => {
  const declaration = "export class Cart { total() { return 1; } }\n";
  const expected = new Set(["cart.ts#Cart", "cart.ts#Cart.total"]);
  expect(proposalSymbolKeys({ file: "cart.ts", before: declaration, after: "" })).toEqual(expected);
  expect(proposalSymbolKeys({ file: "cart.ts", before: "", after: declaration })).toEqual(expected);
});

it("rejects an Agent proposal when grey adjudication throws synchronously", async () => {
  const baseline = "export function price(value: number) { return value; }\n";
  const current = baseline.replace("return value", "return value * 2");
  const consumer = 'import { price } from "./pricing";\nexport function total() { return price(10); }\n';
  const files = new Map([["pricing.ts", current], ["cart.ts", consumer]]);
  const result = await evaluateAgentChanges({ actor: { kind: "agent", runId: "error-run", ownerId: "bob" }, proposals: [{ file: "cart.ts", before: consumer, after: consumer.replace("price(10)", "price(20)") }], active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", { file: "pricing.ts", baseText: baseline, ranges: [{ start: 0, end: current.length }], firstTouchedAt: 0, lastTouchedAt: 1 }]]) }], files: { listFiles: () => [...files.keys()], readFile: (file) => files.get(file)!, version: () => 1 }, now: () => 2, signal: new AbortController().signal, adjudicate() { throw new Error("研判输入生成失败"); } });
  expect(result.decision).toBe("lock");
  expect(result.records[0]?.verdict?.ruleId).toBe("agent-analysis-unavailable");
});

it("preserves TypeScript libraries from an in-memory provider during Agent checks", async () => {
  const before = "export function price(value: number) { return value; }\n";
  const after = before.replace("return value", "return value * 2");
  const consumer = 'import { price } from "./pricing";\nexport function total() { return price(10); }\n';
  const files = new MemoryFileProvider({ "pricing.ts": after, "cart.ts": consumer }, await replayLibraries());
  const result = await evaluateAgentChanges({ actor: { kind: "agent", runId: "consumer", ownerId: "bob" }, proposals: [{ file: "cart.ts", before: consumer, after: consumer.replace("price(10)", "Number(price(10).toFixed(2))") }], active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", proposalFileChange({ file: "pricing.ts", before, after }, 1)]]) }], files, now: () => 2, signal: new AbortController().signal });
  expect(result.records[0]?.verdict?.typecheck).toMatchObject({ ran: true, mergeOnlyDiagnostics: [] });
  expect(result.decision).toBe("warn");
});

it("changes the Agent input revision when an active participant finishes", () => {
  const actor = { kind: "agent" as const, runId: "producer", ownerId: "alice" };
  const proposal = { file: "pricing.ts", before: "export const price = 1;", after: "export const price = 2;" };
  const tracker = new ConflictGuardTracker({ clock: new VirtualClock(), createId: () => "revision-test" });
  tracker.startAgent(actor); tracker.attributeAgentChange(actor, proposalFileChange(proposal, 0));
  const before = agentInputRevision([proposal], tracker.getActiveChangeSets(), () => proposal.after);
  tracker.markDone(actor);
  expect(agentInputRevision([proposal], tracker.getActiveChangeSets(), () => proposal.after)).not.toBe(before);
});

it("T2 与 T3 保留人与 Agent 的精确修改范围", async () => {
  const file = "body.ts";
  const before = "export function calculate(value: number): number {\n  let total = value;\n  total += 1;\n  total += 2;\n  total += 3;\n  total += 4;\n  total += 5;\n  total += 6;\n  return total;\n}\n";
  const agent = before.replace("total += 1", "total += 10");
  const human = before.replace("return total", "return total + 1");
  const merged = agent.replace("return total", "return total + 1");
  const actor = { kind: "agent" as const, runId: "precise-t3", ownerId: "alice" };
  const humanActor = { kind: "human" as const, memberId: "bob" };
  const humanChange = proposalFileChange({ file, before, after: human }, 2);
  const project = createSemanticIndex({ files: new MemoryFileProvider({ [file]: human }), now: () => performance.now() });
  project.update();
  humanChange.symbols = mapSymbolChanges(humanChange, human, project);
  const active = [{ actor: humanActor, status: "settled" as const, files: new Map([[file, humanChange]]) }];
  const t2 = await evaluateAgentChanges({ actor, proposals: [{ file, before, after: agent }], active, files: new MemoryFileProvider({ [file]: human }), mergeShared: true, now: () => performance.now(), signal: new AbortController().signal });
  const current = `// 共享说明\n${merged}`;
  const dependencies = changedAgentDependencies({ actor, startedAt: 0, baseline: new Map([[file, before]]), history: [{ at: 2, set: active[0]! }], active: [], now: 3, current: () => current });
  const t3 = await evaluateAgentChanges({ actor, proposals: [{ file, before, after: agent }], active: dependencies, files: new MemoryFileProvider({ [file]: current }), currentView: true, changedSymbols: new Map([[file, new Set([`${file}#calculate`])]]), now: () => performance.now(), signal: new AbortController().signal });
  for (const result of [t2, t3]) {
    expect(result.records).toHaveLength(1);
    expect(result.records[0]!.verdict).toMatchObject({ zone: "grey", decision: "warn", ruleId: "declaration-body-unrelated", typecheck: { ran: true } });
  }
  expect(t3.inputs[0]!.left.symbol.editedLineRanges).toEqual([{ start: 4, end: 4 }]);
  expect(t3.inputs[0]!.right.symbol.editedLineRanges).toEqual([{ start: 10, end: 10 }]);
});

it("Agent 检查点在深判两次失败后拒绝修改", async () => {
  const baseline = "export function price(value: number) { return value; }\n";
  const current = baseline.replace("return value", "return value * 2");
  const consumer = 'import { price } from "./pricing";\nexport function total() { return price(10); }\n';
  const files = new Map([["pricing.ts", current], ["cart.ts", consumer]]);
  const config = { ...defaultAdjudicationConfig, strategy: "G4" as const, point: "T2" as const, t2Strategy: "G1" as const, hardDeadlineMs: 30_000 };
  let attempts = 0;
  const service = createAdjudicationService({
    clock: new VirtualClock(),
    mode: "live",
    config,
    fast: { name: "jev", model: "jev-1.13.0", async judge() { throw new Error("T2 must select deep"); } },
    deep: { name: "minimax", model: "MiniMax-M3", async judge() { attempts += 1; throw new ProviderError("invalid-format"); } }
  });
  const result = await evaluateAgentChanges({
    actor: { kind: "agent", runId: "deep-fail", ownerId: "bob" },
    proposals: [{ file: "cart.ts", before: consumer, after: consumer.replace("price(10)", "price(20)") }],
    active: [{ actor: { kind: "human", memberId: "alice" }, status: "settled", files: new Map([["pricing.ts", { file: "pricing.ts", baseText: baseline, ranges: [{ start: 0, end: current.length }], firstTouchedAt: 0, lastTouchedAt: 1 }]]) }],
    files: { listFiles: () => [...files.keys()], readFile: (file) => files.get(file)!, version: () => 1 },
    now: () => 2,
    signal: new AbortController().signal,
    adjudicate(input, local, signal) {
      return service.judge(buildAdjudicationInput(input, local, config), local, signal);
    }
  });
  expect(attempts).toBe(2);
  expect(result.decision).toBe("lock");
  expect(result.records[0]?.verdict).toMatchObject({ decision: "lock", ruleId: "agent-analysis-unavailable" });
});
