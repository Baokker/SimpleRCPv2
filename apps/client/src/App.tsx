import { MessagesSquare, Moon, PanelBottom, PanelRight, ShieldAlert, Sun } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import {
  createWorkspaceDirectory,
  createWorkspaceFile,
  createTeamAgent,
  cancelAgentRun,
  deleteWorkspacePath,
  getChatMessages,
  getEvents,
  getRoom,
  getAgentTrace,
  getAgentRuns,
  getTeamAgents,
  getWorkspaceDirectory,
  joinRoom,
  readWorkspaceFile,
  renameWorkspacePath,
  sendChatMessage,
  sendConnectionOffline
} from "./api";
import { createConnectionId } from "./memberIdentity";
import { acknowledgeConflictWarning, getConflictGuardState, getServerInfo } from "./api";
import type { ConflictGuardState } from "./conflictGuardTypes";
import { conflictWarning, humanConflict } from "./conflictGuardPresentation";
import { CollaborationPanel } from "./components/CollaborationPanel";
import { GuardBadge, ReadableText } from "./components/ConflictGuardText";
import { EditorArea, type OpenFile } from "./components/EditorArea";
import {
  JoinProject,
  type ProjectIdentity
} from "./components/JoinProject";
import { ProjectHome } from "./components/ProjectHome";
import { LanguageSwitcher } from "./components/LanguageSwitcher";
import { TerminalPanel } from "./components/TerminalPanel";
import { WorkspaceExplorer } from "./components/WorkspaceExplorer";
import {
  WorkspaceDialog,
  type WorkspaceDialogAction
} from "./components/WorkspaceDialog";
import { mergeFileEditChanges } from "./editActivity";
import { connectionText, type SaveState } from "./format";
import { useProjectRoute } from "./hooks/useProjectRoute";
import { useWorkspaceNotifications } from "./hooks/useWorkspaceNotifications";
import { useI18n } from "./i18n";
import { errorText } from "./i18n/messages";
import { L } from "./i18n/legacy";
import { readLocalStorage, writeLocalStorage } from "./localStorage";
import {
  connectRoomSocket,
  type ClientSocket,
  type ConnectionState
} from "./socket";
import {
  applyTheme,
  THEME_STORAGE_KEY,
  type ThemeMode
} from "./theme";
import {
  activeDirectoryPrefix,
  addAncestorDirectories,
  composeWorkspaceTree,
  remapLoadedDirectories,
  setDirectoryChildren
} from "./workspaceTree";
import type {
  AgentRun,
  AgentSession,
  AgentTraceEvent,
  ChatMessage,
  CursorPosition,
  EditorSelection,
  EventRecord,
  FileEditActivity,
  FileEditChange,
  RemoteCursor,
  RoomMember,
  ProjectRecord,
  WorkspaceChange,
  WorkspaceNode
} from "./types";

type ResizeTarget = "workspace" | "collaboration" | "terminal";

const WORKSPACE_WIDTH_KEY = "simplercp.layout.workspaceWidth";
const COLLABORATION_WIDTH_KEY = "simplercp.layout.collaborationWidth";
const TERMINAL_HEIGHT_KEY = "simplercp.layout.terminalHeight";

interface PendingFileEdit extends FileEditActivity {
  timer: number;
}

export function App({ initialTheme }: { initialTheme: ThemeMode }) {
  const [theme, setTheme] = useState(initialTheme);
  const projectMatch = window.location.pathname.match(/^\/projects\/([^/]+)\/?$/);

  function toggleTheme() {
    const nextTheme = theme === "dark" ? "light" : "dark";
    applyTheme(nextTheme);
    writeLocalStorage(THEME_STORAGE_KEY, nextTheme);
    setTheme(nextTheme);
  }

  if (!projectMatch) {
    return <ProjectHome theme={theme} onToggleTheme={toggleTheme} />;
  }

  return (
    <ProjectRoute
      projectId={decodeURIComponent(projectMatch[1] ?? "")}
      theme={theme}
      onToggleTheme={toggleTheme}
    />
  );
}

function ProjectRoute({
  projectId,
  theme,
  onToggleTheme
}: {
  projectId: string;
  theme: ThemeMode;
  onToggleTheme(): void;
}) {
  const { t } = useI18n();
  const {
    project,
    roomId,
    participants,
    terminalEnabled,
    identity,
    loading,
    error,
    setIdentity,
    retry
  } = useProjectRoute(projectId);

  if (loading) {
    return <main className="route-loading">{t("loadingProject")}</main>;
  }
  if (error || !project || (identity && !roomId)) {
    return (
      <main className="route-error" data-testid="route-error">
        <LanguageSwitcher />
        <h1>{t("unableToOpenProject")}</h1>
        <p>{errorText(t, error, t("projectNotFound"))}</p>
        <div>
          <a href="/" data-testid="route-error-projects">{t("projects")}</a>
          <button
            type="button"
            onClick={retry}
            data-testid="route-error-retry"
          >
            {t("retry")}
          </button>
        </div>
      </main>
    );
  }
  if (!identity) {
    return (
      <JoinProject
        projectName={project.name}
        projectId={project.id}
        participants={participants}
        onJoin={setIdentity}
      />
    );
  }
  return (
    <WorkspacePage
      project={project}
      roomId={roomId}
      identity={identity}
      terminalEnabled={terminalEnabled}
      theme={theme}
      onToggleTheme={onToggleTheme}
    />
  );
}

