import path from "node:path";
import type { GuardLlmMode } from "@simplercp/shared";
import { createChatStore } from "./chat.js";
import { createCollaborativeDocumentStore } from "./collaborativeDocuments.js";
import { createEventLog } from "./eventLog.js";
import { getProjectMetadataPath, type ProjectRecord } from "./projects.js";
import { createRoomStore } from "./rooms.js";
import { createSharedTerminal } from "./sharedTerminal.js";
import { createKnowledgeService } from "./knowledge/knowledgeService.js";
import { createCaptureService } from "./knowledge/captureService.js";
import { createKnowledgeProvider } from "./knowledge/provider.js";
import type { RiskWarningConfig } from "./knowledge/captureService.js";
import { createOpenAICompatibleClient, type CaptureConfigInput } from "@simplercp/knowledge";
import type { ChatMessage, WorkspaceChange, ServerMessage } from "./types.js";
import { watchWorkspace } from "./workspaceWatcher.js";
import type { MemberStore } from "./auth/identity.js";
import { createGuardService } from "./guard/service.js";
import { createMemberStore } from "./auth/identity.js";
import { canonicalWorkspaceRoot } from "./workspacePath.js";
import type { KnowledgeMode } from "./config.js";
import { createProjectConflictGuard, type ProjectConflictGuardConfig } from "./conflictGuard/projectConflictGuard.js";

