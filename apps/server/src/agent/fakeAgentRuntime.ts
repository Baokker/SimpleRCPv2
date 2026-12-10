import fs from "node:fs/promises";
import path from "node:path";
import type { AgentFileChange } from "@simplercp/shared";
import type { AgentRuntime } from "./agentRuntime.js";
import { createRunSessionFilter, OpenCodeEmptyResponseError } from "./openCodeRuntime.js";
import { createPatch } from "diff";

export function createTestAgentRuntime(real: AgentRuntime, fake: AgentRuntime, realKeyConfigured: boolean, getConfiguredModel?: () => string): AgentRuntime {
  const modes = new Map<string, "real" | "fake">();
  const permissionModes = new Map<string, AgentRuntime>();
  const runtimeFor = (sessionId: string) => modes.get(sessionId) === "fake" ? fake : real;
  const usesFake = (value: string) => !realKeyConfigured || /fake-(?:delay|write|reply|permission|edit|tool|bash-edit|on-reject|reasoning)=/.test(value);

  return {
    acquireRun: real.acquireRun ? () => real.acquireRun!() : undefined,
    getCurrentModel: () => getConfiguredModel?.() ?? real.getCurrentModel?.() ?? fake.getCurrentModel?.() ?? "fake-agent",
    replyQuestion: real.replyQuestion ? (input) => real.replyQuestion!(input) : undefined,
    rejectQuestion: real.rejectQuestion ? (input) => real.rejectQuestion!(input) : undefined,
    async status() {
      return {
        ...(await fake.status()),
        version: realKeyConfigured ? "test-runtime" : "fake"
      };
    },
    async prepareWorkspace(workspacePath) {
      return fake.prepareWorkspace?.(workspacePath) ?? false;
    },
    async prepareRun(input) {
      modes.set(input.sessionId, usesFake(input.runPrompt) ? "fake" : "real");
    },
    async createSession(input) {
      const mode = usesFake(input.title) ? "fake" : "real";
      const session = await (mode === "fake" ? fake : real).createSession(input);
      modes.set(session.id, mode);
      return session;
    },
    run(input) {
      return runtimeFor(input.sessionId).run(input);
    },
    getDiff(input) {
      return runtimeFor(input.sessionId).getDiff(input);
    },
    replyPermission(input) {
      const runtime = permissionModes.get(input.requestId) ?? (input.sessionId ? runtimeFor(input.sessionId) : real);
      permissionModes.delete(input.requestId);
      return runtime.replyPermission(input);
    },
    cancel(input) {
      return runtimeFor(input.sessionId).cancel(input);
    },
    async getToolInput(input) { return runtimeFor(input.sessionId).getToolInput?.(input); },
    subscribe(input, listener, onListenerError) {
      const runtime = runtimeFor(input.sessionId);
      const belongsToRun = createRunSessionFilter(input.sessionId);
      return runtime.subscribe(input, async (event) => {
        const belongs = belongsToRun({ type: event.type, properties: event.data });
        const info = event.data.info as { id?: string } | undefined;
        if (belongs && event.type === "session.created" && info?.id) modes.set(info.id, runtime === fake ? "fake" : "real");
        if (event.type === "permission.asked" || event.type === "permission.v2.asked") {
          if (runtime === fake && !belongs) return;
          const requestId = event.data.id ?? event.data.requestID;
          if (typeof requestId === "string") permissionModes.set(requestId, runtime);
        }
        await listener(event);
      }, onListenerError);
    },
    async dispose() {
      await Promise.all([real.dispose(), fake.dispose()]);
      permissionModes.clear();
    }
  };
}

