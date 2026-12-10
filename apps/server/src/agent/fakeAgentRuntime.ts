import fs from "node:fs/promises";
import path from "node:path";
import type { AgentRuntime } from "./agentRuntime.js";
import { createRunSessionFilter, OpenCodeEmptyResponseError } from "./openCodeRuntime.js";

export function createTestAgentRuntime(real: AgentRuntime, fake: AgentRuntime, realKeyConfigured: boolean): AgentRuntime {
  const modes = new Map<string, "real" | "fake">();
  const permissionModes = new Map<string, AgentRuntime>();
  const runtimeFor = (sessionId: string) => modes.get(sessionId) === "fake" ? fake : real;
  const usesFake = (value: string) => !realKeyConfigured || /fake-(?:delay|write|reply|permission|edit|tool)=/.test(value);

  return {
    acquireRun: real.acquireRun ? () => real.acquireRun!() : undefined,
    getCurrentModel: real.getCurrentModel ? () => real.getCurrentModel!() : undefined,
    replyQuestion: real.replyQuestion ? (input) => real.replyQuestion!(input) : undefined,
    rejectQuestion: real.rejectQuestion ? (input) => real.rejectQuestion!(input) : undefined,
    async status() {
      return {
        ...(await fake.status()),
        version: realKeyConfigured ? "test-runtime" : "fake"
      };
    },
    async prepareWorkspace(workspacePath) {
      return real.prepareWorkspace?.(workspacePath) ?? false;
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
      const runtime = permissionModes.get(input.requestId) ?? real;
      permissionModes.delete(input.requestId);
      return runtime.replyPermission(input);
    },
    cancel(input) {
      return runtimeFor(input.sessionId).cancel(input);
    },
    subscribe(input, listener, onListenerError) {
      const runtime = runtimeFor(input.sessionId);
      const belongsToRun = createRunSessionFilter(input.sessionId);
      return runtime.subscribe(input, async (event) => {
        if (event.type === "permission.asked" || event.type === "permission.v2.asked") {
          if (runtime === fake && !belongsToRun({ type: event.type, properties: event.data })) return;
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

export function createFakeAgentRuntime(): AgentRuntime {
  const abortControllers = new Map<string, AbortController>();
  const listeners = new Map<string, Set<(event: { type: string; data: Record<string, unknown> }) => void | Promise<void>>>();
  const permissionWaiters = new Map<string, { resolve: (reply: "once" | "reject") => void; reply404: boolean; sessionId: string; invalidatePeer?: string }>();
  const blockedSessions = new Set<string>();
  let nextSessionId = 0;

  return {
    async status() {
      return {
        runtime: "opencode",
        state: "ready",
        version: "fake",
        model: "fake-agent",
        apiKeyConfigured: true
      };
    },
    async createSession() {
      nextSessionId += 1;
      return { id: `fake-session-${nextSessionId}` };
    },
    async run(input) {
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
        } else if (marker.kind === "edit") {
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
      } finally {
        if (abortControllers.get(input.sessionId) === controller) {
          abortControllers.delete(input.sessionId);
        }
      }
      const text = markers.filter((marker) => marker.kind === "reply").at(-1)?.payload.split("\n", 1)[0]?.trim()
        ?? `Fake Agent completed: ${input.prompt}`;
      await emit("fake.completed", { text });
      return { text, messageId: `fake-message-${input.sessionId}`, usage: { inputTokens: 120, outputTokens: 48, reasoningTokens: 12, cacheReadTokens: 8, cacheWriteTokens: 0, totalTokens: 180, cost: 0.0018 } };
    },
    async getDiff() {
      return [];
    },
    async replyPermission(input) {
      const pending = permissionWaiters.get(input.requestId);
      if (!pending) throw new Error("Permission request not found");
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
    },
    async subscribe(input, listener) {
      const sessionListeners = listeners.get(input.sessionId) ?? new Set();
      sessionListeners.add(listener);
      listeners.set(input.sessionId, sessionListeners);
      return async () => {
        sessionListeners.delete(listener);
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
    }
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
