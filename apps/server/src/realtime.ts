import type http from "node:http";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { setPersistence, setupWSConnection } from "y-websocket/bin/utils";
import * as yWebsocketUtils from "y-websocket/bin/utils";
import { parseDocumentName } from "./collaborativeDocuments.js";
import type { EventLog } from "./eventLog.js";
import type { AgentRunManager } from "./agent/agentRunManager.js";
import type { ProjectRuntime } from "./projectRuntime.js";
import type { ProjectRuntimeManager } from "./projectRuntimeManager.js";
import type { RoomStore } from "./rooms.js";
import type {
  ClientMessage,
  FileEditActivity,
  ServerMessage,
  TerminalClientMessage,
  TerminalServerMessage
} from "./types.js";
import type { MemberStore, Identity } from "./auth/identity.js";
import { can } from "./auth/permissions.js";
import { interactiveCommandName } from "./sharedTerminal.js";
import { connectIntentBoard } from "./conflictGuard/intentConnection.js";
import { REMEMBERED_RULE } from "./guard/approvalMemory.js";
import { canReadAgentRun } from "./agent/agentVisibility.js";

const yWebsocketDocs = (yWebsocketUtils as unknown as { docs: Map<string, unknown> }).docs;

interface SocketIdentity {
  projectId: string;
  roomId: string;
  memberId: string;
  connectionId?: string;
}

const commandInFlight = new WeakMap<object, Set<string>>();

export interface RealtimeContext {
  events: EventLog;
  rooms: RoomStore;
}

export function handleRealtimeMessage({
  events,
  rooms,
  message
}: RealtimeContext & { message: ClientMessage }): {
  broadcast: ServerMessage;
} {
  if (message.type === "ready") {
    return {
      broadcast: {
        type: "presence",
        roomId: message.roomId,
        members: rooms.getRoom(message.roomId)?.members ?? []
      }
    };
  }

  if (message.type === "open_file") {
    rooms.updatePresence(message.roomId, message.memberId, {
      currentFile: message.path,
      connectionId: message.connectionId
    });
    events.append({
      type: "file_opened",
      roomId: message.roomId,
      memberId: message.memberId,
      payload: { path: message.path }
    });
    return {
      broadcast: {
        type: "presence",
        roomId: message.roomId,
        members: rooms.getRoom(message.roomId)?.members ?? []
      }
    };
  }

  if (message.type === "file_edited") {
    const activity = readFileEditActivity(message);
    const member = rooms.getMember(message.roomId, message.memberId);
    if (!member) throw new Error("Project membership is required");
    const event = events.append({
      type: "file_changed",
      roomId: message.roomId,
      memberId: message.memberId,
      participantId: member.participantId,
      payload: { path: message.path, name: member.displayName, ...activity }
    });
    return { broadcast: { type: "event", event } };
  }

  if (message.type === "cursor_change") {
    return {
      broadcast: {
        type: "cursor_change",
        roomId: message.roomId,
        memberId: message.memberId,
        path: message.path,
        position: message.position,
        selection: message.selection
      }
    };
  }

  if (message.type === "chat_message") {
    return {
      broadcast: {
        type: "chat_message",
        roomId: message.roomId,
        memberId: message.memberId,
        text: message.text
      }
    };
  }

  const unexpected: never = message;
  throw new Error(`Unknown realtime message: ${JSON.stringify(unexpected)}`);
}

function readFileEditActivity(
  message: Extract<ClientMessage, { type: "file_edited" }>
): FileEditActivity {
  if (!Array.isArray(message.ranges) || message.ranges.length === 0) {
    throw new Error("File edit ranges are required");
  }
  if (message.ranges.length > 100) {
    throw new Error("File edit range limit exceeded");
  }
  const ranges = message.ranges.map((range) => {
    if (
      !Number.isInteger(range.startLine) ||
      !Number.isInteger(range.endLine) ||
      range.startLine < 1 ||
      range.endLine < range.startLine
    ) {
      throw new Error("File edit range is invalid");
    }
    return { startLine: range.startLine, endLine: range.endLine };
  });
  if (
    !Number.isInteger(message.addedLines) ||
    !Number.isInteger(message.removedLines) ||
    message.addedLines < 0 ||
    message.removedLines < 0
  ) {
    throw new Error("File edit line counts are invalid");
  }
  const startedAt = Date.parse(message.startedAt);
  const finishedAt = Date.parse(message.finishedAt);
  if (
    !Number.isFinite(startedAt) ||
    !Number.isFinite(finishedAt) ||
    finishedAt < startedAt
  ) {
    throw new Error("File edit timestamps are invalid");
  }
  return {
    ranges,
    addedLines: message.addedLines,
    removedLines: message.removedLines,
    startedAt: message.startedAt,
    finishedAt: message.finishedAt
  };
}