export function createFakeAgentRuntime(options: { editPermission?: "allow" | "ask"; activityConfig?: { waitingMs: number; stalledMs: number } } = {}): AgentRuntime {
  const abortControllers = new Map<string, AbortController>();
  const listeners = new Map<string, Set<(event: { type: string; data: Record<string, unknown> }) => void | Promise<void>>>();
  const permissionWaiters = new Map<string, { resolve: (reply: "once" | "reject") => void; reply404: boolean; sessionId: string; invalidatePeer?: string }>();
  const blockedSessions = new Set<string>();
  const writtenFiles = new Map<string, Set<string>>();
  const messageFiles = new Map<string, Set<string>>();
  let nextMessageId = 0;
  let nextSessionId = 0;
  let nextRequestId = 0;
  const permissions = new Map<string, { sessionId: string; resolve: (value: { reply: "once" | "reject"; message?: string }) => void }>();

  return {
    async status() {
      return {
        runtime: "opencode",
        state: "ready",
        version: "fake",
        model: "fake-agent",
        apiKeyConfigured: true,
        activityConfig: options.activityConfig
      };
    },
    async createSession() {
      nextSessionId += 1;
      return { id: `fake-session-${nextSessionId}` };
    },
    async prepareWorkspace(workspacePath) {
      const gitPath = path.join(workspacePath, ".git");
      try {
        await fs.stat(gitPath);
        return false;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        await fs.mkdir(gitPath, { recursive: true });
        return true;
      }
    },
    async run(input) {
      const messageId = `fake-message-${++nextMessageId}`;
      const runFiles = new Set<string>();
      messageFiles.set(messageId, runFiles);
      const controller = new AbortController();
      abortControllers.set(input.sessionId, controller);
      const emit = async (type: string, data: Record<string, unknown>) => {
        for (const listener of listeners.get(input.sessionId) ?? []) {
          await listener({ type, data });
        }
      };
      await emit("fake.started", { prompt: input.prompt });
      const permissionMarker = input.prompt.match(/fake-permission=(bash|edit|v2|sub-session|multi)/)?.[1];
      if (permissionMarker) {
        const requests = permissionMarker === "multi"
          ? [
              { id: `fake-permission-${input.sessionId}-first`, command: "rm first.txt" },
              { id: `fake-permission-${input.sessionId}-second`, command: "rm second.txt" }
            ]
          : [{ id: `fake-permission-${input.sessionId}`, command: permissionMarker === "edit" ? undefined : "rm fake-agent.txt" }];
        const replies = requests.map((request) => new Promise<"once" | "reject">((resolve) => {
          permissionWaiters.set(request.id, {
            resolve,
            reply404: input.prompt.includes("fake-reply-404"),
            sessionId: input.sessionId,
            invalidatePeer: permissionMarker === "multi" && request.id.endsWith("-first") ? requests[1]?.id : undefined
          });
        }));
        for (const [index, request] of requests.entries()) {
          const permission = permissionMarker === "edit" ? "edit" : "bash";
          const metadata = permissionMarker === "edit"
            ? { filepath: "src/fake-agent.ts", files: [{ movePath: ".env" }] }
            : { command: request.command };
          const eventType = permissionMarker === "v2" ? "permission.v2.asked" : "permission.asked";
          const sessionID = permissionMarker === "sub-session" ? "sub-session" : input.sessionId;
          await emit(eventType, { id: request.id, permission, sessionID, metadata });
          if (permissionMarker !== "multi" && sessionID === input.sessionId && await replies[index]! === "reject") {
            throw new Error("Fake Agent permission was rejected");
          }
        }
        if (permissionMarker === "multi") {
          const resolved = await Promise.all(replies);
          if (blockedSessions.has(input.sessionId)) throw new OpenCodeEmptyResponseError();
          if (resolved.some((reply) => reply === "reject")) throw new OpenCodeEmptyResponseError();
        }
      }
      const reasoning = [...input.prompt.matchAll(/fake-reasoning=([^\n]+)/g)].at(-1)?.[1];
      if (reasoning) {
        await emit("message.part.updated", { part: { id: "reasoning-part", sessionID: input.sessionId, type: "reasoning", text: "" } });
        for (const delta of reasoning.split("|")) await emit("message.part.delta", { sessionID: input.sessionId, partID: "reasoning-part", field: "text", delta: `${delta}\n` });
      }
      const editSessionId = /fake-child=true/.test(input.prompt) ? `${input.sessionId}-child` : input.sessionId;
      if (editSessionId !== input.sessionId) await emit("session.created", { info: { id: editSessionId, parentID: input.sessionId } });
      const bashEdit = [...input.prompt.matchAll(/fake-bash-edit=([^\s]+)/g)].at(-1)?.[1];
      const edit = [...input.prompt.matchAll(/fake-edit=([^\s]+)/g)].at(-1)?.[1] ?? bashEdit;
      const retry = [...input.prompt.matchAll(/fake-on-reject=([^\s]+)/g)].at(-1)?.[1];
      if (edit && edit.includes("=>")) {
        await wait(Number([...input.prompt.matchAll(/fake-before-edit=(\d+)/g)].at(-1)?.[1] ?? 0), controller.signal);
        const apply = async (declaration: string, bypass = false) => {
          const separator = declaration.indexOf(":");
          const arrow = declaration.indexOf("=>", separator + 1);
          if (separator < 1 || arrow < 0) throw new Error("Invalid fake-edit declaration");
          const file = declaration.slice(0, separator);
          const from = decodeURIComponent(declaration.slice(separator + 1, arrow));
          const to = decodeURIComponent(declaration.slice(arrow + 2));
          const absolute = path.resolve(input.workspacePath, file);
          if (!absolute.startsWith(`${path.resolve(input.workspacePath)}${path.sep}`)) throw new Error("Fake Agent edit path must stay inside the project workspace");
          let before: string;
          try { before = await fs.readFile(absolute, "utf8"); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; before = ""; }
          if (from && !before.includes(from)) throw new Error("Fake Agent edit target is absent");
          const after = from ? before.replace(from, to) : before + to;
          const deleting = /fake-delete=true/.test(input.prompt);
          const requestId = `fake-permission-${++nextRequestId}`;
          if (options.editPermission === "ask" && !bypass) {
            const response = new Promise<{ reply: "once" | "reject"; message?: string }>((resolve) => permissions.set(requestId, { sessionId: editSessionId, resolve }));
            await emit("message.part.updated", { part: { sessionID: editSessionId, callID: requestId, tool: from ? "edit" : "write", state: { status: "running", input: from ? { filePath: absolute, oldString: from, newString: to } : { filePath: absolute, content: after } } } });
            await emit("permission.asked", { id: requestId, sessionID: editSessionId, permission: "edit", patterns: [file], metadata: { filepath: absolute, diff: createPatch(absolute, before, after), ...(deleting ? { type: "delete" } : {}) }, always: ["*"], tool: { messageID: `fake-message-${editSessionId}`, callID: requestId } });
            const result = await response;
            permissions.delete(requestId);
            if (result.reply === "reject") { await emit("fake.permission_rejected", { requestId, message: result.message }); return false; }
          }
          if (controller.signal.aborted) return false;
          await wait(Number([...input.prompt.matchAll(/fake-write-delay=(\d+)/g)].at(-1)?.[1] ?? 0), controller.signal);
          await fs.mkdir(path.dirname(absolute), { recursive: true });
          if (deleting) await fs.unlink(absolute);
          else await fs.writeFile(absolute, after);
          const files = writtenFiles.get(input.sessionId) ?? new Set<string>(); files.add(file); writtenFiles.set(input.sessionId, files);
          runFiles.add(file);
          await emit("message.part.updated", { part: { sessionID: input.sessionId, callID: requestId, messageID: `fake-message-${input.sessionId}`, type: "tool", tool: bypass ? "bash" : "edit", state: { status: "completed", input: bypass ? { command: "write workspace text" } : { filePath: absolute }, metadata: bypass ? {} : { filepath: absolute, diff: createPatch(absolute, before, after) } } } });
          return true;
        };
        if (!await apply(edit, edit === bashEdit) && retry && !controller.signal.aborted) await apply(retry);
        if (bashEdit && edit !== bashEdit && !controller.signal.aborted) await apply(bashEdit, true);
      }
      const markers = parseFakeMarkers(input.prompt);
      for (const marker of markers) {
        if (marker.kind === "write") {
          const writePath = marker.payload.split(/\s+/, 1)[0];
          if (!writePath) continue;
          const absolutePath = path.resolve(input.workspacePath, writePath);
          if (!absolutePath.startsWith(`${path.resolve(input.workspacePath)}${path.sep}`)) {
            throw new Error("Fake Agent write path must stay inside the project workspace");
          }
          await fs.mkdir(path.dirname(absolutePath), { recursive: true });
          await fs.writeFile(absolutePath, `Written by fake Agent for ${input.sessionId}\n`);
          const file = path.relative(input.workspacePath, absolutePath);
          const files = writtenFiles.get(input.sessionId) ?? new Set<string>();
          files.add(file);
          writtenFiles.set(input.sessionId, files);
          runFiles.add(file);
          await emit("message.part.updated", { part: { sessionID: input.sessionId, messageID: messageId, callID: `fake-write-${++nextRequestId}`, type: "tool", tool: "write", state: { status: "completed", input: { filePath: absolutePath } } } });
        } else if (marker.kind === "edit") {
          if (marker.payload.includes("=>")) continue;
          const match = marker.payload.match(/^([^\s:]+):(\d+):([\s\S]*)$/);
          if (!match) throw new Error("Fake Agent edit marker is invalid");
          const editPath = path.resolve(input.workspacePath, match[1]!);
          if (!editPath.startsWith(`${path.resolve(input.workspacePath)}${path.sep}`)) throw new Error("Fake Agent edit path must stay inside the project workspace");
          const line = Number(match[2]);
          if (!Number.isInteger(line) || line < 1) throw new Error("Fake Agent edit line is invalid");
          const content = await fs.readFile(editPath, "utf8");
          const lines = content.split("\n");
          lines.splice(Math.min(line - 1, lines.length), 0, match[3]!);
          await fs.writeFile(editPath, lines.join("\n"));
        } else if (marker.kind === "tool") {
          const match = marker.payload.match(/^(ok|fail):([\s\S]*)$/);
          if (!match) throw new Error("Fake Agent tool marker is invalid");
          const success = match[1] === "ok";
          await emit("message.part.updated", {
            part: {
              type: "tool",
              tool: "bash",
              state: success
                ? { status: "completed", input: { command: match[2] }, output: "", metadata: { exitCode: 0 } }
                : { status: "error", input: { command: match[2] }, error: "command failed", metadata: { exitCode: 1 } }
            }
          });
        }
      }
      const delayMs = Number(markers.filter((marker) => marker.kind === "delay").at(-1)?.payload.split(/\s+/, 1)[0] ?? 0);
      try {
        await wait(delayMs, controller.signal);
        if (/fake-fail(?:\s|$)/.test(input.prompt)) throw new Error("Fake Agent failure");
      } finally {
        if (abortControllers.get(input.sessionId) === controller) {
          abortControllers.delete(input.sessionId);
        }
      }
      const text = markers.filter((marker) => marker.kind === "reply").at(-1)?.payload.split("\n", 1)[0]?.trim()
        ?? `Fake Agent completed: ${input.prompt}`;
      await emit("fake.completed", { text });
      return { text, messageId, usage: { inputTokens: 120, outputTokens: 48, reasoningTokens: 12, cacheReadTokens: 8, cacheWriteTokens: 0, totalTokens: 180, cost: 0.0018 } };
    },
    async getDiff(input): Promise<AgentFileChange[]> {
      return [...((input.messageId ? messageFiles.get(input.messageId) : writtenFiles.get(input.sessionId)) ?? [])].map((file) => ({ file, additions: 0, deletions: 0, status: "modified" }));
    },
    async replyPermission(input) {
      const pending = permissionWaiters.get(input.requestId);
      if (!pending) {
        const request = permissions.get(input.requestId);
        if (!request || request.sessionId !== input.sessionId) throw new Error("Permission request not found");
        request.resolve({ reply: input.reply, message: input.message });
        return;
      }
      permissionWaiters.delete(input.requestId);
      pending.resolve(input.reply);
      if (input.reply === "reject" && pending.invalidatePeer) {
        const peer = permissionWaiters.get(pending.invalidatePeer);
        if (peer) {
          permissionWaiters.delete(pending.invalidatePeer);
          peer.resolve("reject");
          blockedSessions.add(pending.sessionId);
        }
      }
      if (pending.reply404) throw new Error("Permission endpoint returned 404");
    },
    async cancel(input) {
      abortControllers.get(input.sessionId)?.abort();
      for (const permission of permissions.values()) if (permission.sessionId === input.sessionId) permission.resolve({ reply: "reject", message: "Run cancelled" });
    },
    async subscribe(input, listener, onListenerError) {
      const sessionListeners = listeners.get(input.sessionId) ?? new Set();
      const safeListener = async (event: { type: string; data: Record<string, unknown> }) => {
        try {
          await listener(event);
        } catch (error) {
          try {
            await onListenerError?.(error);
          } catch (reportError) {
            console.error("Fake Agent listener error reporting failed", reportError);
          }
        }
      };
      sessionListeners.add(safeListener);
      listeners.set(input.sessionId, sessionListeners);
      return async () => {
        sessionListeners.delete(safeListener);
        if (sessionListeners.size === 0) listeners.delete(input.sessionId);
      };
    },
    async dispose() {
      for (const controller of abortControllers.values()) controller.abort();
      abortControllers.clear();
      for (const pending of permissionWaiters.values()) pending.resolve("reject");
      permissionWaiters.clear();
      blockedSessions.clear();
      listeners.clear();
      writtenFiles.clear();
      messageFiles.clear();
      for (const permission of permissions.values()) permission.resolve({ reply: "reject", message: "Runtime disposed" });
      permissions.clear();
    },
    setActiveRunCount() {},
    getCurrentModel() { return "fake-agent"; }
  };
}

function parseFakeMarkers(prompt: string) {
  const pattern = /(?:^|\s)fake-(write|edit|tool|delay|reply)=/g;
  const matches = [...prompt.matchAll(pattern)];
  return matches.map((match, index) => ({
    kind: match[1] as "write" | "edit" | "tool" | "delay" | "reply",
    payload: prompt.slice((match.index ?? 0) + match[0].length, matches[index + 1]?.index ?? prompt.length).trim()
  }));
}

function wait(delayMs: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("Fake Agent run cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    function onAbort() {
      clearTimeout(timer);
      reject(new Error("Fake Agent run cancelled"));
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