export interface ProjectRuntimeOptions {
  terminalEnabled?: boolean; knowledgeMode?: KnowledgeMode; knowledgeRecordEvents?: boolean;
  captureConfig?: CaptureConfigInput; riskWarningConfig?: Partial<RiskWarningConfig>; llm?: { provider?: "minimax" | "deepseek"; apiKey?: string; baseUrl: string; model: string };
  guardMembers?: MemberStore;
  guardDataRoot?: string;
  guardMode?: "full" | "human-only" | "native" | "off";
  guardLlmMode?: GuardLlmMode;
  guardApprovalTimeoutMs?: number;
  guardLlm?: { provider?: "deepseek" | "minimax"; baseUrl?: string; apiKey?: string; model?: string; timeoutMs?: number };
  otherWorkspaceRoots?: (currentProjectId: string) => string[];
  conflictGuard?: ProjectConflictGuardConfig;
  sensitiveValues?: string[];
  gitCommit?: string;
}
export function createProjectRuntime(
  project: ProjectRecord,
  options: ProjectRuntimeOptions = {}
) {
  project = { ...project, workspacePath: canonicalWorkspaceRoot(project.workspacePath) };
  const projectRoot = getProjectMetadataPath(project);
  const events = createEventLog(path.join(projectRoot, "activity.json"));
  const guardMode = options.guardMode ?? "off";
  const rooms = createRoomStore(events, { normalizeRoles: guardMode !== "off" });
  const chat = createChatStore(events, {
    storagePath: path.join(projectRoot, "chat.json")
  });
  const workspaceListeners = new Set<(change: WorkspaceChange) => void>();
  let suppressedWorkspaceChanges: Array<{
    types: WorkspaceChange["type"][];
    path: string;
    descendants: boolean;
    expiresAt: number;
  }> = [];
  const fileSavedListeners = new Set<(path: string) => void>();
  const knowledgeChangedListeners = new Set<(change: { cardId: string; action: string }) => void>();
  const knowledgeNotificationListeners = new Set<(memberId: string, message: ServerMessage) => void>();
  const conflictGuardStateListeners = new Set<(version: number) => void>();
  let documents: ReturnType<typeof createCollaborativeDocumentStore>;
  const conflictGuard = options.conflictGuard
    ? createProjectConflictGuard({
        projectId: project.id,
        metadataPath: projectRoot,
        workspacePath: project.workspacePath,
        config: options.conflictGuard,
        gitCommit: options.gitCommit,
        sensitiveValues: options.sensitiveValues,
        getRevision: (file) => documents.getRevision(file),
        reconcileAgentFile: (file) => documents.reloadPath(file),
        displayActor: (actor) => {
          if (actor.kind !== "human" && actor.kind !== "agent") return "协作成员";
          const name = room.members.find((member) => member.id === (actor.kind === "human" ? actor.memberId : actor.ownerId))?.displayName ?? "协作成员";
          return actor.kind === "human" ? `${name}（人）` : actor.teamAgent ? `${actor.teamAgent}（由 ${name} 触发）` : `${name} 的 Agent`;
        },
        onPersistenceStateChanged: () => documents?.persistenceStateChanged(),
        onStateChanged: (version) => { for (const listener of conflictGuardStateListeners) listener(version); }
      })
    : undefined;
  documents = createCollaborativeDocumentStore({
    workspaceRoot: project.workspacePath,
    projectId: project.id,
    onPersisted(path, content) {
      conflictGuard?.persisted(path, content);
      for (const listener of fileSavedListeners) listener(path);
    },
    onDocumentPrepared: (name, document, filePath) => conflictGuard?.documentPrepared(name, document, filePath),
    onDocumentRetired: (filePath) => conflictGuard?.retirePath(filePath),
    onDocumentReleased: (filePath) => conflictGuard?.releaseDocument(filePath),
    filesystemOrigin: (filePath, content) => conflictGuard?.resolveFilesystemOrigin(filePath, content),
    onFilesystemReconciled: (filePath, content) => conflictGuard?.agentGuard.completeOrigin(filePath, content),
    onUnopenedGuardRevert: (filePath, before, after, ownerId) => conflictGuard?.workspaceReverted(filePath, before, after, ownerId),
    shouldPinDocument: (filePath) => conflictGuard?.shouldPinDocument(filePath) ?? false,
    onPersistenceGateOpened: () => conflictGuard?.persistenceGateChanged(),
    ...(conflictGuard ? {
      persistGate: (filePath: string) => conflictGuard.persistGate(filePath),
      onPersistBlocked: (filePath: string, reason?: string) => conflictGuard.persistBlocked(filePath, reason),
      onPersistConflict: (filePath: string) => conflictGuard.persistConflict(filePath),
      onPersistError: (filePath: string, error: unknown) => conflictGuard.persistError(filePath, error)
    } : {})
  });
  const terminal = createSharedTerminal({
    workspaceRoot: project.workspacePath,
    enabled: options.terminalEnabled !== false
  });
  const room = rooms.createRoom(project.workspacePath, project.name);
  const guardMembers = options.guardMembers ?? createMemberStore({ projects: () => [project], normalizeRoles: guardMode !== "off" });
  const guard = createGuardService({
    project,
    roomId: room.id,
    rooms,
    events,
    members: guardMembers,
    metadataRoot: projectRoot,
    platformDataRoot: options.guardDataRoot ?? path.dirname(projectRoot),
    mode: guardMode,
    llmMode: options.guardLlmMode,
    approvalTimeoutMs: options.guardApprovalTimeoutMs,
    llm: options.guardLlm,
    otherWorkspaceRoots: options.otherWorkspaceRoots
  });
  let provider: ReturnType<typeof createKnowledgeProvider> | undefined;
  let capture: ReturnType<typeof createCaptureService> | undefined;
  const knowledge = options.knowledgeMode && options.knowledgeMode !== "off"
    ? createKnowledgeService({
      projectId: project.id,
      roomId: room.id,
      workspaceRoot: project.workspacePath,
      metadataRoot: projectRoot,
      documents,
      events,
      onChanged(change) {
        for (const listener of knowledgeChangedListeners) listener(change);
      },
      onNotify(memberId, message) {
        for (const listener of knowledgeNotificationListeners) listener(memberId, message);
      },
      onCardConfirmed(card) {
        return provider?.onCardConfirmed(card);
      }
    })
    : undefined;
  if (knowledge) {
    provider = createKnowledgeProvider({
      mode: options.knowledgeMode ?? "off",
      project,
      roomId: room.id,
      room,
      knowledge,
      events,
      metadataRoot: projectRoot,
      workspaceRoot: project.workspacePath,
      sensitiveValues: [options.llm?.apiKey].filter((value): value is string => Boolean(value)),
      ...(options.llm?.apiKey ? { rerank: { client: createOpenAICompatibleClient(options.llm), model: options.llm.model } } : {}),
      onConfigUpdated(nextConfig) { capture?.setRiskWarningConfig(nextConfig.riskWarning); capture?.setRecapLanguage(nextConfig.recapLanguage); }
    });
  }
  capture = knowledge ? createCaptureService({
      projectId: project.id, roomId: room.id, workspaceRoot: project.workspacePath, metadataRoot: projectRoot,
      knowledge, documents, chat, events, recordEvents: options.knowledgeRecordEvents, config: options.captureConfig, riskWarningConfig: options.riskWarningConfig, llm: options.llm,
      memberName(memberId) { return rooms.getMember(room.id, memberId)?.displayName ?? memberId; },
      onNotify(memberId, message) { for (const listener of knowledgeNotificationListeners) listener(memberId, message); }
    }) : undefined;
  if (provider && capture) void provider.getConfig().then((nextConfig) => { capture?.setRiskWarningConfig(nextConfig.riskWarning); capture?.setRecapLanguage(nextConfig.recapLanguage); });
  const terminalListeners = new Set<(data: string) => void>();
  const memberRoleListeners = new Set<(member: import("./types.js").RoomMember) => void>();
  const inputWindows = new Map<string, { count: number; timer: ReturnType<typeof setTimeout> }>();
  function flushInput(memberId: string) {
    const window = inputWindows.get(memberId);
    if (!window) return;
    clearTimeout(window.timer);
    inputWindows.delete(memberId);
    events.append({ type: "terminal_input", roomId: room.id, memberId, payload: {
      count: window.count,
      name: room.members.find((member) => member.id === memberId)?.displayName ?? memberId
    } });
  }
  const removeTerminalInputListener = terminal.onInput((memberId) => {
    const window = inputWindows.get(memberId);
    if (window) window.count += 1;
    else inputWindows.set(memberId, { count: 1, timer: setTimeout(() => flushInput(memberId), 1_000) });
  });
  const removeTerminalListener = terminal.onData((data) => {
    for (const listener of terminalListeners) listener(data);
  });
  const watcher = watchWorkspace(project.workspacePath, async (change) => {
    if (change.type === "unlink" || change.type === "unlinkDir") {
      documents.dropPath(change.path);
    }
    await capture?.external(change);
    if (change.type === "change" || change.type === "add") {
      await documents.reloadPath(change.path);
      await knowledge?.refreshExpired({ memberId: "filesystem", displayName: "系统" }, change.path);
    }
    conflictGuard?.workspaceChanged(change.path, change.type === "addDir" || change.type === "unlinkDir");
    if (change.type !== "change" && !isSuppressedWorkspaceChange(change)) {
      for (const listener of workspaceListeners) listener(change);
    }
  });

  function isSuppressedWorkspaceChange(change: WorkspaceChange) {
    const now = Date.now();
    suppressedWorkspaceChanges = suppressedWorkspaceChanges.filter(
      (suppression) => suppression.expiresAt > now
    );
    return suppressedWorkspaceChanges.some(
      (suppression) =>
        suppression.types.includes(change.type) &&
        (change.path === suppression.path ||
          (suppression.descendants &&
            change.path.startsWith(`${suppression.path}/`)))
    );
  }

  function suppressWatcherDuplicates(change: WorkspaceChange) {
    const expiresAt = Date.now() + 2_000;
    if (change.type === "rename") {
      suppressedWorkspaceChanges.push(
        {
          types: ["unlink", "unlinkDir"],
          path: change.fromPath,
          descendants: true,
          expiresAt
        },
        {
          types: ["add", "addDir"],
          path: change.path,
          descendants: true,
          expiresAt
        }
      );
      return;
    }
    if (change.type === "unlink" || change.type === "unlinkDir") {
      suppressedWorkspaceChanges.push({
        types: ["unlink", "unlinkDir"],
        path: change.path,
        descendants: true,
        expiresAt
      });
      return;
    }
    suppressedWorkspaceChanges.push({
      types: [change.type],
      path: change.path,
      descendants: false,
      expiresAt
    });
  }

  return {
    project,
    terminalEnabled: terminal.enabled,
    events,
    rooms,
    chat,
    conflictGuard,
    documents,
    terminal,
    knowledge,
    knowledgeProvider: provider,
    llm: options.llm,
    capture,
    room,
    guard,
    onWorkspaceChanged(listener: (change: WorkspaceChange) => void) {
      workspaceListeners.add(listener);
      return () => workspaceListeners.delete(listener);
    },
    onChatMessage(listener: (message: ChatMessage) => void) {
      return chat.onMessage(listener);
    },
    suppressWorkspaceChange(change: WorkspaceChange) {
      suppressWatcherDuplicates(change);
    },
    announceWorkspaceChange(change: WorkspaceChange) {
      conflictGuard?.workspaceChanged(change.path, change.type === "addDir" || change.type === "unlinkDir");
      for (const listener of workspaceListeners) listener(change);
    },
    onFileSaved(listener: (path: string) => void) {
      fileSavedListeners.add(listener);
      return () => fileSavedListeners.delete(listener);
    },
    onKnowledgeChanged(listener: (change: { cardId: string; action: string }) => void) {
      knowledgeChangedListeners.add(listener);
      return () => knowledgeChangedListeners.delete(listener);
    },
    onKnowledgeNotification(listener: (memberId: string, message: ServerMessage) => void) {
      knowledgeNotificationListeners.add(listener);
      return () => knowledgeNotificationListeners.delete(listener);
    },
    notifyKnowledge(memberId: string, message: ServerMessage) {
      for (const listener of knowledgeNotificationListeners) listener(memberId, message);
    },
    onConflictGuardStateChanged(listener: (version: number) => void) {
      conflictGuardStateListeners.add(listener);
      return () => conflictGuardStateListeners.delete(listener);
    },
    onTerminalData(listener: (data: string) => void) {
      terminalListeners.add(listener);
      return () => terminalListeners.delete(listener);
    },
    updateMemberRole(memberId: string, profileRole: string | undefined) {
      const member = rooms.updateMemberRole(room.id, memberId, profileRole);
      for (const listener of memberRoleListeners) listener(member);
      return member;
    },
    onMemberRoleChanged(listener: (member: import("./types.js").RoomMember) => void) {
      memberRoleListeners.add(listener);
      return () => memberRoleListeners.delete(listener);
    },
    async dispose() {
      workspaceListeners.clear();
      suppressedWorkspaceChanges = [];
      fileSavedListeners.clear();
      knowledgeChangedListeners.clear();
      knowledgeNotificationListeners.clear();
      conflictGuardStateListeners.clear();
      terminalListeners.clear();
      memberRoleListeners.clear();
      removeTerminalListener();
      removeTerminalInputListener();
      for (const memberId of inputWindows.keys()) flushInput(memberId);
      terminal.dispose();
      await watcher.close();
      await guard.awaitIdle();
      guard.dispose();
      await documents.awaitIdle();
      await capture?.dispose();
      await knowledge?.awaitIdle();
      await documents.dispose();
      await chat.awaitIdle();
      await events.awaitIdle();
      await conflictGuard?.dispose();
      await conflictGuard?.waitForTrace();
    }
  };
}

export type ProjectRuntime = ReturnType<typeof createProjectRuntime>;
