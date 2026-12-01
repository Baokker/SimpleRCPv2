import { expect, it } from "vitest";
import { agentInputRevision, changedAgentDependencies, evaluateAgentChanges, selectAgentReverts, mergeAgentProposal, proposalFileChange, proposalSymbolKeys, symbolSignature } from "./agentGuard.js";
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