export function attachRealtimeServer(
  server: http.Server,
  runtimeManager: ProjectRuntimeManager,
  agentRuns?: AgentRunManager,
  options?: { members?: MemberStore }
) {
  const presenceWss = new WebSocketServer({ noServer: true });
  const documentWss = new WebSocketServer({ noServer: true });
  const terminalWss = new WebSocketServer({ noServer: true });
  const projectSockets = new Map<string, Set<WebSocket>>();
  const documentProjects = new Map<WebSocket, string>();
  const terminalProjects = new Map<WebSocket, string>();
  const identities = new Map<WebSocket, SocketIdentity>();
  const runtimeSubscriptions = new Map<string, Array<() => void>>();
  const removeAgentListener = agentRuns?.onEvent((event) => {
    if (event.type === "activity_appended") {
      broadcastToProject(projectSockets, event.projectId, {
        type: "event",
        event: event.event
      });
      return;
    }
    if (event.type === "run_updated") {
      for (const socket of projectSockets.get(event.projectId) ?? []) {
        const identity = identities.get(socket);
        if (identity && canReadAgentRun(event.run, identity.memberId) && socket.readyState === 1) socket.send(JSON.stringify({ type: "agent_run_updated", run: event.run }));
      }
      return;
    }
    if (event.type === "team_agents_changed") {
      broadcastToProject(projectSockets, event.projectId, {
        type: "team_agents_changed",
        projectId: event.projectId,
        agents: event.agents
      });
      return;
    }
    if (event.event.type === "opencode.message.part.delta") return;
    if (event.event.type === "opencode.message.part.updated") {
      const part = event.event.data?.part as { type?: string; state?: { status?: string } } | undefined;
      if (part?.type !== "tool" || !["completed", "error"].includes(part.state?.status ?? "")) return;
    }
    for (const socket of projectSockets.get(event.projectId) ?? []) {
      const identity = identities.get(socket);
      if (identity && (event.shared || event.memberId === identity.memberId) && socket.readyState === 1) socket.send(JSON.stringify({ type: "agent_trace_appended", runId: event.runId, sequence: event.event.sequence, event: event.event }));
    }
  });
  const removeProjectDisposingListener = runtimeManager.onProjectDisposing(
    (projectId) => {
      for (const socket of projectSockets.get(projectId) ?? []) {
        socket.close(1001, "Project deleted");
      }
      projectSockets.delete(projectId);
      for (const [socket, activeProjectId] of documentProjects) {
        if (activeProjectId === projectId) socket.close(1001, "Project deleted");
      }
      for (const [socket, activeProjectId] of terminalProjects) {
        if (activeProjectId === projectId) socket.close(1001, "Project deleted");
      }
      for (const remove of runtimeSubscriptions.get(projectId) ?? []) remove();
      runtimeSubscriptions.delete(projectId);
    }
  );

  function ensureRuntimeSubscriptions(runtime: ProjectRuntime) {
    if (runtimeSubscriptions.has(runtime.project.id)) return;
    const removeWorkspaceListener = runtime.onWorkspaceChanged((change) => {
      broadcastToProject(projectSockets, runtime.project.id, {
        type: "workspace_changed",
        change
      });
    });
    const removeFileSavedListener = runtime.onFileSaved((path) => {
      broadcastToProject(projectSockets, runtime.project.id, {
        type: "file_saved",
        path
      });
    });
    const removeTerminalListener = runtime.onTerminalData((data) => {
      const payload = JSON.stringify({
        type: "terminal_output",
        data
      } satisfies TerminalServerMessage);
      for (const socket of terminalWss.clients) {
        if (
          terminalProjects.get(socket) === runtime.project.id &&
          socket.readyState === socket.OPEN
        ) {
          socket.send(payload);
        }
      }
    });
    const removeMemberRoleListener = runtime.onMemberRoleChanged((member) => {
      broadcastToProject(projectSockets, runtime.project.id, { type: "member_role_updated", member });
      broadcastToProject(projectSockets, runtime.project.id, {
        type: "presence",
        roomId: runtime.room.id,
        members: runtime.room.members
      });
    });
    const removeApprovalListener = runtime.guard.onPending((approval) => {
      broadcastToProject(projectSockets, runtime.project.id, {
        type: "guard_approval",
        approval
      });
    });
    const removeControlListener = runtime.guard.onControl((holderMemberId, expiresAt) => {
      const payload = JSON.stringify({ type: "control", holderMemberId, expiresAt, mode: runtime.guard.mode() } satisfies TerminalServerMessage);
      for (const socket of terminalWss.clients) {
        if (terminalProjects.get(socket) === runtime.project.id && socket.readyState === socket.OPEN) socket.send(payload);
      }
    });
    const removeGuardActivityListener = runtime.guard.onActivity((event) => {
      broadcastToProject(projectSockets, runtime.project.id, { type: "event", event });
    });
    const removeGuardResolutionListener = runtime.guard.onResolution((approvalId, outcome) => {
      broadcastToProject(projectSockets, runtime.project.id, { type: "guard_approval_resolved", approvalId, approved: outcome === "approved", outcome });
    });
    const removeChatListener = runtime.onChatMessage((message) => {
      broadcastToProject(projectSockets, runtime.project.id, {
        type: "chat_message_created",
        roomId: runtime.room.id,
        message
      });
    });
    const removeKnowledgeListener = runtime.onKnowledgeChanged((change) => {
      broadcastToProject(projectSockets, runtime.project.id, {
        type: "knowledge_changed",
        projectId: runtime.project.id,
        cardId: change.cardId,
        action: change.action
      });
    });
    const removeKnowledgeNotification = runtime.onKnowledgeNotification((memberId, message) => {
      for (const socket of projectSockets.get(runtime.project.id) ?? []) if (identities.get(socket)?.memberId === memberId && socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
    });
    const removeConflictGuardListener = runtime.onConflictGuardStateChanged((version) => {
      for (const socket of projectSockets.get(runtime.project.id) ?? []) {
        if (socket.readyState !== socket.OPEN) continue;
        try { socket.send(JSON.stringify({ type: "conflict_guard_state_changed", version, state: runtime.conflictGuard ? { mode: runtime.conflictGuard.mode, ...runtime.conflictGuard.state(identities.get(socket)?.memberId) } : undefined })); }
        catch { console.error("Conflict guard state push failed"); }
      }
    });
    runtimeSubscriptions.set(runtime.project.id, [
      removeWorkspaceListener,
      removeFileSavedListener,
      removeTerminalListener,
      removeMemberRoleListener,
      removeApprovalListener,
      removeControlListener,
      removeGuardActivityListener,
      removeGuardResolutionListener,
      removeChatListener,
      removeKnowledgeListener,
      removeKnowledgeNotification,
      removeConflictGuardListener
    ]);
  }

  setPersistence({
    provider: null,
    bindState() {},
    async writeState(name, document) {
      const { projectId } = parseDocumentName(name);
      if (!projectId) throw new Error("Project document is missing projectId");
      const runtime = runtimeManager.find(projectId);
      if (!runtime) return;
      const documents = runtime.documents;
      if (documents.shouldDeferRelease(name)) queueMicrotask(() => yWebsocketDocs.set(name, document));
      await documents.flushDocument(name, document);
      if (documents.shouldDeferRelease(name)) yWebsocketDocs.set(name, document);
    }
  });

  server.on("upgrade", (request, socket, head) => {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    const pathname = requestUrl.pathname;

    if (pathname === "/ws") {
      const projectId = requestUrl.searchParams.get("projectId") ?? "";
      const runtime = getRuntime(runtimeManager, projectId, socket);
      if (!runtime) return;
      void authenticateUpgrade(request, projectId, options?.members).then((identity) => {
        if (!identity || !runtime.rooms.getMember(runtime.room.id, identity.memberId)) { socket.destroy(); return; }
        ensureRuntimeSubscriptions(runtime);
        if (!projectSockets.has(projectId)) projectSockets.set(projectId, new Set());
        presenceWss.handleUpgrade(request, socket, head, (webSocket) => {
          identities.set(webSocket, { projectId, roomId: runtime.room.id, memberId: identity.memberId });
          projectSockets.get(projectId)?.add(webSocket);
          presenceWss.emit("connection", webSocket, request, projectId);
        });
      }).catch(() => socket.destroy());
      return;
    }

    if (pathname.startsWith("/yjs/")) {
      const segments = pathname.slice("/yjs/".length).split("/");
      if (segments.length !== 2) {
        socket.destroy();
        return;
      }
      const projectId = decodeURIComponent(segments[0] ?? "");
      const documentPart = decodeURIComponent(segments[1] ?? "");
      const runtime = getRuntime(runtimeManager, projectId, socket);
      if (!runtime) return;
      const documentName = `${projectId}|${documentPart}`;
      void authenticateUpgrade(request, projectId, options?.members).then((identity) => {
        if (!identity) { socket.destroy(); return; }
        ensureRuntimeSubscriptions(runtime);
        if (documentPart === "conflict-guard-intents") {
          if (!runtime.rooms.getMember(runtime.room.id, identity.memberId) || !runtime.conflictGuard) { socket.destroy(); return; }
          documentWss.handleUpgrade(request, socket, head, (webSocket) => {
            documentProjects.set(webSocket, projectId);
            webSocket.on("close", () => documentProjects.delete(webSocket));
            connectIntentBoard(webSocket, runtime.conflictGuard!.arbitration.document);
          });
          return;
        }
        const { roomId } = parseDocumentName(documentName);
        if (!runtime.rooms.getMember(roomId, identity.memberId)) { socket.destroy(); return; }
        void Promise.resolve(runtime.capture?.ready).then(() => runtime.documents.prepareDocument(documentName)).then(() => {
          documentWss.handleUpgrade(request, socket, head, (webSocket) => {
            documentProjects.set(webSocket, projectId);
            runtime.capture?.attribution.bind(webSocket, { projectId, memberId: identity.memberId });
            runtime.conflictGuard?.registerConnection(webSocket, {
              projectId,
              memberId: identity.memberId,
              connectedAt: Date.now()
            });
            webSocket.on("close", () => {
              documentProjects.delete(webSocket);
              runtime.capture?.attribution.unbind(webSocket);
              runtime.conflictGuard?.unregisterConnection(webSocket);
            });
            setupWSConnection(webSocket, request, { docName: documentName });
          });
        }).catch(() => socket.destroy());
      }).catch(() => socket.destroy());
      return;
    }

    if (pathname === "/terminal") {
      const projectId = requestUrl.searchParams.get("projectId") ?? "";
      const runtime = getRuntime(runtimeManager, projectId, socket);
      if (!runtime) return;
      if (!runtime.terminalEnabled) {
        socket.destroy();
        return;
      }
      void authenticateUpgrade(request, projectId, options?.members).then((identity) => {
        if (!identity || !runtime.rooms.getMember(runtime.room.id, identity.memberId)) { socket.destroy(); return; }
        ensureRuntimeSubscriptions(runtime);
        terminalWss.handleUpgrade(request, socket, head, (webSocket) => {
          terminalProjects.set(webSocket, projectId);
          webSocket.on("close", () => terminalProjects.delete(webSocket));
          setupTerminalConnection(webSocket, identity, runtime);
        });
      }).catch(() => socket.destroy());
      return;
    }

    socket.destroy();
  });

  presenceWss.on(
    "connection",
    (socket: WebSocket, _request: http.IncomingMessage, projectId: string) => {
    socket.on("close", () => {
      projectSockets.get(projectId)?.delete(socket);
      const identity = identities.get(socket);
      identities.delete(socket);
      if (!identity) return;
      const runtime = runtimeManager.find(identity.projectId);
      if (!runtime) return;
      if (identity.connectionId) {
        runtime.rooms.markConnectionOffline(
          identity.roomId,
          identity.connectionId
        );
      } else {
        runtime.rooms.markOffline(identity.roomId, identity.memberId);
      }
      if (!runtime.rooms.getMember(identity.roomId, identity.memberId)?.online) {
        runtime.guard.memberOffline(identity.memberId);
      }
      runtime.rooms.cleanupStaleMembers(identity.roomId);
      if (!runtime.rooms.getMember(identity.roomId, identity.memberId)?.online) void runtime.capture?.feed({ type: "memberPresence", memberId: identity.memberId, action: "leave" });
      broadcastToProject(projectSockets, projectId, {
        type: "presence",
        roomId: identity.roomId,
        members: runtime.rooms.getRoom(identity.roomId)?.members ?? []
      });
    });

    socket.on("message", (data: RawData) => {
      const runtime = runtimeManager.get(projectId);
      try {
        const parsed = JSON.parse(data.toString()) as ClientMessage;
        const identity = identities.get(socket);
        if (!identity || parsed.roomId !== identity.roomId) throw new Error("Invalid room identity");
        if (parsed.connectionId && !runtime.room.connections.some((connection) => connection.id === parsed.connectionId && connection.participantId === identity.memberId)) {
          throw new Error("Connection belongs to another member");
        }
        const bound = { ...parsed, roomId: identity.roomId, memberId: identity.memberId };
        identities.set(socket, { ...identity, connectionId: parsed.connectionId });
        if (parsed.connectionId) {
          runtime.rooms.markConnectionOnline(identity.roomId, parsed.connectionId);
        } else {
          runtime.rooms.markOnline(identity.roomId, identity.memberId);
        }
        const previousFile = runtime.rooms.getMember(identity.roomId, identity.memberId)?.currentFile;
        if (bound.type === "ready") void runtime.capture?.feed({ type: "memberPresence", memberId: identity.memberId, action: "join" });
        if (bound.type === "open_file") void runtime.capture?.feed({ type: "memberPresence", memberId: identity.memberId, action: "switchFile", file: bound.path, previousFile });
        if (bound.type === "cursor_change") runtime.capture?.cursor({ type: "cursor", memberId: identity.memberId, file: bound.path, position: { line: bound.position.lineNumber - 1, character: bound.position.column - 1 }, selection: { startLine: bound.selection.startLineNumber - 1, startCharacter: bound.selection.startColumn - 1, endLine: bound.selection.endLineNumber - 1, endCharacter: bound.selection.endColumn - 1 } });
        const { broadcast } = handleRealtimeMessage({
          events: runtime.events,
          rooms: runtime.rooms,
          message: bound
        });
        broadcastToProject(projectSockets, projectId, broadcast);
        if (bound.type === "cursor_change") {
          runtime.conflictGuard?.cursorChanged({
            memberId: identity.memberId,
            path: bound.path,
            position: bound.position,
            selection: bound.selection,
            at: Date.now()
          });
        }
      } catch (error) {
        socket.send(
          JSON.stringify({
            type: "event",
            event: {
              id: "realtime-error",
              type: "realtime_error",
              timestamp: new Date().toISOString(),
              payload: {
                message:
                  error instanceof Error ? error.message : "Unknown realtime error"
              }
            }
          } satisfies ServerMessage)
        );
      }
    });
    }
  );

  return {
    presence: presenceWss,
    documents: documentWss,
    terminal: terminalWss,
    dispose() {
      removeAgentListener?.();
      removeProjectDisposingListener();
      for (const removers of runtimeSubscriptions.values()) {
        for (const remove of removers) remove();
      }
      runtimeSubscriptions.clear();
    }
  };
}

function setupTerminalConnection(
  socket: WebSocket,
  identity: Identity,
  runtime: ProjectRuntime
) {
  socket.send(
    JSON.stringify({
      type: "terminal_snapshot",
      data: runtime.terminal.getScrollback()
    } satisfies TerminalServerMessage)
  );
  const controlState = runtime.guard.controlState();
  socket.send(JSON.stringify({ type: "control", ...controlState, mode: runtime.guard.mode() } satisfies TerminalServerMessage));
  socket.on("message", (raw: RawData) => {
    void handleTerminalMessage(
        socket,
        JSON.parse(raw.toString()) as TerminalClientMessage,
        identity,
        runtime
      ).catch(() => {
      socket.send(
        JSON.stringify({
          type: "terminal_error",
          message: "Invalid terminal message"
        } satisfies TerminalServerMessage)
      );
      });
  });
}

async function handleTerminalMessage(
  socket: WebSocket,
  message: TerminalClientMessage,
  identity: Identity,
  runtime: ProjectRuntime
) {
  const memberId = identity.memberId;
  if (!runtime.rooms.getMember(runtime.room.id, memberId)) return;
  if (message.type === "resize") {
    runtime.terminal.resize(message.cols, message.rows);
    return;
  }
  if (message.type === "restart") {
    if (runtime.guard.mode() !== "off" && !(await runtime.guard.isOwner(memberId))) {
      sendTerminalMessage(socket, { type: "terminal_error", message: "Owner permission is required" });
      return;
    }
    runtime.terminal.restart();
    return;
  }
  if (message.type === "input") {
    if (message.data.length > 10_000) {
      sendTerminalMessage(socket, { type: "terminal_error", message: "Terminal input exceeds the 10000 character limit" });
      return;
    }
    if (runtime.guard.mode() === "off" && !can(identity, "terminal:input", { projectId: runtime.project.id })) {
      sendTerminalMessage(socket, { type: "guard_decision", action: "deny", outcome: "denied", reason: "Terminal input is not permitted", command: message.data });
      return;
    }
    if (runtime.guard.mode() !== "off" && !runtime.guard.isController(memberId)) {
      sendTerminalMessage(socket, { type: "terminal_error", message: "Interactive control is required" });
      return;
    }
    runtime.terminal.write(message.data, memberId, runtime.guard.mode() === "off");
    return;
  }
  if (message.text.length > 10_000) {
    sendTerminalMessage(socket, { type: "terminal_error", message: "Command exceeds the 10000 character limit" });
    return;
  }
  const interactiveName = interactiveCommandName(message.text);
  if (interactiveName && runtime.guard.mode() !== "off" && !runtime.guard.isController(memberId)) {
    sendTerminalMessage(socket, {
      type: "guard_decision",
      action: "deny",
      outcome: "denied",
      reason: `Interactive control is required before starting ${interactiveName}`,
      command: message.text
    });
    return;
  }
  const activeCommands = commandInFlight.get(runtime) ?? new Set<string>();
  if (activeCommands.has(memberId)) {
    sendTerminalMessage(socket, { type: "guard_decision", action: "deny", outcome: "busy", reason: "Another command from this member is waiting", command: message.text });
    return;
  }
  activeCommands.add(memberId);
  commandInFlight.set(runtime, activeCommands);
  const foreground = runtime.terminal.foregroundProcess();
  if (foreground && !runtime.terminal.isShellProcess(foreground)) {
    activeCommands.delete(memberId);
    sendTerminalMessage(socket, { type: "guard_decision", action: "deny", outcome: "busy", reason: "Terminal is busy; wait for the running program to finish", command: message.text });
    return;
  }
  const request = {
    projectId: runtime.project.id,
    memberId,
    source: "terminal" as const,
    kind: "command" as const,
    command: message.text,
    cwd: runtime.project.workspacePath
  };
  const pendingListener = runtime.guard.onPending((approval) => {
    if (approval.request.memberId === memberId && approval.request.source === "terminal") {
      sendTerminalMessage(socket, { type: "guard_pending", requestId: approval.id, noApprover: approval.noApprover, expiresAt: approval.expiresAt, command: approval.request.command, llmUnavailable: approval.decision.llmUnavailable, llm: approval.decision.llm });
    }
  });
  try {
    const result = await runtime.guard.submit(request);
    const decision = result.decision;
    if (!result.approved) {
      sendTerminalMessage(socket, { type: "guard_decision", action: decision.action, outcome: decision.outcome === "timeout" ? "timeout" : decision.outcome === "withdrawn" ? "withdrawn" : decision.outcome === "denied" ? "denied" : "rejected", reason: decision.outcome === "timeout" ? "Approval timed out" : describeGuardRules(decision.matchedRules, decision.action === "deny") || "Request was rejected", approverName: decision.approverName, command: message.text });
      return;
    }
    let snapshotId: string | undefined;
    if (decision.action === "allow_snapshot") snapshotId = (await runtime.guard.createSnapshot(request)).id;
    const afterApproval = runtime.terminal.foregroundProcess();
    if (afterApproval && !runtime.terminal.isShellProcess(afterApproval)) {
      sendTerminalMessage(socket, { type: "guard_decision", action: "deny", outcome: "busy", reason: "Terminal became busy while the request was waiting", command: message.text });
      return;
    }
    const attributed = (runtime.guard.mode() === "full" || runtime.guard.mode() === "human-only") && runtime.terminal.reportsStatus;
    if (attributed) runtime.terminal.annotate(`── ${identity.displayName} 的命令 · ${terminalDecisionText(decision)} ──`);
    const finished = attributed ? runtime.terminal.nextCommandStatus(COMMAND_RESULT_TIMEOUT_MS) : undefined;
    runtime.terminal.write(`${message.text}\r`, memberId, false);
    runtime.guard.noteTerminalCommand(request);
    if (snapshotId) void sealWhenTerminalIdle(runtime, snapshotId);
    if (finished) void finished.then((exitCode) => {
      if (exitCode === undefined) return;
      runtime.terminal.annotate(`── ${identity.displayName} 的命令${exitCode === 0 ? "已完成" : "执行失败"}，退出码 ${exitCode} ──`);
      runtime.guard.publishActivity({
        type: "guard_command_finished",
        memberId,
        payload: { source: "terminal", command: message.text, exitCode, approverName: decision.approverName, outcome: decision.outcome }
      });
    });
    const outcome = (decision.outcome ?? (decision.action === "allow" ? "allowed" : "approved")) as "approved" | "rejected" | "withdrawn" | "timeout" | "allowed" | "denied" | "busy";
    sendTerminalMessage(socket, { type: "guard_decision", action: decision.action, outcome, reason: describeGuardRules(decision.matchedRules) || "Request was allowed", approverName: decision.approverName, snapshotId, command: message.text });
  } finally {
    pendingListener();
    activeCommands.delete(memberId);
  }
}

const COMMAND_RESULT_TIMEOUT_MS = 30 * 60_000;

// One line in the shared terminal saying how the guard handled the command, so the echo below it has an owner.
function terminalDecisionText(decision: { action: string; outcome?: string; approverName?: string; matchedRules: string[]; llm?: { applied?: boolean } }) {
  const snapshot = decision.action === "allow_snapshot" ? "，已先保存快照" : "";
  if (decision.matchedRules.includes(REMEMBERED_RULE)) return `同一类命令此前已批准${snapshot}`;
  if (decision.llm?.applied) return `模型已自动批准${snapshot}`;
  if (decision.outcome === "approved") return `${decision.approverName ? `${decision.approverName} 已批准` : "已批准"}${snapshot}`;
  if (decision.matchedRules.includes("owner.self-command")) return `负责人本人命令，直接执行${snapshot}`;
  return `规则允许，直接执行${snapshot}`;
}

// Seal the snapshot once the command returns to the shell, so undo can tell the command's edits from later ones.
async function sealWhenTerminalIdle(runtime: ProjectRuntime, snapshotId: string) {
  const deadline = Date.now() + 30 * 60_000;
  await new Promise((resolve) => setTimeout(resolve, 300));
  while (Date.now() < deadline) {
    const foreground = runtime.terminal.foregroundProcess();
    if (!foreground || runtime.terminal.isShellProcess(foreground)) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await runtime.guard.sealSnapshot(snapshotId).catch(() => undefined);
}

// The client turns these rule ids into plain Chinese; keeping ids here avoids two diverging label tables.
function describeGuardRules(rules: string[], blocked = false) {
  return rules.filter((rule) => !(blocked && rule === "hard.nonowner.irreversible")).join(", ");
}

function sendTerminalMessage(socket: WebSocket, message: TerminalServerMessage) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

async function authenticateUpgrade(request: http.IncomingMessage, projectId: string, members: MemberStore | undefined): Promise<Identity | undefined> {
  if (!members) return undefined;
  const memberId = new URL(request.url ?? "/", "http://localhost").searchParams.get("memberId");
  if (!memberId) return undefined;
  const member = await members.resolveIdentity(projectId, memberId);
  return member ? { projectId, memberId: member.memberId, displayName: member.displayName, role: member.role } : undefined;
}

function getRuntime(
  runtimeManager: ProjectRuntimeManager,
  projectId: string,
  socket: { destroy(): void }
) {
  if (!projectId) {
    socket.destroy();
    return undefined;
  }
  const project = runtimeManager.find(projectId);
  if (project) return project;
  try {
    return runtimeManager.get(projectId);
  } catch {
    socket.destroy();
    return undefined;
  }
}

function broadcastToProject(
  projectSockets: Map<string, Set<WebSocket>>,
  projectId: string,
  message: ServerMessage
) {
  const payload = JSON.stringify(message);
  for (const socket of projectSockets.get(projectId) ?? []) {
    if (socket.readyState === socket.OPEN) socket.send(payload);
  }
}
