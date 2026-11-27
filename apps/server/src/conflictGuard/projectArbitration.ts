import { getYDoc, docs } from "y-websocket/bin/utils";
import { arbitrate, buildIntentInjection, conflictKind, createIntentBoard, createOwnerCards, interruptionStats, participantKey, proposalSymbolKeys, sanitize, type ActiveChangeSet, type ActorRef, type AgentIntent, type AgentTextProposal, type ArbitrationMode, type ConflictGuardClock, type GuardConflict, type Interruption, type OwnerCard, type Participant, type SemanticIndex } from "@simplercp/conflict-guard";
import type { AgentPermissionRequest } from "../agent/permissionDispatcher.js";
import type { createProjectAgentGuard } from "./projectAgentGuard.js";
import { intentReviewKey, type IntentReview } from "./intentReview.js";
import { guardText } from "./lang.js";

type AgentGuard = ReturnType<typeof createProjectAgentGuard>;
type Judgement = Awaited<ReturnType<AgentGuard["judge"]>>;
interface RunHooks {
  resolve(requestId: string, decision: { reply: "reject"; message: string }): boolean;
  cancel(): Promise<void>;
  continue?(instruction: string): Promise<void>;
}
export function createProjectArbitration(options: {
  projectId: string;
  clock: ConflictGuardClock;
  mode: ArbitrationMode;
  injection: boolean;
  guard: AgentGuard;
  index: SemanticIndex;
  active(): ActiveChangeSet[];
  display(actor: ActorRef): string;
  emit(event: Record<string, unknown>): void;
  changed(): void;
  sensitiveValues: string[];
  resolveHuman?(conflict: GuardConflict, yielding?: string): void;
  suggest?(conflict: GuardConflict, intents: AgentIntent[], input: Judgement["input"], signal: AbortSignal): Promise<{ explanation: string; suggestion: string } | undefined>;
  reviewIntents?(left: AgentIntent, right: AgentIntent, signal: AbortSignal): Promise<IntentReview>;
  enforceIntents?: boolean;
}) {
  const documentName = `${options.projectId}|conflict-guard-intents`;
  const document = getYDoc(documentName);
  const destroy = document.destroy.bind(document);
  document.destroy = () => { docs.set(documentName, document); };
  const intentMap = document.getMap<AgentIntent>("intents");
  const hooks = new Map<string, RunHooks>();
  const runOrder = new Map<string, number>();
  let runSequence = 0;
  const completedHooks = new Map<string, RunHooks>();
  const pending = new Map<string, { runId: string; requestId: string; cardId: string }>();
  const finished = new Map<string, Set<() => void>>();
  const retryCounts = new Map<string, number>();
  let automaticRetries = 0;
  const reviewWaiters = new Map<string, Map<string, (action: "revert" | "continue" | "retry" | "warn") => void>>();
  const intentWaiters = new Map<string, Set<(instruction: string) => void>>();
  const intentChecks = new Map<string, Promise<void>>();
  const sameOwnerWaits = new Map<string, Set<string>>();
  const stoppedIntents = new Set<string>();
  const cancelledIntents = new Set<string>();
  const intentControllers = new Map<string, AbortController>();
  const intentController = (runId: string) => {
    let controller = intentControllers.get(runId);
    if (!controller) { controller = new AbortController(); intentControllers.set(runId, controller); }
    return controller;
  };
  const agreedIntentTasks = new Set<string>();
  const taskKey = (left: AgentIntent, right: AgentIntent) => intentReviewKey({ ...left, plannedScope: [], actualScope: [] }, { ...right, plannedScope: [], actualScope: [] });
  const continuationCounts = new Map<string, number>();
  const interruptions: Interruption[] = [];
  const adviceController = new AbortController();
  const emit = (event: Record<string, unknown>) => options.emit(sanitize(event, options.sensitiveValues));
  const removeNoticeListener = options.guard.onEvent((event) => {
    if (["agent_write_attributed", "t2_shadow"].includes(String(event.type))) {
      const actor = event.actor as Extract<ActorRef, { kind: "agent" }>;
      if (board.get(actor.runId)) { board.actual(actor.runId, options.guard.actualScope(actor.runId)); void checkIntents(actor.runId); }
    }
    if (event.type !== "agent_notice" || event.level !== "light") return;
    const notice = event.notice as { id: string; memberId: string; at: number; conflict?: GuardConflict };
    const conflict = notice.conflict;
    const interruption: Interruption = { memberId: notice.memberId, at: notice.at, level: "light", kind: conflict ? conflictKind(conflict.self as Participant, conflict.other as Participant) : "agent-system", pairId: conflict?.pairId ?? notice.id, revision: conflict?.revision ?? 0 };
    interruptions.push(interruption); emit({ type: "interruption", ...interruption }); options.changed();
  });
  const board = createIntentBoard({ changed(type, intent, reason) {
    intent = sanitize(intent, options.sensitiveValues);
    document.transact(() => intentMap.set(intent.actor.runId, intent), "intent-board");
    emit({ type, intent, reason }); options.changed();
  } });
  const cards = createOwnerCards({ clock: options.clock, changed(type, card) {
    emit({ type, card });
    board.statusForActors([card.conflict.self, card.conflict.other], card.status === "waiting" ? "blocked" : "running", cards.waitingActors());
    options.changed();
  }, notify(event) {
    interruptions.push(event); emit({ type: "interruption", ...event });
    const card = cards.list().find((entry) => entry.conflict.pairId === event.pairId && entry.conflict.revision === event.revision);
    const runId = card?.intents.find((intent) => intent.owner === event.memberId)?.actor.runId;
    if (runId) options.guard.notifyOwner(runId, guardText("Agent 冲突需要你处理，请打开意图差异卡片。", "An Agent conflict needs your action. Open the intent difference card."), card?.conflict, "action");
  }, async resolve(card) {
    let continued = false;
    try {
      const actors = [card.conflict.self, card.conflict.other].filter((actor): actor is Extract<ActorRef, { kind: "agent" }> => actor.kind === "agent");
      const yielding = card.status === "timeout" ? card.conflict.self : actors.find((actor) => actor.ownerId === card.yieldingOwner);
      if (card.status === "accepted" && card.suggestion && card.conflict.self.kind === "agent") {
        const intent = board.get(card.conflict.self.runId);
        if (intent) board.task(intent.actor.runId, `${intent.task}\n${guardText("追加指令：", "Additional instruction: ")}${card.suggestion}`);
        if (card.conflict.ruleId === "intent-target-conflict" && card.conflict.other.kind === "agent") {
          const earlier = board.get(card.conflict.other.runId), later = board.get(card.conflict.self.runId);
          if (earlier && later) agreedIntentTasks.add(taskKey(earlier, later));
        }
      }
      for (const request of pending.values()) if (request.cardId === card.id) {
        const message = card.status === "accepted" ? request.runId === (card.conflict.self.kind === "agent" ? card.conflict.self.runId : undefined) ? guardText(`双方属主已采纳建议。追加指令：${card.suggestion}。请重新读取文件后按建议修改。`, `Both owners accepted the suggestion. Additional instruction: ${card.suggestion}. Reread the files and apply it.`) : guardText("双方已完成仲裁，请重新读取相关文件并继续你的原任务。", "Both sides finished arbitration. Reread the related files and continue your original task.") : card.status === "closed" ? guardText(`与 ${card.conflict.otherDisplayName} 的冲突处理已经结束，请重新读取文件后继续。`, `The conflict with ${card.conflict.otherDisplayName} has been handled. Reread the files and continue.`) : request.runId === (yielding?.kind === "agent" ? yielding.runId : undefined) ? guardText("属主仲裁要求本 Agent 让路，请停止相关修改。", "Owner arbitration requires this Agent to yield. Stop the related edits.") : guardText("另一方已让路，请重新读取文件后继续。", "The other side yielded. Reread the files and continue.");
        hooks.get(request.runId)?.resolve(request.requestId, { reply: "reject", message });
        pending.delete(`${request.runId}:${request.requestId}`);
        setRunStatus(request.runId, "running");
      }
      if (yielding?.kind === "agent") { options.guard.requestRevert(yielding.runId); const hook = hooks.get(yielding.runId) ?? completedHooks.get(yielding.runId); if (hook) await hook.cancel(); else await options.guard.withdraw(yielding.runId); }
      if (card.status === "accepted" && card.suggestion && card.conflict.self.kind === "agent" && reviewWaiters.has(card.id)) {
        const runId = card.conflict.self.runId;
        const hook = hooks.get(runId);
        if (!hook?.continue || (continuationCounts.get(runId) ?? 0) >= 2) throw new Error(guardText("追加执行未完成，请人工检查冲突修改", "The follow-up run did not finish; check the conflicting edits manually"));
        continuationCounts.set(runId, (continuationCounts.get(runId) ?? 0) + 1);
        await hook.continue(guardText(`双方属主已采纳建议。请重新读取相关文件，执行追加指令：${card.suggestion}。完成后运行项目测试。`, `Both owners accepted the suggestion. Reread the related files and follow the additional instruction: ${card.suggestion}. Run the project tests when done.`));
        continued = true;
      }
      if (card.conflict.self.kind === "human" || card.conflict.other.kind === "human") options.resolveHuman?.(card.conflict, card.yieldingOwner);
      if (card.status === "timeout") for (const actor of actors) options.guard.notifyOwner(actor.runId, guardText("意图差异卡片超过等待时间，后到的 Agent 已让路。", "The intent difference card timed out; the later Agent yielded."), card.conflict);
    } finally {
      for (const request of pending.values()) if (request.cardId === card.id) { hooks.get(request.runId)?.resolve(request.requestId, { reply: "reject", message: guardText("仲裁处理已结束，请重新读取文件后继续。", "Arbitration has ended. Reread the files and continue.") }); pending.delete(`${request.runId}:${request.requestId}`); }
      for (const [runId, complete] of reviewWaiters.get(card.id) ?? []) {
        const owner = board.get(runId)?.owner;
        const yieldingOwner = card.status === "timeout" && card.conflict.self.kind === "agent" ? card.conflict.self.ownerId : card.yieldingOwner;
        complete(card.status === "closed" || card.status === "accepted" && !continued ? "warn" : card.status === "accepted" || owner !== yieldingOwner ? "retry" : "revert");
      }
      reviewWaiters.delete(card.id);
      for (const complete of intentWaiters.get(card.id) ?? []) complete(card.status === "accepted" ? guardText(`双方属主已经同意以下方案：${card.suggestion}。请按此方案执行任务。`, `Both owners agreed on this plan: ${card.suggestion}. Execute the task accordingly.`) : guardText("相关任务的协商已经结束，请重新读取共享文件后执行任务。", "Negotiation for the related tasks has ended. Reread the shared files and execute the task."));
      intentWaiters.delete(card.id);
    }
  }, error(error) { emit({ type: "arbitration_error", reason: error instanceof Error ? error.message : String(error) }); } });
  function related(left: string[], right: string[]) { return left.some((key) => right.includes(key)) || options.index.findPaths(left, right, 2).length > 0; }
  function inferredScope(intent: AgentIntent) {
    const explicit = [...intent.plannedScope, ...intent.actualScope];
    if (explicit.length) return explicit;
    return (options.index.listFiles?.() ?? []).flatMap((file) => options.index.symbolsInFile(file).filter((symbol) => intent.task.includes(symbol.name) || intent.task.includes(file)).map((symbol) => symbol.key));
  }
  async function checkIntents(runId: string, signal = adviceController.signal) {
    if (!options.enforceIntents) return;
    const intents = board.list().filter((intent) => !cancelledIntents.has(intent.actor.runId) && !["done", "reverted"].includes(intent.status));
    const current = intents.find((intent) => intent.actor.runId === runId);
    if (!current) return;
    const others = intents.filter((intent) => intent.actor.runId !== runId);
    for (let offset = 0; offset < others.length && !signal.aborted; offset += 5) await Promise.all(others.slice(offset, offset + 5).map(async (other) => {
      const [earlier, later] = intents.indexOf(current) < intents.indexOf(other) ? [current, other] : [other, current];
      if (agreedIntentTasks.has(taskKey(earlier, later))) return;
      const waiting = cards.list().find((card) => card.status === "waiting" && card.conflict.ruleId === "intent-target-conflict" && [card.conflict.self, card.conflict.other].every((actor) => actor.kind === "agent" && [earlier.actor.runId, later.actor.runId].includes(actor.runId)));
      if (waiting) { cards.updateIntents(waiting.id, [later, earlier]); return; }
      const key = intentReviewKey(earlier, later);
      let operation = intentChecks.get(key);
      if (!operation) {
        operation = (async () => {
          const leftScope = inferredScope(earlier), rightScope = inferredScope(later);
          if (leftScope.length && rightScope.length && !related(leftScope, rightScope)) return;
          const reviewSignal = AbortSignal.any([signal, adviceController.signal, intentController(earlier.actor.runId).signal, intentController(later.actor.runId).signal]);
          const result = await options.reviewIntents?.(earlier, later, reviewSignal);
          if (!result) return;
          if (reviewSignal.aborted || [earlier, later].some((intent) => cancelledIntents.has(intent.actor.runId) || ["done", "reverted"].includes(board.get(intent.actor.runId)?.status ?? "done")) || intentReviewKey(board.get(earlier.actor.runId)!, board.get(later.actor.runId)!) !== key) return;
          emit({ type: "intent_judged", actors: [later.actor, earlier.actor], inputHash: key, result });
          if (result.decision !== "lock") return;
          const conflict: GuardConflict = { pairId: `intent:${later.actor.runId}:${earlier.actor.runId}:${key.slice(0, 12)}`, revision: Math.max(later.taskRevision, earlier.taskRevision), self: later.actor, other: earlier.actor, otherDisplayName: options.display(earlier.actor), symbols: { self: rightScope[0] ?? `${guardText("任务#", "Task#")}${result.target || guardText("目标", "target")}`, other: leftScope[0] ?? `${guardText("任务#", "Task#")}${result.target || guardText("目标", "target")}` }, beforeSignature: earlier.task, afterSignature: later.task, ruleId: "intent-target-conflict", zone: "grey", decision: "lock", summaryZh: result.explanation, explanationZh: result.explanation, suggestionZh: result.suggestion };
          const action = arbitrate({ left: later.actor, right: earlier.actor, later: later.actor }, conflict, options.mode);
          emit({ type: "arbitration_action", point: "intent", conflict, action });
          if (action.type === "owner-card") {
            const card = cards.open(conflict, [later, earlier], guardText("双方任务要求同一目标具有不同的行为，等待属主协商。", "Both tasks require different behavior for the same target; waiting for the owners to negotiate."), action.recipients);
            cards.suggestion(card.id, result.suggestion ? { explanation: result.explanation, suggestion: result.suggestion } : undefined);
          } else if (action.type === "retry-agent") {
            automaticRetries += 1;
            const blockers = sameOwnerWaits.get(later.actor.runId) ?? new Set<string>();
            blockers.add(earlier.actor.runId);
            sameOwnerWaits.set(later.actor.runId, blockers);
            setRunStatus(later.actor.runId, "waiting");
          } else {
            stoppedIntents.add(later.actor.runId);
            await hooks.get(later.actor.runId)?.cancel();
          }
        })().catch((error) => {
          intentChecks.delete(key);
          emit({ type: "intent_check_error", inputHash: key, reason: error instanceof Error ? error.message : String(error) });
          if (!adviceController.signal.aborted && !signal.aborted && !cancelledIntents.has(runId)) options.guard.notifyOwner(runId, guardText("任务意图检查未能完成，请留意其他成员的任务与计划。", "The task intent check did not finish; watch the other members' tasks and plans."));
        });
        intentChecks.set(key, operation);
      }
      await operation;
    }));
  }
  function waitingIntentCard(runId: string) {
    return cards.list().find((card) => card.status === "waiting" && card.conflict.ruleId === "intent-target-conflict" && [card.conflict.self, card.conflict.other].some((actor) => actor.kind === "agent" && actor.runId === runId));
  }
  function setRunStatus(runId: string, status: "running" | "waiting" | "blocked") {
    const intent = board.get(runId);
    if (intent) board.statusForActors([intent.actor], status, cards.waitingActors());
  }
  function injection(runId: string, scope?: string[]) {
    const intent = board.get(runId); if (!intent) return "";
    const inferred = options.index.listFiles?.().flatMap((file) => options.index.symbolsInFile(file).filter((symbol) => intent.task.includes(symbol.name) || intent.task.includes(file)).map((symbol) => symbol.key)) ?? [];
    const result = buildIntentInjection({ enabled: options.injection, actor: intent.actor, scope: scope?.length ? scope : [...intent.plannedScope, ...intent.actualScope, ...inferred], intents: board.list(), changes: options.active().flatMap((set) => [...set.files.values()].flatMap((file) => (file.symbols ?? []).map((symbol) => ({ actor: set.actor, symbol: symbol.key, summary: symbol.after.slice(0, 300) })))), related, display: options.display });
    if (options.injection) emit({ type: "intent_injected", actor: intent.actor, inputHash: result.hash, count: result.count });
    return result.text;
  }
  function pause(runId: string, request: AgentPermissionRequest, card: OwnerCard) {
    const key = `${runId}:${request.id}`;
    pending.set(key, { runId, requestId: request.id, cardId: card.id }); setRunStatus(runId, "blocked");
    return { decision: "lock" as const, defer: true, onRejected: () => { pending.delete(key); } };
  }
  function openCard(conflict: GuardConflict, input: Judgement["input"], recipients: string[]) {
    const existing = cards.list().find((card) => card.status === "waiting" && [card.conflict.self, card.conflict.other].some((actor) => participantKey(actor) === participantKey(conflict.self)) && [card.conflict.self, card.conflict.other].some((actor) => participantKey(actor) === participantKey(conflict.other)) && related([conflict.symbols.self, conflict.symbols.other], [card.conflict.symbols.self, card.conflict.symbols.other]));
    if (existing) return existing;
    const intents = [conflict.self, conflict.other].flatMap((actor) => actor.kind === "agent" && board.get(actor.runId) ? [board.get(actor.runId)!] : []);
    const path = input?.path?.hops.map((hop) => `${hop.from} ${hop.kind} ${hop.to}`).join(guardText("；", "; ")) ?? guardText("同一符号", "same symbol");
    const card = cards.open(conflict, intents, path, recipients);
    void Promise.resolve().then(() => options.suggest?.(conflict, intents, input, adviceController.signal)).then((suggestion) => cards.suggestion(card.id, suggestion)).catch((error) => { cards.suggestion(card.id); emit({ type: "arbitration_suggestion_error", reason: error instanceof Error ? error.message : String(error) }); });
    return card;
  }
  async function judge(runId: string, request: AgentPermissionRequest, proposals: AgentTextProposal[], signal: AbortSignal): Promise<Judgement & { defer?: boolean }> {
    emit({ type: "agent_proposal", actor: options.guard.actor(runId), requestId: request.id, proposals });
    setRunStatus(runId, "waiting");
    const scope = [...new Set(proposals.flatMap((proposal) => [...proposalSymbolKeys(proposal)]))];
    await checkIntents(runId, signal);
    if (signal.aborted) return { decision: "lock", message: guardText("检查已经取消，请重新读取文件后修改。", "The check was cancelled; reread the files and edit again.") };
    const blockers = sameOwnerWaits.get(runId);
    if (blockers?.size) {
      for (const earlier of blockers) if (!await waitForPriorTask(runId, earlier, signal)) return { decision: "lock", message: guardText("同属主任务仍在执行，请停止相关修改并查看任务状态。", "A same-owner task is still running; stop the related edits and check the task status.") };
      sameOwnerWaits.delete(runId);
      setRunStatus(runId, "running");
      return { decision: "lock", message: guardText("同属主的前一项任务已经结束，请重新读取文件，按你的新要求生成修改。", "The previous same-owner task has ended; reread the files and produce the edit for your new request.") };
    }
    const existing = cards.list().find((card) => card.status === "waiting" && [card.conflict.self, card.conflict.other].some((actor) => actor.kind === "agent" && actor.runId === runId) && (card.conflict.ruleId === "intent-target-conflict" || related(scope, [card.conflict.symbols.self, card.conflict.symbols.other])));
    if (existing) return pause(runId, request, existing);
    let result = await options.guard.judge(runId, proposals, signal);
    if (!result.conflict || result.decision !== "lock") {
      setRunStatus(runId, "running");
      const approve = result.onApproved;
      return { ...result, ...(result.decision === "lock" ? { message: [result.message, injection(runId, scope)].filter(Boolean).join("\n\n") } : {}), onApproved: () => { approve?.(); board.actual(runId, scope); void checkIntents(runId); } };
    }
    const conflict = result.conflict;
    const action = arbitrate({ left: conflict.self as Participant, right: conflict.other as Participant, later: conflict.self as Participant }, conflict, options.mode);
    emit({ type: "arbitration_action", conflict, action });
    if (action.type === "owner-card") {
      const card = openCard(conflict, result.input, action.recipients);
      if (card.status !== "waiting") return { ...result, message: card.status === "accepted" ? guardText(`双方已采纳建议：${card.suggestion}。请调整本次修改并重新读取文件。`, `Both sides accepted the suggestion: ${card.suggestion}. Adjust this edit and reread the files.`) : guardText("此冲突已经处理，请重新读取文件并调整修改。", "This conflict has been handled; reread the files and adjust the edit.") };
      return pause(runId, request, card);
    }
    if (action.type === "retry-agent" && conflict.other.kind === "agent") {
      const otherRunId = conflict.other.runId;
      const retryKey = `${runId}:${otherRunId}`;
      while ((retryCounts.get(retryKey) ?? 0) < 2 && result.decision === "lock") {
        retryCounts.set(retryKey, (retryCounts.get(retryKey) ?? 0) + 1);
        automaticRetries += 1;
        emit({ type: "arbitration_retry", actor: conflict.self, other: conflict.other, attempt: retryCounts.get(retryKey) });
        if (hooks.has(otherRunId)) await waitForRun(otherRunId, signal);
        if (signal.aborted) break;
        result = await options.guard.judge(runId, proposals, signal);
      }
      if (result.decision === "lock") options.guard.notifyOwner(runId, guardText("同属主自动处理未完成，请检查关联任务。", "Same-owner automatic handling did not finish; check the related tasks."), conflict);
      else {
        result.onRejected?.(); setRunStatus(runId, "running");
        return { decision: "lock", message: guardText("前一个同属主任务已经结束，本次提案需要基于当前版本重新生成。请重新读取关联文件后继续修改。", "The previous same-owner task has ended; regenerate this proposal from the current version. Reread the related files and continue.") };
      }
    }
    for (const memberId of action.lightRecipients) {
      const event: Interruption = { memberId, at: options.clock.now(), level: "light", kind: action.kind, pairId: conflict.pairId, revision: conflict.revision };
      if (!interruptions.some((entry) => entry.memberId === memberId && entry.pairId === event.pairId && entry.revision === event.revision && entry.level === "light")) options.guard.notifyOwner(runId, conflict.summaryZh, conflict);
    }
    setRunStatus(runId, "running");
    const context = injection(runId, scope);
    return { ...result, message: [result.message, context].filter(Boolean).join("\n\n") };
  }
  function waitForRun(runId: string, signal: AbortSignal) {
    return new Promise<"finished" | "timeout" | "cancelled">((resolve) => {
      const waiters = finished.get(runId) ?? new Set();
      const timer = options.clock.setTimeout(() => finish("timeout"), 300_000);
      function finish(reason: "finished" | "timeout" | "cancelled") { options.clock.clearTimeout(timer); signal.removeEventListener("abort", aborted); waiters.delete(done); resolve(reason); }
      const done = () => finish("finished");
      const aborted = () => finish("cancelled");
      waiters.add(done); finished.set(runId, waiters); signal.addEventListener("abort", aborted, { once: true }); if (signal.aborted) aborted();
    });
  }
  async function waitForPriorTask(runId: string, earlier: string, signal: AbortSignal) {
    for (let attempt = 0; attempt < 2 && !["done", "reverted"].includes(board.get(earlier)?.status ?? "done"); attempt += 1) {
      if (await waitForRun(earlier, signal) === "cancelled") return false;
    }
    if (["done", "reverted"].includes(board.get(earlier)?.status ?? "done")) return true;
    options.guard.notifyOwner(runId, guardText("同属主任务等待超时，后到的任务已经取消，请确认前一项任务的状态。", "Same-owner task wait timed out; the later task was cancelled. Check the status of the earlier task."), undefined, "action");
    await hooks.get(runId)?.cancel();
    return false;
  }
  return {
    document, board, cards, judge, injection, checkIntents,
    async beforeRun(runId: string, signal: AbortSignal) {
      await checkIntents(runId, signal);
      if (stoppedIntents.has(runId)) { await hooks.get(runId)?.cancel(); return ""; }
      for (const earlier of sameOwnerWaits.get(runId) ?? []) if (!await waitForPriorTask(runId, earlier, signal)) return "";
      sameOwnerWaits.delete(runId);
      if (signal.aborted) return "";
      setRunStatus(runId, "running");
      const instructions: string[] = [];
      for (let card = waitingIntentCard(runId); card && !signal.aborted; card = waitingIntentCard(runId)) {
        instructions.push(await new Promise<string>((resolve) => {
          const waiters = intentWaiters.get(card.id) ?? new Set();
          const done = (instruction: string) => { signal.removeEventListener("abort", aborted); waiters.delete(done); resolve(instruction); };
          const aborted = () => done("");
          waiters.add(done); intentWaiters.set(card.id, waiters);
          signal.addEventListener("abort", aborted, { once: true });
          if (signal.aborted) aborted();
        }));
      }
      for (const accepted of cards.list().filter((card) => card.status === "accepted" && card.conflict.ruleId === "intent-target-conflict" && card.suggestion && [card.conflict.self, card.conflict.other].some((actor) => actor.kind === "agent" && actor.runId === runId))) instructions.push(guardText(`双方属主已经同意以下方案：${accepted.suggestion}。请按此方案执行任务。`, `Both owners agreed on this plan: ${accepted.suggestion}. Execute the task accordingly.`));
      return [...new Set(instructions.filter(Boolean))].join("\n");
    },
    plan(runId: string, message: string) {
      const before = board.get(runId)?.plannedScope.join("\n");
      board.plan(runId, message);
      if (board.get(runId)?.plannedScope.join("\n") !== before) void checkIntents(runId);
    },
    observe(conflict: GuardConflict, input: Judgement["input"]) {
      const action = arbitrate({ left: conflict.self as Participant, right: conflict.other as Participant, later: conflict.self as Participant }, conflict, options.mode);
      emit({ type: "arbitration_action", point: "T1", conflict, action });
      if (action.type === "owner-card") openCard(conflict, input, action.recipients);
      for (const memberId of action.lightRecipients) {
        const event: Interruption = { memberId, at: options.clock.now(), kind: action.kind, level: "light", pairId: conflict.pairId, revision: conflict.revision };
        if (interruptions.some((entry) => entry.memberId === memberId && entry.pairId === event.pairId && entry.revision === event.revision)) continue;
        const agent = [conflict.self, conflict.other].find((actor) => actor.kind === "agent");
        if (agent?.kind === "agent") options.guard.notifyOwner(agent.runId, conflict.summaryZh, conflict);
      }
    },
    act(cardId: string, memberId: string, action: "accept" | "yield" | "chat") {
      const card = cards.act(cardId, memberId, action);
      emit({ type: "ui_action", action: `arbitration_${action}`, cardId, memberId, pairId: card.conflict.pairId, actors: [card.conflict.self, card.conflict.other] });
      return card;
    },
    recordInterruption(event: Interruption) {
      if (interruptions.some((entry) => entry.memberId === event.memberId && entry.pairId === event.pairId && entry.revision === event.revision && entry.level === event.level)) return;
      interruptions.push(event); emit({ type: "interruption", ...event }); options.changed();
    },
    review(runId: string, conflict: GuardConflict, input: Judgement["input"]): Promise<"revert" | "continue" | "retry" | "warn"> {
      const action = arbitrate({ left: conflict.self as Participant, right: conflict.other as Participant, later: conflict.self as Participant }, conflict, options.mode);
      emit({ type: "arbitration_action", point: "T3", conflict, action });
      if (action.type === "retry-agent" && conflict.other.kind === "agent") {
        return (async () => {
          if ((runOrder.get(runId) ?? 0) < (runOrder.get(conflict.other.kind === "agent" ? conflict.other.runId : "") ?? 0)) return "continue" as const;
          const hook = hooks.get(runId);
          if (!hook?.continue || (continuationCounts.get(runId) ?? 0) >= 2) { options.guard.notifyOwner(runId, guardText("同属主自动处理未完成，请检查关联任务。", "Same-owner automatic handling did not finish; check the related tasks."), conflict); return "warn" as const; }
          continuationCounts.set(runId, (continuationCounts.get(runId) ?? 0) + 1);
          automaticRetries += 1;
          if (conflict.other.kind === "agent" && hooks.has(conflict.other.runId)) await waitForRun(conflict.other.runId, adviceController.signal);
          await hook.continue(guardText(`同属主关联任务已经结束，请重新读取 ${conflict.symbols.other}，调整 ${conflict.symbols.self} 以使用当前接口和行为，并运行测试。`, `The related same-owner task has ended. Reread ${conflict.symbols.other}, adjust ${conflict.symbols.self} to the current interface and behavior, and run the tests.`));
          return "retry" as const;
        })();
      }
      if (action.type !== "owner-card") return Promise.resolve("revert");
      const card = openCard(conflict, input, action.recipients);
      if (card.status !== "waiting") return Promise.resolve(card.status === "accepted" ? "warn" : card.yieldingOwner === board.get(runId)?.owner ? "revert" : "retry");
      return new Promise((resolve) => { const waiters = reviewWaiters.get(card.id) ?? new Map(); waiters.set(runId, resolve); reviewWaiters.set(card.id, waiters); });
    },
    cancel(runId: string) { cancelledIntents.add(runId); intentController(runId).abort(); cards.closeRun(runId); },
    attach(runId: string, runHooks: RunHooks) { hooks.set(runId, runHooks); if (!runOrder.has(runId)) runOrder.set(runId, ++runSequence); },
    finish(runId: string, reverted: boolean) {
      intentController(runId).abort();
      cards.closeRun(runId, "intent-target-conflict");
      if (reverted) cards.closeRun(runId); else cards.finishRun(runId);
      if (board.get(runId)) board.status(runId, reverted ? "reverted" : "done");
      const hook = hooks.get(runId); if (hook) completedHooks.set(runId, hook);
      hooks.delete(runId); for (const done of finished.get(runId) ?? []) done(); finished.delete(runId);
    },
    basis(actor: ActorRef, symbols: string[], revision: number) { for (const intent of board.list()) if (!["done", "reverted"].includes(intent.status) && participantKey(intent.actor) !== participantKey(actor) && related([...intent.plannedScope, ...intent.actualScope], symbols)) for (const symbol of symbols) board.basis(intent.actor.runId, symbol, revision); },
    stats() { return { members: interruptionStats(interruptions, options.clock.now()), automaticRetries, ...cards.stats() }; },
    async dispose() { adviceController.abort(); await cards.dispose(); await Promise.all(intentChecks.values()); removeNoticeListener(); hooks.clear(); completedHooks.clear(); for (const waiters of finished.values()) for (const done of waiters) done(); if (docs.get(documentName) === document) docs.delete(documentName); document.destroy = destroy; destroy(); }
  };
}