function WorkspacePage({
  project,
  roomId,
  identity,
  terminalEnabled,
  theme,
  onToggleTheme
}: {
  project: ProjectRecord;
  roomId: string;
  identity: ProjectIdentity;
  terminalEnabled: boolean;
  theme: ThemeMode;
  onToggleTheme(): void;
}) {
  const { t } = useI18n();
  const translateRef = useRef(t);
  useLayoutEffect(() => {
    translateRef.current = t;
  }, [t]);
  const projectId = project.id;
  const displayName = identity.displayName;
  const [member, setMember] = useState<RoomMember | null>(null);
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [tree, setTree] = useState<WorkspaceNode[]>([]);
  const [openFiles, setOpenFiles] = useState<OpenFile[]>([]);
  const [activePath, setActivePath] = useState<string>();
  const [symbolNavigation, setSymbolNavigation] = useState<{ path: string; lineNumber: number; sequence: number }>();
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [teamAgents, setTeamAgents] = useState<AgentSession[]>([]);
  const [agentRuns, setAgentRuns] = useState<AgentRun[]>([]);
  const [agentTraces, setAgentTraces] = useState<Record<string, AgentTraceEvent[]>>({});
  const loadedAgentTraceIdsRef = useRef(new Set<string>());
  const [remoteCursorMap, setRemoteCursorMap] = useState<
    Record<string, RemoteCursor>
  >({});
  const [chatText, setChatText] = useState("");
  const [chatSending, setChatSending] = useState(false);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("Connecting");
  const [followingMemberId, setFollowingMemberId] = useState<string>();
  const [workspaceDialog, setWorkspaceDialog] =
    useState<WorkspaceDialogAction>();
  const {
    workspaceNotice,
    workspaceError,
    showWorkspaceNotice,
    clearWorkspaceNotice,
    showWorkspaceError,
    clearWorkspaceError,
    dismissWorkspaceError,
    showProjectDeleted,
    projectDeleted
  } = useWorkspaceNotifications();
  const [saveState, setSaveState] = useState<SaveState>(
    "Saved"
  );
  const [conflictGuardState, setConflictGuardState] = useState<ConflictGuardState>();
  const seenT0WarningsRef = useRef(new Set<string>());
  const seenConflictWarningsRef = useRef(new Set<string>());
  const [conflictWarnings, setConflictWarnings] = useState<Array<NonNullable<ReturnType<typeof conflictWarning>>>>([]);
  const [collaborationVisible, setCollaborationVisible] = useState(true);
  const [terminalVisible, setTerminalVisible] = useState(terminalEnabled);
  const [workspaceWidth, setWorkspaceWidth] = useState(() => readLayoutDimension(WORKSPACE_WIDTH_KEY, 252, 180, 420));
  const [collaborationWidth, setCollaborationWidth] = useState(() => readLayoutDimension(COLLABORATION_WIDTH_KEY, 380, 280, 560));
  const [terminalHeight, setTerminalHeight] = useState(() => readLayoutDimension(TERMINAL_HEIGHT_KEY, 188, 120, 460));
  const socketRef = useRef<ClientSocket | null>(null);
  const membersRef = useRef<RoomMember[]>([]);
  const connectionRef = useRef<{ roomId: string; connectionId: string } | null>(
    null
  );
  const bootStartedRef = useRef(false);
  const pendingFileEditsRef = useRef(new Map<string, PendingFileEdit>());
  const pendingSavePathsRef = useRef(new Set<string>());
  const loadedDirectoriesRef = useRef(new Set<string>());
  const workspaceRefreshTimerRef = useRef<number>();
  const remoteCursors = useMemo(
    () => Object.values(remoteCursorMap),
    [remoteCursorMap]
  );

  useEffect(() => {
    if (bootStartedRef.current) return;
    bootStartedRef.current = true;
    let mounted = true;

    async function boot() {
      const connectionId = createConnectionId();
      const joined = await joinRoom(
        projectId,
        displayName,
        identity.role,
        identity.memberId,
        connectionId
      );
      const [room, workspaceTree, eventRecords, messages, agents, runs] =
        await Promise.all([
          getRoom(projectId),
          getWorkspaceDirectory(projectId, ""),
          getEvents(projectId),
          getChatMessages(projectId),
          getTeamAgents(projectId),
          getAgentRuns(projectId)
        ]);
      const chatRunIds = messages.flatMap((message) => message.runId ? [message.runId] : []).slice(-20);
      const relevantRuns = runs.filter((run) => run.status === "queued" || run.status === "running" || chatRunIds.includes(run.id));
      const traceEntries = await fetchAgentTraces(projectId, relevantRuns);

      if (!mounted) return;
      membersRef.current = room.members;
      setMember(joined.member);
      setMembers(room.members);
      setTree(workspaceTree);
      setEvents(eventRecords);
      setChatMessages(messages);
      setTeamAgents(agents);
      setAgentRuns(runs);
      setAgentTraces(traceEntries);
      for (const run of relevantRuns) loadedAgentTraceIdsRef.current.add(run.id);

      const connected = connectRoomSocket({
        projectId,
        roomId,
        memberId: joined.member.id,
        connectionId,
        onStateChange(state) {
          setConnectionState(state);
          if (state !== "Connected" && pendingSavePathsRef.current.size > 0) {
            setSaveState("Sync failed");
          }
          if (state === "Connected") {
            clearWorkspaceError();
            void refreshSharedState().catch(showWorkspaceError);
            void refreshWorkspaceTree().catch(showWorkspaceError);
          }
        },
        onProjectDeleted() {
          showProjectDeleted();
        },
        onMessage(message) {
          if (message.type === "presence") {
            membersRef.current = message.members;
            setMembers(message.members);
            const onlineIds = new Set(
              message.members
                .filter((candidate) => candidate.online)
                .map((candidate) => candidate.id)
            );
            setRemoteCursorMap((cursors) =>
              Object.fromEntries(
                Object.entries(cursors)
                  .filter(([memberId]) => onlineIds.has(memberId))
                  .map(([memberId, cursor]) => [
                    memberId,
                    {
                      ...cursor,
                      displayName:
                        message.members.find(
                          (candidate) => candidate.id === memberId
                        )?.displayName ?? cursor.displayName
                    }
                  ])
              )
            );
          }
          if (
            message.type === "cursor_change" &&
            message.memberId !== joined.member.id
          ) {
            const collaborator = membersRef.current.find(
              (candidate) => candidate.id === message.memberId
            );
            setRemoteCursorMap((cursors) => ({
              ...cursors,
              [message.memberId]: {
                memberId: message.memberId,
                displayName: collaborator?.displayName ?? "",
                path: message.path,
                position: message.position,
                selection: message.selection
              }
            }));
          }
          if (message.type === "chat_message") {
            void refreshSharedState().catch(showWorkspaceError);
          }
          if (message.type === "chat_message_created") {
            setChatMessages((current) => {
              const index = current.findIndex((item) => item.id === message.message.id);
              if (index < 0) return [...current, message.message];
              const next = [...current];
              next[index] = message.message;
              return next;
            });
          }
          if (message.type === "team_agents_changed") {
            setTeamAgents(message.agents);
          }
          if (message.type === "conflict_guard_state_changed") {
            if (message.state) {
              const state = message.state as ConflictGuardState;
              setConflictGuardState((previous) => previous && previous.version > state.version ? previous : state);
            } else void getConflictGuardState(projectId).then((state) => setConflictGuardState((previous) => previous && previous.version > state.version ? previous : state)).catch(showWorkspaceError);
          }
          if (message.type === "event") {
            setEvents((current) => current.some((event) => event.id === message.event.id)
              ? current
              : [...current, message.event]);
          }
          if (message.type === "workspace_changed") {
            applyWorkspaceChange(message.change);
            scheduleWorkspaceRefresh();
          }
          if (message.type === "file_saved") {
            pendingSavePathsRef.current.delete(message.path);
            if (pendingSavePathsRef.current.size === 0) setSaveState("Saved");
          }
          if (message.type === "agent_run_updated") {
            setAgentRuns((current) => {
              const index = current.findIndex((run) => run.id === message.run.id);
              if (index < 0) return [message.run, ...current];
              const next = [...current];
              next[index] = message.run;
              return next;
            });
          }
          if (message.type === "agent_trace_appended") {
            setAgentTraces((current) => ({
              ...current,
              [message.runId]: mergeTraceEvents(current[message.runId] ?? [], [message.event])
            }));
          }
        }
      });
      connectionRef.current = { roomId, connectionId };
      socketRef.current = connected;
      connected.sendReady();
    }

    void boot().catch(showWorkspaceError);
    return () => {
      mounted = false;
      flushAllFileEdits();
      const connection = connectionRef.current;
      if (connection) {
        sendConnectionOffline(projectId, connection.connectionId);
      }
      socketRef.current?.close();
      if (workspaceRefreshTimerRef.current) {
        window.clearTimeout(workspaceRefreshTimerRef.current);
      }
    };
  }, [displayName, identity.role, projectId, roomId]);

  useEffect(() => {
    writeLocalStorage(WORKSPACE_WIDTH_KEY, String(workspaceWidth));
  }, [workspaceWidth]);
  useEffect(() => {
    writeLocalStorage(COLLABORATION_WIDTH_KEY, String(collaborationWidth));
  }, [collaborationWidth]);
  useEffect(() => {
    writeLocalStorage(TERMINAL_HEIGHT_KEY, String(terminalHeight));
  }, [terminalHeight]);
  function startResize(target: ResizeTarget, event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const initial = { workspaceWidth, collaborationWidth, terminalHeight };
    document.body.dataset.resizing = target;
    const move = (moveEvent: PointerEvent) => {
      if (target === "workspace") setWorkspaceWidth(clampLayoutDimension(initial.workspaceWidth + moveEvent.clientX - startX, 180, 420));
      if (target === "collaboration") setCollaborationWidth(clampLayoutDimension(initial.collaborationWidth - (moveEvent.clientX - startX), 280, 560));
      if (target === "terminal") setTerminalHeight(clampLayoutDimension(initial.terminalHeight - (moveEvent.clientY - startY), 120, 460));
    };
    const stop = () => {
      document.body.removeAttribute("data-resizing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
  }

  const shellStyle = {
    "--workspace-pane-width": `${workspaceWidth}px`,
    "--collaboration-pane-width": `${collaborationWidth}px`,
    "--terminal-pane-height": `${terminalHeight}px`
  } as CSSProperties;

  useEffect(() => {
    function markOffline() {
      flushAllFileEdits();
      const connection = connectionRef.current;
      if (connection) {
        sendConnectionOffline(projectId, connection.connectionId);
      }
    }
    window.addEventListener("pagehide", markOffline);
    return () => window.removeEventListener("pagehide", markOffline);
  }, [projectId]);

  useEffect(() => {
    if (!roomId) return;
    const timer = window.setInterval(() => {
      void refreshSharedState().catch(showWorkspaceError);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [roomId]);

  useEffect(() => {
    const handleNotice = (event: Event) => {
      const message = (event as CustomEvent<string>).detail;
      if (message) showWorkspaceNotice(() => message);
    };
    window.addEventListener("simplercp-conflict-guard-notice", handleNotice);
    return () => window.removeEventListener("simplercp-conflict-guard-notice", handleNotice);
  }, [showWorkspaceNotice]);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const refresh = async () => {
      try {
        const info = await getServerInfo();
        if (info.features.conflictGuard === "off") { if (active) setConflictGuardState(undefined); return; }
        const state = await getConflictGuardState(projectId);
        if (active) {
          setConflictGuardState((previous) => previous && previous.version > state.version ? previous : state);
        }
      } catch {
        // 面板轮询失败时保留上一次冻结状态，下一次继续请求。
      } finally {
        if (active) timer = window.setTimeout(refresh, 1_000);
      }
    };
    void refresh();
    return () => { active = false; if (timer !== undefined) window.clearTimeout(timer); };
  }, [projectId]);

  useEffect(() => {
    const state = conflictGuardState;
    if (!state) return;
    for (const warning of state.t0Warnings ?? []) {
      if (seenT0WarningsRef.current.has(warning.id)) continue;
      seenT0WarningsRef.current.add(warning.id);
      showWorkspaceNotice(() => warning.summary);
    }
    for (const notice of state.agentNotices ?? []) {
      const id = `agent:${notice.id}`;
      if (seenT0WarningsRef.current.has(id)) continue;
      seenT0WarningsRef.current.add(id);
      showWorkspaceNotice(() => notice.summary);
    }
    if (state.mode !== "rules" && state.mode !== "full") return;
    const memberId = sessionStorage.getItem(`simplercp.memberId.${projectId}`) ?? identity.memberId;
    const warnings = (state.pairDecisions ?? []).flatMap((record) => {
      const warning = conflictWarning(record, memberId);
      if (!warning || seenConflictWarningsRef.current.has(warning.id)) return [];
      seenConflictWarningsRef.current.add(warning.id);
      return [warning];
    });
    const acknowledged = new Set((state.pairDecisions ?? []).filter((record) => record.acknowledged).map((record) => `${record.pair.id}:${record.revision}`));
    setConflictWarnings((previous) => {
      const remaining = previous.filter((warning) => !acknowledged.has(warning.id));
      return warnings.length || remaining.length !== previous.length ? [...remaining, ...warnings] : previous;
    });
  }, [conflictGuardState, projectId, identity.memberId, showWorkspaceNotice]);

  useEffect(() => {
    if (!followingMemberId) return;
    const cursor = remoteCursorMap[followingMemberId];
    const collaborator = members.find(
      (candidate) => candidate.id === followingMemberId
    );
    const path = cursor?.path ?? collaborator?.currentFile;
    if (!path) return;
    if (path !== activePath) {
      void openFile(path);
      return;
    }
    if (cursor) {
      window.requestAnimationFrame(() => {
        window.__simplercpEditors?.[path]?.revealPositionInCenter(
          cursor.position
        );
      });
    }
  }, [activePath, followingMemberId, members, remoteCursorMap]);

  async function refreshSharedState() {
    const [room, eventRecords, messages, agents, runs] = await Promise.all([
      getRoom(projectId),
      getEvents(projectId),
      getChatMessages(projectId),
      getTeamAgents(projectId),
      getAgentRuns(projectId)
    ]);
    membersRef.current = room.members;
    setMembers(room.members);
    setEvents(eventRecords);
    setChatMessages(messages);
    setTeamAgents(agents);
    setAgentRuns(runs);
  }

  async function refreshAgentState() {
    const runs = await getAgentRuns(projectId);
    setAgentRuns(runs);
  }

  async function loadAgentTrace(runId: string) {
    if (loadedAgentTraceIdsRef.current.has(runId)) return;
    loadedAgentTraceIdsRef.current.add(runId);
    try {
      const events = await getAgentTrace(projectId, runId);
      setAgentTraces((current) => ({
        ...current,
        [runId]: mergeTraceEvents(current[runId] ?? [], events)
      }));
    } catch (error) {
      loadedAgentTraceIdsRef.current.delete(runId);
      throw error;
    }
  }

  async function refreshEvents() {
    setEvents(await getEvents(projectId));
  }

  function applyWorkspaceChange(change: WorkspaceChange) {
    if (change.type === "rename") {
      remapOpenPath(change.fromPath, change.path);
      showWorkspaceNotice((translate) => translate("pathRenamed", { from: change.fromPath, to: change.path }));
      return;
    }
    if (change.type === "unlink" || change.type === "unlinkDir") {
      closePath(change.path, false);
      pendingSavePathsRef.current.delete(change.path);
      if (pendingSavePathsRef.current.size === 0) setSaveState("Saved");
      showWorkspaceNotice((translate) => translate("pathDeleted", { path: change.path }));
    }
  }

  async function loadDirectory(path: string) {
    loadedDirectoriesRef.current.add(path);
    const children = await getWorkspaceDirectory(projectId, path);
    setTree((nodes) => setDirectoryChildren(nodes, path, children));
  }

  async function refreshWorkspaceTree() {
    const paths = ["", ...loadedDirectoriesRef.current];
    const entries = await Promise.all(
      paths.map(async (path) => [path, await getWorkspaceDirectory(projectId, path)] as const)
    );
    const directories = new Map(entries);
    setTree(composeWorkspaceTree(directories.get("") ?? [], directories));
  }

  function scheduleWorkspaceRefresh() {
    if (workspaceRefreshTimerRef.current) {
      window.clearTimeout(workspaceRefreshTimerRef.current);
    }
    workspaceRefreshTimerRef.current = window.setTimeout(() => {
      workspaceRefreshTimerRef.current = undefined;
      void refreshWorkspaceTree().catch(showWorkspaceError);
    }, 150);
  }

  async function openFile(path: string) {
    if (activePath && activePath !== path) flushFileEdit(activePath);
    if (!openFiles.some((file) => file.path === path)) {
      let result = await readWorkspaceFile(projectId, path);
      if (result.status === "binary") {
        window.alert(
          translateRef.current("binaryFile", { path, size: formatBytes(result.size) })
        );
        return;
      }
      if (result.status === "large") {
        const shouldLoad = window.confirm(
          translateRef.current("confirmLargeFile", { path, size: formatBytes(result.size) })
        );
        if (!shouldLoad) return;
        result = await readWorkspaceFile(projectId, path, true);
      }
      if (result.status !== "text") return;
      setOpenFiles((files) =>
        files.some((file) => file.path === path)
          ? files
          : [...files, { path, content: result.content }]
      );
    }
    setActivePath(path);
    socketRef.current?.sendOpenFile(path);
    await refreshEvents();
  }

  function selectFile(path: string) {
    if (activePath && activePath !== path) flushFileEdit(activePath);
    setActivePath(path);
    socketRef.current?.sendOpenFile(path);
  }

  function reportFileEdit(path: string, change: FileEditChange) {
    pendingSavePathsRef.current.add(path);
    setSaveState("Saving");
    const timestamp = new Date().toISOString();
    const existing = pendingFileEditsRef.current.get(path);
    if (existing) window.clearTimeout(existing.timer);
    const merged = existing
      ? mergeFileEditChanges(existing, change)
      : change;
    const pending: PendingFileEdit = {
      ...merged,
      startedAt: existing?.startedAt ?? timestamp,
      finishedAt: timestamp,
      timer: window.setTimeout(() => flushFileEdit(path), 2_000)
    };
    pendingFileEditsRef.current.set(path, pending);
  }

  function flushFileEdit(path: string) {
    const pending = pendingFileEditsRef.current.get(path);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingFileEditsRef.current.delete(path);
    socketRef.current?.sendFileEdited(path, {
      ranges: pending.ranges,
      addedLines: pending.addedLines,
      removedLines: pending.removedLines,
      startedAt: pending.startedAt,
      finishedAt: pending.finishedAt
    });
  }

  function flushAllFileEdits() {
    for (const path of pendingFileEditsRef.current.keys()) {
      flushFileEdit(path);
    }
  }

  function changeCursor(
    path: string,
    position: CursorPosition,
    selection: EditorSelection
  ) {
    socketRef.current?.sendCursorChange(path, position, selection);
  }

  async function sendChat() {
    const text = chatText.trim();
    if (!text || !member || !roomId || chatSending) return;
    setChatSending(true);
    clearWorkspaceError();
    try {
      const command = text.match(/^\/agent\s+new\s+(.+)$/i);
      if (command?.[1]) {
        const [name, ...description] = command[1].trim().split(/\s+/);
        const response = await createTeamAgent(projectId, {
          name: name ?? "",
          description: description.join(" ") || undefined
        });
        setTeamAgents((current) => [response.agent, ...current.filter((agent) => agent.id !== response.agent.id)]);
      } else {
        await sendChatMessage(projectId, { text });
      }
      setChatText("");
      await refreshSharedState();
    } catch (error) {
      showWorkspaceError(error);
    } finally {
      setChatSending(false);
    }
  }

  async function submitWorkspaceDialog(path: string) {
    if (!workspaceDialog || !member) return;
    if (workspaceDialog.type === "create-file") {
      await createWorkspaceFile(projectId, path, member.id);
      addAncestorDirectories(loadedDirectoriesRef.current, path);
      await refreshWorkspaceTree();
      await openFile(path);
      return;
    }
    if (workspaceDialog.type === "create-folder") {
      await createWorkspaceDirectory(projectId, path, member.id);
      addAncestorDirectories(loadedDirectoriesRef.current, path);
      await refreshWorkspaceTree();
      await refreshEvents();
      return;
    }
    if (workspaceDialog.type === "rename") {
      if (path === workspaceDialog.path) return;
      flushAllFileEdits();
      await renameWorkspacePath(
        projectId,
        workspaceDialog.path,
        path,
        member.id
      );
      remapOpenPath(workspaceDialog.path, path);
      await refreshWorkspaceTree();
      await refreshEvents();
      return;
    }
    flushAllFileEdits();
    await deleteWorkspacePath(projectId, workspaceDialog.path, member.id);
    loadedDirectoriesRef.current = new Set(
      [...loadedDirectoriesRef.current].filter(
        (directory) =>
          directory !== workspaceDialog.path &&
          !directory.startsWith(`${workspaceDialog.path}/`)
      )
    );
    closePath(workspaceDialog.path);
    await refreshWorkspaceTree();
    await refreshEvents();
  }

  function followMember(memberId: string) {
    setFollowingMemberId((current) =>
      current === memberId ? undefined : memberId
    );
  }

  function remapOpenPath(fromPath: string, toPath: string) {
    loadedDirectoriesRef.current = remapLoadedDirectories(
      loadedDirectoriesRef.current,
      fromPath,
      toPath
    );
    addAncestorDirectories(loadedDirectoriesRef.current, toPath);
    setOpenFiles((files) =>
      files.map((file) =>
        file.path === fromPath || file.path.startsWith(`${fromPath}/`)
          ? { ...file, path: `${toPath}${file.path.slice(fromPath.length)}` }
          : file
      )
    );
    setActivePath((current) => {
      if (current !== fromPath && !current?.startsWith(`${fromPath}/`)) {
        return current;
      }
      const nextPath = `${toPath}${current.slice(fromPath.length)}`;
      socketRef.current?.sendOpenFile(nextPath);
      return nextPath;
    });
  }

  function closePath(path: string, flush = true) {
    for (const pendingPath of pendingFileEditsRef.current.keys()) {
      if (pendingPath === path || pendingPath.startsWith(`${path}/`)) {
        if (flush) flushFileEdit(pendingPath);
        else pendingFileEditsRef.current.delete(pendingPath);
      }
    }
    setOpenFiles((files) => {
      const remaining = files.filter(
        (file) => file.path !== path && !file.path.startsWith(`${path}/`)
      );
      setActivePath((current) => {
        if (current !== path && !current?.startsWith(`${path}/`)) return current;
        const nextPath = remaining.at(-1)?.path;
        if (nextPath) socketRef.current?.sendOpenFile(nextPath);
        return nextPath;
      });
      return remaining;
    });
  }

  function closeFile(path: string) {
    const index = openFiles.findIndex((file) => file.path === path);
    if (index < 0) return;
    flushFileEdit(path);
    const remaining = openFiles.filter((file) => file.path !== path);
    setOpenFiles(remaining);

    if (activePath === path) {
      const next = remaining[Math.min(index, remaining.length - 1)];
      setActivePath(next?.path);
      if (next) socketRef.current?.sendOpenFile(next.path);
    }
  }

  return (
    <main
      className={`app-shell${collaborationVisible ? "" : " collaboration-hidden"}${terminalVisible ? "" : " terminal-hidden"}`}
      style={shellStyle}
    >
      {workspaceError ? (
        <div className="workspace-alert" role="alert" data-testid="workspace-error">
          <span>{workspaceError}</span>
          {projectDeleted ? (
            <a href="/">{t("projects")}</a>
          ) : (
            <button type="button" onClick={() => window.location.reload()}>
              {t("retry")}
            </button>
          )}
          <button
            type="button"
            aria-label={t("dismissError")}
            onClick={dismissWorkspaceError}
          >
            ×
          </button>
        </div>
      ) : null}
      {workspaceNotice ? (
        <div className="workspace-notice" data-testid="workspace-notice">
          <span>{workspaceNotice}</span>
          <button
            type="button"
            aria-label={t("dismissNotification")}
            onClick={clearWorkspaceNotice}
          >
            ×
          </button>
        </div>
      ) : null}
      <div className="conflict-warning-list">{conflictWarnings.map((warning) => (
        <div className="workspace-notice conflict-warning" role="status" data-testid="conflict-warning" key={warning.id}>
          <div className="conflict-warning-content"><div className="conflict-item-header"><strong className="conflict-warning-title"><ShieldAlert size={14} aria-hidden="true" />{L("冲突预防提醒")}</strong><GuardBadge tone="warning">{L("提醒")}</GuardBadge></div><ReadableText text={warning.summary} />{warning.suggestion ? <ReadableText text={L("建议：{0}", warning.suggestion)} /> : null}{warning.modelLabel ? <small>{warning.modelLabel}</small> : null}<div className="conflict-relation"><span className="conflict-field-label">{L("关联路径")}</span><ul className="conflict-relation-lines">{warning.path.split(" → ").map((line, index) => <li key={index}>{line}</li>)}</ul></div></div>
          <button type="button" onClick={() => void acknowledgeConflictWarning(projectId, warning.pairId, warning.revision, warning.warningKey).then(() => setConflictWarnings((previous) => previous.filter((entry) => entry.id !== warning.id))).catch(showWorkspaceError)}>{L("我已了解")}</button>
          <button type="button" aria-label={L("关闭通知")} onClick={() => setConflictWarnings((previous) => previous.filter((entry) => entry.id !== warning.id))}>×</button>
        </div>
      ))}</div>
      <aside className="workspace-pane">
        <WorkspaceExplorer
          tree={tree}
          activePath={activePath}
          workspaceName={project.name}
          canManageFiles={Boolean(member)}
          onOpenFile={(path) => void openFile(path).catch(showWorkspaceError)}
          onExpandDirectory={(path) =>
            void loadDirectory(path).catch(showWorkspaceError)
          }
          onCreateFile={() =>
            setWorkspaceDialog({
              type: "create-file",
              initialPath: activeDirectoryPrefix(activePath)
            })
          }
          onCreateFolder={() =>
            setWorkspaceDialog({
              type: "create-folder",
              initialPath: activeDirectoryPrefix(activePath)
            })
          }
          onRenamePath={(path) => setWorkspaceDialog({ type: "rename", path })}
          onDeletePath={(path) => setWorkspaceDialog({ type: "delete", path })}
        />
      </aside>
      <section className="editor-pane">
        <EditorArea
          openFiles={openFiles}
          activePath={activePath}
          projectId={projectId}
          roomId={roomId}
          memberId={member?.id ?? ""}
          canEdit={Boolean(member)}
          theme={theme}
          remoteCursors={remoteCursors}
          saveState={saveState}
          navigationTarget={symbolNavigation}
          onSelectFile={selectFile}
          onCloseFile={closeFile}
          onLocalEdit={reportFileEdit}
          onCursorChange={changeCursor}
          frozenRegions={conflictGuardState?.frozenFiles}
          analyzingRegions={conflictGuardState?.analyzingFiles}
          conflictCards={(conflictGuardState?.pairDecisions ?? []).filter((record) => humanConflict(record.pair) && record.status === "judged" && record.verdict?.decision === "lock").map((record) => ({
            pairId: record.pair.id,
            summary: record.verdict?.adjudication ? L("{0} 建议：{1} · 由{2}模型判定 · {3} ms", record.conflict?.explanationZh ?? record.verdict.adjudication.userExplanation, record.conflict?.suggestionZh ?? record.verdict.adjudication.suggestedAction, record.verdict.adjudication.source === "fast" ? L("快判") : L("深判"), Math.round(record.verdict.adjudication.latencyMs)) : record.conflict?.summaryZh ?? record.verdict?.summary ?? L("修改之间存在冲突"),
            files: [record.pair.left.symbol.split("#")[0] ?? "", record.pair.right.symbol.split("#")[0] ?? ""]
          }))}
        />
      </section>
      <aside className="collab-pane" hidden={!collaborationVisible}>
        <CollaborationPanel
          members={members}
          events={events}
          chatMessages={chatMessages}
          teamAgents={teamAgents}
          agentRuns={agentRuns}
          agentTraces={agentTraces}
          remoteCursors={remoteCursors}
          chatText={chatText}
          chatSending={chatSending}
          onChatTextChange={setChatText}
          onSendChat={sendChat}
          member={member}
          projectId={projectId}
          workspaceRoot={project.workspacePath}
          workspaceTree={tree}
          roomId={roomId}
          followingMemberId={followingMemberId}
          onFollowMember={followMember}
          onOpenFile={(path) => void openFile(path).catch(showWorkspaceError)}
          onError={showWorkspaceError}
          onOpenSymbol={(path, lineNumber) => {
            void openFile(path).then(() => setSymbolNavigation((previous) => ({ path, lineNumber, sequence: (previous?.sequence ?? 0) + 1 }))).catch(showWorkspaceError);
          }}
          onLoadAgentTrace={(runId) => void loadAgentTrace(runId).catch(showWorkspaceError)}
          onCreateTeamAgent={async (name, description) => {
            const response = await createTeamAgent(projectId, { name, description });
            setTeamAgents((current) => [response.agent, ...current.filter((agent) => agent.id !== response.agent.id)]);
          }}
          onCancelAgentRun={async (runId) => {
            const response = await cancelAgentRun(projectId, runId);
            setAgentRuns((current) => current.map((run) => run.id === runId ? response.run : run));
            void refreshAgentState().catch(showWorkspaceError);
          }}
        />
      </aside>
      {terminalEnabled ? (
        <section className="terminal-pane" hidden={!terminalVisible}>
          <TerminalPanel
            projectId={projectId}
            theme={theme}
            canRun={Boolean(member)}
            memberId={member?.id ?? ""}
          />
        </section>
      ) : null}
      <div className="status-bar" data-testid="status-bar">
        <span data-testid="connection-state">{connectionText(t, connectionState)}</span>
        {connectionState === "Offline" && !projectDeleted ? (
          <button
            className="connection-retry"
            type="button"
            onClick={() => socketRef.current?.retry()}
          >
            {t("reconnect")}
          </button>
        ) : null}
        <span>{t("roomStatus", { id: roomId || "..." })}</span>
        <span>{member?.displayName ?? t("joining")}</span>
        <span>{project.name}</span>
        {followingMemberId ? (
          <span>
            {t("following", { name: members.find((candidate) => candidate.id === followingMemberId)?.displayName ?? t("collaborator") })}
          </span>
        ) : null}
        {terminalEnabled ? (
          <button
            className="status-tool"
            type="button"
            onClick={() => setTerminalVisible((visible) => !visible)}
            aria-label={t(terminalVisible ? "hideTerminal" : "showTerminal")}
            title={t(terminalVisible ? "hideTerminal" : "showTerminal")}
            data-testid="toggle-terminal"
          >
            <PanelBottom size={14} />
          </button>
        ) : null}
        <button
          className="status-tool"
          type="button"
          onClick={() => setCollaborationVisible((visible) => !visible)}
          aria-label={t(collaborationVisible ? "hideCollaboration" : "showCollaboration")}
          title={t(collaborationVisible ? "hideCollaboration" : "showCollaboration")}
          data-testid="toggle-collaboration"
        >
          {collaborationVisible ? (
            <PanelRight size={14} />
          ) : (
            <MessagesSquare size={14} />
          )}
        </button>
        <button
          className="theme-toggle"
          type="button"
          onClick={onToggleTheme}
          aria-label={t(theme === "dark" ? "lightMode" : "darkMode")}
          title={t(theme === "dark" ? "lightMode" : "darkMode")}
          data-testid="theme-toggle"
        >
          {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
        </button>
        <LanguageSwitcher />
      </div>
      <div className="resize-handle resize-handle-workspace" role="separator" aria-orientation="vertical" aria-label={t("resizeWorkspace")} onPointerDown={(event) => startResize("workspace", event)} />
      {collaborationVisible ? (
        <div className="resize-handle resize-handle-collaboration" role="separator" aria-orientation="vertical" aria-label={t("resizeCollaboration")} onPointerDown={(event) => startResize("collaboration", event)} />
      ) : null}
      {terminalVisible && terminalEnabled ? (
        <div className={`resize-handle resize-handle-terminal${collaborationVisible ? "" : " collaboration-hidden"}`} role="separator" aria-orientation="horizontal" aria-label={t("resizeTerminal")} onPointerDown={(event) => startResize("terminal", event)} />
      ) : null}
      {workspaceDialog ? (
        <WorkspaceDialog
          action={workspaceDialog}
          onClose={() => setWorkspaceDialog(undefined)}
          onSubmit={submitWorkspaceDialog}
        />
      ) : null}
    </main>
  );
}

function readLayoutDimension(key: string, fallback: number, minimum: number, maximum: number) {
  const stored = readLocalStorage(key);
  if (stored === null) return fallback;
  const value = Number(stored);
  return Number.isFinite(value) ? clampLayoutDimension(value, minimum, maximum) : fallback;
}

function clampLayoutDimension(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

async function fetchAgentTraces(projectId: string, runs: AgentRun[]) {
  const entries = await Promise.all(
    runs.map(async (run) => [run.id, await getAgentTrace(projectId, run.id)] as const)
  );
  return Object.fromEntries(entries) as Record<string, AgentTraceEvent[]>;
}

function mergeTraceEvents(
  current: AgentTraceEvent[],
  incoming: AgentTraceEvent[]
) {
  const bySequence = new Map(current.map((event) => [event.sequence, event]));
  for (const event of incoming) bySequence.set(event.sequence, event);
  return [...bySequence.values()].sort((left, right) => left.sequence - right.sequence);
}
