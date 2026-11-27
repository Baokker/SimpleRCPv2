import path from "node:path";
import { createChatStore } from "./chat.js";
import { createCollaborativeDocumentStore } from "./collaborativeDocuments.js";
import { createEventLog } from "./eventLog.js";
import { getProjectMetadataPath, type ProjectRecord } from "./projects.js";
import { createRoomStore } from "./rooms.js";
import { createSharedTerminal } from "./sharedTerminal.js";
import type { ChatMessage, WorkspaceChange } from "./types.js";
import { watchWorkspace } from "./workspaceWatcher.js";
import { canonicalWorkspaceRoot } from "./workspacePath.js";
import { createProjectConflictGuard, type ProjectConflictGuardConfig } from "./conflictGuard/projectConflictGuard.js";
import { guardText } from "./conflictGuard/lang.js";

export function createProjectRuntime(
  project: ProjectRecord,
  options: { terminalEnabled?: boolean; conflictGuard?: ProjectConflictGuardConfig; sensitiveValues?: string[]; gitCommit?: string } = {}
) {
  project = { ...project, workspacePath: canonicalWorkspaceRoot(project.workspacePath) };
  const projectRoot = getProjectMetadataPath(project);
  const events = createEventLog(path.join(projectRoot, "activity.json"));
  const rooms = createRoomStore(events);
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
          if (actor.kind !== "human" && actor.kind !== "agent") return guardText("协作成员", "Collaborator");
          const name = room.members.find((member) => member.id === (actor.kind === "human" ? actor.memberId : actor.ownerId))?.displayName ?? guardText("协作成员", "Collaborator");
          return actor.kind === "human" ? guardText(`${name}（人）`, `${name} (human)`) : actor.teamAgent ? guardText(`${actor.teamAgent}（由 ${name} 触发）`, `${actor.teamAgent} (triggered by ${name})`) : guardText(`${name} 的 Agent`, `${name}'s Agent`);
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
  const terminalListeners = new Set<(data: string) => void>();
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
    if (change.type === "change" || change.type === "add") {
      await documents.reloadPath(change.path);
    }
    if (change.type === "unlink" || change.type === "unlinkDir") {
      documents.dropPath(change.path);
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
    room,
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
    onConflictGuardStateChanged(listener: (version: number) => void) {
      conflictGuardStateListeners.add(listener);
      return () => conflictGuardStateListeners.delete(listener);
    },
    onTerminalData(listener: (data: string) => void) {
      terminalListeners.add(listener);
      return () => terminalListeners.delete(listener);
    },
    async dispose() {
      workspaceListeners.clear();
      suppressedWorkspaceChanges = [];
      fileSavedListeners.clear();
      conflictGuardStateListeners.clear();
      terminalListeners.clear();
      removeTerminalListener();
      removeTerminalInputListener();
      for (const memberId of inputWindows.keys()) flushInput(memberId);
      await documents.awaitIdle();
      await chat.awaitIdle();
      await events.awaitIdle();
      terminal.dispose();
      await watcher.close();
      await documents.dispose();
      await conflictGuard?.dispose();
      await conflictGuard?.waitForTrace();
    }
  };
}

export type ProjectRuntime = ReturnType<typeof createProjectRuntime>;
