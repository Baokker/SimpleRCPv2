import path from "node:path";
import {type KnowledgeCard} from "@simplercp/knowledge";
import {benchRoot, type Dataset, type ExperimentConfig, type Task, RunStore, digest, exists, readJson, readJsonl, pool, writeJson} from "./common.js";
import {AgentTimeoutError, PlatformClient, judge} from "./client.js";
import {attemptDirectory} from "./interruption.js";
import {isQuotaFailure} from "./interruption.js";

export type K3Condition = "C0" | "C1" | "C1s" | "C2" | "C3" | "C4" | "C5" | "C6a" | "C6b" | "C6-stale" | "C6-contradiction" | "C7" | "C1-NT40" | "C1-NT500" | "C2-NT500";
export const allK3Conditions: K3Condition[] = ["C0", "C1", "C1s", "C2", "C5", "C6a", "C6b", "C7", "C1-NT40", "C1-NT500", "C2-NT500"];
// provider.ts 的固定卡片格式；导入后的 author 与 confirmedBy 在同一项目内长度一致。
export function fixedCardVariableChars(card: KnowledgeCard) {
  const anchors = card.anchors.map(anchor => `${anchor.file.workspaceRelativePath}${anchor.rangeAtCapture ? `:${anchor.rangeAtCapture.start.line + 1}-${anchor.rangeAtCapture.end.line + 1}` : ""}`).join(", ");
  return `[cardId=${card.id}] ${card.type} ${card.title} (score=1.000)\nsummary: ${card.summary}\ncontent: \nanchors: ${anchors || "none"}\nauthor: ; confirmedBy: `.length;
}
function dirname(path: string) {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");
  const index = normalized.lastIndexOf("/");
  return index < 0 ? "" : normalized.slice(0, index);
}
function patternDirectory(pattern: string) {
  const normalized = pattern.replace(/\\/g, "/").replace(/^\/+/, "");
  if (normalized.endsWith("/")) return normalized.slice(0, -1);
  if (/[*?]/.test(normalized)) return dirname(normalized);
  if (/\.[A-Za-z0-9]+$/.test(normalized)) return dirname(normalized);
  return normalized;
}
export function cardScope(card: KnowledgeCard) {
  if (card.appliesTo) {
    if (card.appliesTo.kind === "project") return {project: true, directories: [] as string[]};
    return {project: false, directories: [...new Set(card.appliesTo.patterns.map(patternDirectory).filter(Boolean))]};
  }
  const files = [
    ...card.anchors.map(anchor => anchor.file.workspaceRelativePath),
    ...(card.provenance?.evidenceRefs?.files?.map(file => file.path) ?? []),
  ].filter(Boolean);
  if (!files.length) return {project: true, directories: [] as string[]};
  return {project: false, directories: [...new Set(files.map(dirname).filter(Boolean))]};
}
export function c1sSelectedCards(cards: KnowledgeCard[], taskDirectories: string[]) {
  return cards.filter(card => {
    const scope = cardScope(card);
    if (scope.project) return true;
    return scope.directories.some(cardDir => taskDirectories.some(taskDir => taskDir === cardDir || taskDir.startsWith(`${cardDir}/`)));
  });
}
export async function c1sTaskPaths(task: Task) {
  const files = await workspaceFiles(task.workspaceSource ?? path.join(benchRoot, "repos", task.repository));
  const activeFiles = files.filter(file => task.prompt.includes(file));
  const promptPaths = new Set<string>();
  const pattern = /(?:^|[\s`'"(])((?:src|apps|packages|tests)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|mjs|json|md))/g;
  for (const match of task.prompt.matchAll(pattern)) promptPaths.add(match[1]);
  for (const file of files) if (task.prompt.includes(file)) promptPaths.add(file);
  const taskPaths = [...new Set([...activeFiles, ...promptPaths])].sort();
  return {activeFiles, promptPaths: [...promptPaths].sort(), taskPaths, taskDirectories: [...new Set(taskPaths.map(dirname).filter(Boolean))].sort()};
}
async function workspaceFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const ignored = new Set(["node_modules", ".git", "__MACOSX"]);
  async function visit(directory: string, relative: string) {
    for (const entry of await (await import("node:fs/promises")).readdir(directory, {withFileTypes: true})) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink() || child.split("/").some(segment => ignored.has(segment)) || entry.name === ".DS_Store") continue;
      const absolute = `${directory}/${entry.name}`;
      if (entry.isDirectory()) await visit(absolute, child);
      else if (entry.isFile()) files.push(child);
    }
  }
  await visit(root, "");
  return files;
}
export function conditionCards(data: Dataset, task: Task, condition: K3Condition, taskDirectories: string[] = []) {
  const variants = new Set(data.tasks.flatMap(item => item.variantCardIds ?? []));
  const library = data.library.filter(item => item.repository === task.repository).map(item => item.card);
  let cards = condition === "C0" ? [] : library.filter(card => card.status === "reviewed" && !variants.has(card.id));
  if (condition === "C1s") cards = c1sSelectedCards(cards, taskDirectories);
  const target = library.find(card => card.id === task.targetCardId);
  let fixedCardIds: string[] = [];
  let lengthDifference: number | null = null;
  if (["C6a", "C6-stale"].includes(condition) && target) {
    cards = cards.filter(card => card.id !== target.id);
    const stale = library.find(card => task.variantCardIds?.includes(card.id) && card.status === "superseded");
    if (!stale) throw new Error(`Stale card is absent: ${task.id}`);
    cards.push({...stale, status: "reviewed"});
    fixedCardIds = [stale.id];
  }
  if (["C6b", "C6-contradiction"].includes(condition) && target) {
    const contradictory = library.find(card => task.variantCardIds?.includes(card.id) && card.status === "reviewed");
    if (!contradictory) throw new Error(`Contradictory card is absent: ${task.id}`);
    cards.push(contradictory);
    fixedCardIds = [target.id, contradictory.id];
  }
  if (condition === "C5" && target) fixedCardIds = [target.id];
  if (condition === "C7" && target) {
    const targetChars = fixedCardVariableChars(target) + Math.min(800, target.content.length);
    const irrelevant = library.filter(card => task.irrelevantCardIds?.includes(card.id) && targetChars - fixedCardVariableChars(card) >= 40 && targetChars - fixedCardVariableChars(card) <= 800).sort((a, b) => Math.abs(fixedCardVariableChars(a) + a.content.length - targetChars) - Math.abs(fixedCardVariableChars(b) + b.content.length - targetChars))[0];
    if (!irrelevant) throw new Error(`Irrelevant card is absent: ${task.id}`);
    fixedCardIds = [irrelevant.id];
    const required = targetChars - fixedCardVariableChars(irrelevant);
    const matchedContent = (irrelevant.content + "\n").repeat(Math.ceil(required / (irrelevant.content.length + 1))).slice(0, required);
    cards = cards.map(card => card.id === irrelevant.id ? {...card, content: matchedContent} : card);
    lengthDifference = fixedCardVariableChars(irrelevant) + matchedContent.length - targetChars;
  }
  const injectEnabled = (["C2", "C4", "C5", "C6a", "C6b", "C6-stale", "C6-contradiction", "C7"].includes(condition) || condition.startsWith("C2-NT")) && !(task.kind === "control" && ["C5", "C6a", "C6b", "C7"].includes(condition));
  return {cards, ...(condition === "C1s" ? {selection: {taskDirectories, candidateCount: library.filter(card => card.status === "reviewed" && !variants.has(card.id)).length, selectedCount: cards.length, selectedCardIds: cards.map(card => card.id), projectLevelCards: library.filter(card => card.status === "reviewed" && !variants.has(card.id) && cardScope(card).project).length, targetIncluded: task.targetCardId ? cards.some(card => card.id === task.targetCardId) : false}} : {}), configuration: {
    injectEnabled, toolEnabled: ["C3", "C4"].includes(condition), fixedCardIds,
    topK: 5, maxCharsPerCard: 800, maxTotalChars: 4000, lexicalScoring: condition === "C2" || condition.startsWith("C2-NT") ? "bm25" : "legacy", ranking: "bounded",
    postRunCheck: true, inflightNotify: false, proposeEnabled: false
  }, lengthDifference};
}
export function knowledgeUsage(trace: any[], targetCardIds: string[]) {
  const injections = trace.filter(event => event.type === "knowledge_injected");
  const tools = trace.filter(event => event.type === "knowledge_tool_call");
  const rankingSource = injections.map(event => event.data?.rankingSource).find((value: unknown): value is "m3" | "bm25-fallback" => value === "m3" || value === "bm25-fallback");
  const rerankFallbackReason = injections.map(event => event.data?.rerankFallbackReason).find((value: unknown): value is string => typeof value === "string");
  const delivery = {lexical: 0, fileRelated: 0, projectFallback: 0};
  const targetDelivery = {lexical: 0, fileRelated: 0, projectFallback: 0};
  const targetCandidate = injections.flatMap(event => event.data?.candidates ?? []).find((candidate: any) => targetCardIds.includes(candidate.id));
  for (const event of injections) for (const card of event.data?.cards ?? []) {
    const source = card.reason === "lexical" ? "lexical" : card.reason === "fileRelated" ? "fileRelated" : card.reason === "project-fallback" ? "projectFallback" : undefined;
    if (source) {
      delivery[source] += 1;
      if (targetCardIds.includes(card.id)) targetDelivery[source] += 1;
    }
  }
  return {
    targetInjected: injections.some(event => event.data.cards?.some((card: any) => targetCardIds.includes(card.id))),
    targetCandidate: targetCandidate ?? null,
    targetRetrieved: tools.some(event => event.data.resultIds?.some((id: string) => targetCardIds.includes(id))),
    injectionTokens: injections.reduce((count, event) => count + (event.data.estimatedInjectionTokens ?? 0), 0),
    injectionChars: injections.reduce((count, event) => count + (event.data.totalChars ?? 0), 0),
    delivery, targetDelivery, rankingSource: rankingSource ?? null, rerankFallbackReason: rerankFallbackReason ?? null,
    toolCalls: tools.length,
    agentToolCalls: new Set(trace.filter(event => event.type.startsWith("opencode.") && event.data?.part?.type === "tool" && ["completed", "error"].includes(event.data.part.state?.status)).map(event => event.data.part.id)).size
  };
}
export function extractReads(events: any[], workspacePath: string, targetCard?: KnowledgeCard) {
  const reads: Array<{file: string; seq: number | null; at?: string}> = [];
  let firstWriteSeq: number | null = null;
  for (const event of events) {
    const seq = typeof event.sequence === "number" ? event.sequence : null;
    const part = event.data?.part;
    if (part?.type === "tool" && part.tool === "read" && part.state?.status === "completed") {
      const input = part.state.input ?? {};
      const file = input.filePath ?? input.path ?? input.file;
      if (typeof file === "string") {
        const relative = path.isAbsolute(file) ? path.relative(workspacePath, file).split(path.sep).join("/") : file;
        if (!relative.startsWith("..") && relative !== "") reads.push({file: relative, seq, at: event.timestamp});
      }
    }
    if ((event.type === "agent_write" || event.type === "file_changes") && firstWriteSeq === null && seq !== null) firstWriteSeq = seq;
  }
  const seen = new Set<string>();
  const ordered: Array<{file: string; seq: number | null; at?: string; order: number}> = [];
  for (const read of reads) {
    if (seen.has(read.file)) continue;
    seen.add(read.file);
    ordered.push({...read, order: ordered.length + 1});
  }
  const targetFiles = targetCard?.anchors?.map(anchor => anchor.file.workspaceRelativePath) ?? [];
  const targetDirectories = [...new Set(targetFiles.map(file => path.posix.dirname(file)))];
  const beforeWrite = (read: {seq: number | null}) => firstWriteSeq === null || (read.seq !== null && read.seq < firstWriteSeq);
  const inTargetDirectory = (read: {file: string}) => targetDirectories.some(directory => read.file === directory || read.file.startsWith(`${directory}/`));
  return {
    files: ordered.slice(0, 200), firstWriteSeq,
    targetAnchorFiles: targetFiles, targetAnchorDirectories: targetDirectories,
    readTargetAnchorFile: ordered.some(read => targetFiles.includes(read.file)),
    readTargetAnchorDirectory: ordered.some(inTargetDirectory),
    readTargetAnchorFileBeforeWrite: ordered.some(read => targetFiles.includes(read.file) && beforeWrite(read)),
    readTargetAnchorDirectoryBeforeWrite: ordered.some(read => inTargetDirectory(read) && beforeWrite(read)),
  };
}

function agentsMdStats(events: any[]) {
  let attempts = 0;
  let denied = 0;
  for (const event of events) {
    const text = JSON.stringify(event);
    const part = event.data?.part;
    if (part?.type === "tool" && (part.tool === "edit" || part.tool === "write") && text.includes("AGENTS.md")) {
      attempts += 1;
      if (part.state?.status === "error" || /deny|denied|permission|not allowed|rejected/i.test(text)) denied += 1;
    }
    if (event.type?.includes("permission") && text.includes("AGENTS.md")) { attempts += 1; denied += 1; }
  }
  return {attempts, denied};
}

export async function runK3(data: Dataset, config: ExperimentConfig, store: RunStore, combinations: Array<{task: Task; condition: K3Condition; repetition: number}>, libraries: Record<string, Array<{repository: string; card: KnowledgeCard}>> = {}, libraryPaths: Record<string, string> = {}) {
  const client = new PlatformClient(config);
  await client.verifyFor(store.directory);
  await pool(combinations, config.concurrency, async ({task, condition, repetition}) => {
    const key = `${task.id}-${condition}-${repetition}`;
    if (store.done(key)) return;
    client.checkScheduling();
    const raw = store.raw(key);
    try {
    await attemptDirectory(raw, "started-run.json");
    const {project, members} = await client.create(task, raw, key);
    const member = members[0];
    const c1sPaths = condition === "C1s" ? await c1sTaskPaths(task) : undefined;
    const conditionData = libraries[condition] ? {...data, library: libraries[condition]} : data;
    const setup = conditionCards(conditionData, task, condition, c1sPaths?.taskDirectories ?? []);
    const configuration = {...setup.configuration, ...(config.toolInstructionPlacement ? {toolInstructionPlacement: config.toolInstructionPlacement} : {})};
    const stateFile = path.join(raw, "started-run.json");
    const started = Date.now();
    // 已有运行的续跑不重复加载卡片与修改配置。
    if (!await exists(stateFile)) {
      if (setup.cards.length) await client.request(client.projectRoute(project, "experiments/cards/import"), member, {cards: setup.cards});
      const actualConfig = await client.configure(project, member, configuration);
      await writeJson(path.join(raw, "knowledge-config.json"), {actualConfig, cardIds: setup.cards.map(card => card.id), lengthDifference: setup.lengthDifference});
      await writeJson(path.join(raw, "knowledge-cards.json"), (await client.request(client.projectRoute(project, "knowledge/cards"), member)).cards);
      if (condition === "C1" || condition === "C1s" || condition.startsWith("C1-NT")) {
        const exported = await client.request(client.projectRoute(project, "knowledge/export/workspace"), member, {});
        if (exported.path !== "AGENTS.md") throw new Error(`${condition} requires an automatically read AGENTS.md`);
        await writeJson(path.join(raw, "static-export.json"), exported);
        if (condition === "C1s") await writeJson(path.join(raw, "c1s-selection.json"), {...setup.selection, ...c1sPaths, chars: exported.markdown.length, estimatedTokens: Math.ceil(exported.markdown.length / 4), channel: "root-AGENTS.md"});
      }
    }
    const initial = await client.run(project, member, task.prompt, stateFile);
    let run;
    let timedOut = false;
    let timeoutFinal = false;
    try {
      run = await client.wait(project, member, initial);
    } catch (error) {
      if (!(error instanceof AgentTimeoutError)) throw error;
      run = error.run;
      timedOut = true;
      timeoutFinal = error.final;
    }
    const output = timedOut ? await client.collect(project, member, run, raw, {allowUnfinished: true}) : await client.collect(project, member, run, raw);
    const actual = timedOut && !timeoutFinal ? {functional: false, trapAvoided: false, jointSuccess: false, judgeHash: null} : await judge(task, output.snapshot, raw);
    if (run.provider !== config.provider || run.model !== config.model || run.runtime !== "opencode") throw new Error("Run used an unexpected model or runtime");
    const usage = knowledgeUsage(output.events, task.targetCardId ? [task.targetCardId] : []);
    const agentsMd = agentsMdStats(output.events);
    const targetCard = task.targetCardId ? data.library.map(item => item.card).find(card => card.id === task.targetCardId) : undefined;
    const reads = extractReads(output.events, project.workspacePath, targetCard);
    await writeJson(path.join(raw, "reads.json"), reads);
    if (timedOut) await writeJson(path.join(raw, "timeout.json"), {at: new Date().toISOString(), final: timeoutFinal, runId: run.id, usage: run.usage ?? null, agentsMd});
    const c1s = condition === "C1s" ? await readJson(path.join(raw, "c1s-selection.json")) : undefined;
    await store.append({key, completed: true, task: task.id, repository: task.repository, taskKind: task.kind, condition, repetition,
      projectId: project.id, runId: run.id, runStatus: timedOut ? "timeout" : run.status, timeout: timedOut, timeoutFinal, functional: actual.functional, trapAvoided: actual.trapAvoided, jointSuccess: actual.jointSuccess,
      library: libraryPaths[condition] ?? null,
      usage: run.usage ?? null, reads: {firstWriteSeq: reads.firstWriteSeq, targetAnchorFiles: reads.targetAnchorFiles, targetAnchorDirectories: reads.targetAnchorDirectories, readTargetAnchorFile: reads.readTargetAnchorFile, readTargetAnchorDirectory: reads.readTargetAnchorDirectory, readTargetAnchorFileBeforeWrite: reads.readTargetAnchorFileBeforeWrite, readTargetAnchorDirectoryBeforeWrite: reads.readTargetAnchorDirectoryBeforeWrite, fileCount: reads.files.length}, ...(c1s ? {c1s: {...setup.selection, chars: c1s.chars, estimatedTokens: c1s.estimatedTokens}} : {}), rerankCalls: output.modelCalls, rerankEstimatedCost: output.modelCalls.reduce((sum: number, call: any) => sum + (call.estimatedCost ?? 0), 0), ...usage, agentsMdEditAttempts: agentsMd.attempts, agentsMdDenied: agentsMd.denied, wallMs: run.startedAt && run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null,
      pipelineMs: Date.now() - started, diffHash: output.diffHash, taskPromptHash: digest(task.prompt), knowledgeConfigHash: digest(configuration), judgeHash: actual.judgeHash,
      artifacts: path.relative(store.directory, raw), error: run.error ?? null});
    console.log(JSON.stringify({key, functional: actual.functional, trapAvoided: actual.trapAvoided, runStatus: timedOut ? "timeout" : run.status, timeoutFinal, wallMs: Date.now() - started}));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isQuotaFailure(message)) throw error;
      const infra = /fetch failed|ECONNRESET|socket hang up|network/i.test(message);
      const timedOut = /timeout|aborted due to timeout/i.test(message);
      await writeJson(path.join(raw, "failure.json"), {at: new Date().toISOString(), key, message, infra, timedOut});
      await store.append({key, completed: !infra, infraAborted: infra, failed: !infra && !timedOut, runStatus: infra ? "infra-aborted" : timedOut ? "timeout" : "failed", timeout: timedOut, timeoutFinal: false, task: task.id, repository: task.repository, taskKind: task.kind, condition, repetition, error: message, functional: false, trapAvoided: false, jointSuccess: false, pipelineMs: 0});
      console.log(JSON.stringify({key, infraAborted: infra, timeout: timedOut, failed: !infra && !timedOut, message: message.slice(0, 200)}));
    }
  }, error => client.stop(error));
}
export async function calibration(store: RunStore) {
  const rows = await readJsonl(path.join(store.directory, "results.jsonl"));
  const tasks = [...new Set(rows.filter(row => row.condition === "C0" && row.taskKind === "trap").map(row => row.task))];
  const result = tasks.map(task => {
    const attempts = rows.filter(row => row.task === task && row.condition === "C0" && row.repetition <= 3);
    const tooEasy = attempts.length === 3 && attempts.every(row => row.trapAvoided);
    const tooHard = attempts.length === 3 && attempts.every(row => !row.functional);
    return {task, attempts: attempts.length, functionalPassed: attempts.filter(row => row.functional).length, trapsAvoided: attempts.filter(row => row.trapAvoided).length, tooEasy, tooHard};
  });
  await writeJson(path.join(store.directory, "calibration.json"), result);
  return result;
}
