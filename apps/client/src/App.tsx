import { MessagesSquare, Moon, PanelBottom, PanelRight, ShieldAlert, Sun } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import {
  createWorkspaceDirectory,
  createWorkspaceFile,
  createTeamAgent,
  cancelAgentRun,
  deleteWorkspacePath,
  getChatMessages,
  getGuardRoles,
  getGuardSettings,
  updateGuardLlmMode,
  listGuardApprovals,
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
  sendConnectionOffline,
  getKnowledgeCards,
  createKnowledgeCard,
  generateKnowledgeDemo,
  updateKnowledgeCard,
  confirmKnowledgeCard,
  archiveKnowledgeCard,
  reanchorKnowledgeCard,
  getKnowledgeInbox,
  getPendingKnowledgeTeamCards,
  markKnowledgeWarningsRead
} from "./api";
import { createConnectionId } from "./memberIdentity";
import type { GuardApproval, GuardSettings } from "./types";
import { pendingKnowledgeSeen } from "./knowledgePresentation";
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
import { TerminalPanel } from "./components/TerminalPanel";
import { WorkspaceExplorer } from "./components/WorkspaceExplorer";
import {
  WorkspaceDialog,
  type WorkspaceDialogAction
} from "./components/WorkspaceDialog";
import { mergeFileEditChanges } from "./editActivity";
import { useProjectRoute } from "./hooks/useProjectRoute";
import { useWorkspaceNotifications } from "./hooks/useWorkspaceNotifications";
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
  WorkspaceNode,
  KnowledgeAnchorResolution,
  KnowledgeCard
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
    window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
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
  const {
    project,
    roomId,
    participants,
    terminalEnabled,
    knowledgeEnabled,
    identity,
    loading,
    error,
    setIdentity,
    retry
  } = useProjectRoute(projectId);

  if (loading) {
    return <main className="route-loading">Loading project</main>;
  }
  if (error || !project || (identity && !roomId)) {
    return (
      <main className="route-error" data-testid="route-error">
        <h1>Unable to open project</h1>
        <p>{error || "Project not found"}</p>
        <div>
          <a href="/" data-testid="route-error-projects">Projects</a>
          <button
            type="button"
            onClick={retry}
            data-testid="route-error-retry"
          >
            Retry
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
      knowledgeEnabled={knowledgeEnabled}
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
  knowledgeEnabled,
  theme,
  onToggleTheme
}: {
  project: ProjectRecord;
  roomId: string;
  identity: ProjectIdentity;
  terminalEnabled: boolean;
  knowledgeEnabled: boolean;
  theme: ThemeMode;
  onToggleTheme(): void;
}) {
  const projectId = project.id;
  const displayName = identity.displayName;
  const [member, setMember] = useState<RoomMember | null>(null);
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [scenarioRoles, setScenarioRoles] = useState<Awaited<ReturnType<typeof getGuardRoles>>["scenarios"]>();
  const [guardApprovals, setGuardApprovals] = useState<GuardApproval[]>([]);
  const [guardSettings, setGuardSettings] = useState<GuardSettings>();
  const [terminalControl, setTerminalControl] = useState<{ holderMemberId: string | null; expiresAt?: string; mode?: "full" | "human-only" | "native" | "off" }>({ holderMemberId: null });
  const [tree, setTree] = useState<WorkspaceNode[]>([]);
  const [openFiles, setOpenFiles] = useState<OpenFile[]>([]);
  const [activePath, setActivePath] = useState<string>();
  const [symbolNavigation, setSymbolNavigation] = useState<{ path: string; lineNumber: number; sequence: number }>();
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [teamAgents, setTeamAgents] = useState<AgentSession[]>([]);
  const [agentRuns, setAgentRuns] = useState<AgentRun[]>([]);
  const [agentTraces, setAgentTraces] = useState<Record<string, AgentTraceEvent[]>>({});
  const [knowledgeUpdateRuns, setKnowledgeUpdateRuns] = useState<Record<string, string[]>>({});
  const [knowledgeCards, setKnowledgeCards] = useState<KnowledgeCard[]>([]);
  const [knowledgeRefreshVersion, setKnowledgeRefreshVersion] = useState(0);
  const [knowledgeUnread, setKnowledgeUnread] = useState(0);
  const activeKnowledgeMemberIdRef = useRef<string>();
  const [knowledgeWarning, setKnowledgeWarning] = useState<{ cardId: string; file: string; warningId?: string }>();
  const [knowledgeResolutions, setKnowledgeResolutions] = useState<KnowledgeAnchorResolution[]>([]);
  const [knowledgePinSelection, setKnowledgePinSelection] = useState<{ file: string; selection: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number } }>();
  const [knowledgeCurrentSelection, setKnowledgeCurrentSelection] = useState<{ file: string; selection: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number } }>();
  const activeKnowledgePathRef = useRef(activePath);
  activeKnowledgePathRef.current = activePath;
  const knowledgeRequestVersionRef = useRef(0);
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
    showProjectDeleted,
    projectDeleted
  } = useWorkspaceNotifications();
  const [saveState, setSaveState] = useState<"Saved" | "Saving" | "Sync failed">(
    "Saved"
  );
  const [conflictGuardState, setConflictGuardState] = useState<ConflictGuardState>();
  const seenT0WarningsRef = useRef(new Set<string>());
  const seenConflictWarningsRef = useRef(new Set<string>());
  const [conflictWarnings, setConflictWarnings] = useState<Array<NonNullable<ReturnType<typeof conflictWarning>>>>([]);
  const [collaborationVisible, setCollaborationVisible] = useState(true);
  useEffect(() => {
    const openKnowledge = () => setCollaborationVisible(true);
    window.addEventListener("knowledge-open-card", openKnowledge);
    return () => window.removeEventListener("knowledge-open-card", openKnowledge);
  }, []);
  const [terminalVisible, setTerminalVisible] = useState(terminalEnabled);
  const [workspaceWidth, setWorkspaceWidth] = useState(() => readLayoutDimension(WORKSPACE_WIDTH_KEY, 252, 180, 420));
  const [collaborationWidth, setCollaborationWidth] = useState(() => readLayoutDimension(COLLABORATION_WIDTH_KEY, 380, 280, 560));
  const [terminalHeight, setTerminalHeight] = useState(() => readLayoutDimension(TERMINAL_HEIGHT_KEY, 188, 120, 460));
  const [unseenApprovalIds, setUnseenApprovalIds] = useState<Set<string>>(() => new Set());
  const [guardNotice, setGuardNotice] = useState<{ title: string; detail: string; tone: "approval" | "model" }>();
  const [llmJudging, setLlmJudging] = useState(false);
  const guardApprovalsRef = useRef<GuardApproval[]>([]);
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
  const knowledgeRefreshTimerRef = useRef<number>();
  const remoteCursors = useMemo(
    () => Object.values(remoteCursorMap),
    [remoteCursorMap]
  );

  useEffect(() => {
    void getGuardRoles().then((result) => setScenarioRoles(result.scenarios)).catch(showWorkspaceError);
  }, []);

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
      const [room, workspaceTree, eventRecords, messages, agents, runs, settings] =
        await Promise.all([
          getRoom(projectId),
          getWorkspaceDirectory(projectId, ""),
          getEvents(projectId),
          getChatMessages(projectId),
          getTeamAgents(projectId),
          getAgentRuns(projectId),
          getGuardSettings(projectId)
        ]);
      const chatRunIds = messages.flatMap((message) => message.runId ? [message.runId] : []).slice(-20);
      const relevantRuns = runs.filter((run) => run.status === "queued" || run.status === "running" || chatRunIds.includes(run.id));
      const traceEntries = await fetchAgentTraces(projectId, relevantRuns);

      if (!mounted) return;
      membersRef.current = room.members;
      setMember(joined.member);
      activeKnowledgeMemberIdRef.current = joined.member.id;
      setMembers(room.members);
      setTree(workspaceTree);
      setEvents(eventRecords);
      setChatMessages(messages);
      setGuardSettings(settings);
      void listGuardApprovals(projectId).then((result) => {
        guardApprovalsRef.current = result.approvals;
        setGuardApprovals(result.approvals);
        setUnseenApprovalIds(new Set(result.approvals.filter((approval) => approval.approverIds.includes(joined.member.id)).map((approval) => approval.id)));
      });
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
            void getGuardSettings(projectId).then(setGuardSettings).catch(showWorkspaceError);
            void refreshSharedState().catch(showWorkspaceError);
            void refreshWorkspaceTree().catch(showWorkspaceError);
            scheduleKnowledgeRefresh();
          }
        },
        onProjectDeleted() {
          showProjectDeleted();
        },
        onMessage(message) {
          if (message.type === "presence") {
            membersRef.current = message.members;
            setMembers(message.members);
            const currentMember = message.members.find((candidate) => candidate.id === joined.member.id);
            if (currentMember) setMember(currentMember);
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
          if (message.type === "guard_approval") {
            guardApprovalsRef.current = guardApprovalsRef.current.some((approval) => approval.id === message.approval.id) ? guardApprovalsRef.current : [...guardApprovalsRef.current, message.approval];
            setGuardApprovals(guardApprovalsRef.current);
            setLlmJudging(false);
            if (message.approval.decision.approvers !== "self" && (message.approval.noApprover || message.approval.approverIds.includes(joined.member.id))) {
              setUnseenApprovalIds((current) => new Set(current).add(message.approval.id));
              setGuardNotice({ title: message.approval.noApprover ? "No owner is online" : "Approval required in Team", detail: message.approval.request.command ?? message.approval.request.paths?.join(", ") ?? "A guarded request is waiting", tone: "approval" });
            }
          }
          if (message.type === "guard_approval_resolved") {
            guardApprovalsRef.current = guardApprovalsRef.current.filter((approval) => approval.id !== message.approvalId);
            setGuardApprovals(guardApprovalsRef.current);
            setUnseenApprovalIds((current) => {
              const next = new Set(current);
              next.delete(message.approvalId);
              return next;
            });
            setGuardNotice(undefined);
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
                displayName: collaborator?.displayName ?? "Collaborator",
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
            if (message.event.type === "guard_settings_updated") {
              void getGuardSettings(projectId).then(setGuardSettings).catch(showWorkspaceError);
            }
            if (message.event.type === "guard_llm_judging") {
              setLlmJudging(true);
              setGuardNotice({ title: "The model is reviewing a guarded request", detail: String(message.event.payload?.command ?? message.event.payload?.paths ?? "Review in progress"), tone: "model" });
            }
            if (message.event.type === "guard_llm_result") {
              setLlmJudging(false);
              const model = message.event.payload?.llm;
              if (model && typeof model === "object") {
                const judgment = model as Record<string, unknown>;
                const risk = String(judgment.risk ?? "unknown");
                const recommendation = risk === "high" ? "reject" : risk === "low" ? "approve" : "manual review";
                const confidence = typeof judgment.confidence === "number" ? `${Math.round(judgment.confidence * 100)}% confidence` : "confidence unavailable";
                setGuardNotice({ title: `Model recommendation: ${recommendation}`, detail: `${confidence} · ${String(judgment.reason ?? "No reason provided")}`, tone: "model" });
              }
            }
            if (message.event.type === "guard_llm_unavailable") {
              setLlmJudging(false);
              setGuardNotice({ title: "Model judgment unavailable", detail: String(message.event.payload?.reason ?? "Human approval is still required"), tone: "model" });
            }
            if (message.event.type === "guard_action") {
              setLlmJudging(false);
              const llm = message.event.payload?.llm;
              if (llm && typeof llm === "object" && "applied" in llm && llm.applied === true) {
                const resolvedApprovalIds = new Set(
                  guardApprovalsRef.current
                    .filter((approval) => approvalMatchesGuardAction(approval, message.event))
                    .map((approval) => approval.id)
                );
                guardApprovalsRef.current = guardApprovalsRef.current.filter((approval) => !approvalMatchesGuardAction(approval, message.event));
                setGuardApprovals(guardApprovalsRef.current);
                setUnseenApprovalIds((current) => {
                  const next = new Set(current);
                  for (const approvalId of resolvedApprovalIds) next.delete(approvalId);
                  return next;
                });
                const model = llm as Record<string, unknown>;
                const action = message.event.payload?.action === "deny" ? "rejected" : "approved";
                const confidence = typeof model.confidence === "number" ? `${Math.round(model.confidence * 100)}% confidence` : "confidence unavailable";
                setGuardNotice({ title: `The model automatically ${action} a request`, detail: `${confidence} · ${String(model.reason ?? "No reason provided")}`, tone: "model" });
              }
            }
          }
          if (message.type === "workspace_changed") {
            applyWorkspaceChange(message.change);
            scheduleWorkspaceRefresh();
          }
          if (message.type === "file_saved") {
            pendingSavePathsRef.current.delete(message.path);
            if (pendingSavePathsRef.current.size === 0) setSaveState("Saved");
            if (knowledgeEnabled) scheduleKnowledgeRefresh();
          }
          if (message.type === "knowledge_changed") {
            scheduleKnowledgeRefresh();
          }
          if (message.type === "knowledge_suggestion") {
            setKnowledgeRefreshVersion(version => version + 1);
            scheduleKnowledgeRefresh();
            if (message.popup) showWorkspaceNotice("有新的知识建议，请查看待处理。");
          }
          if (message.type === "knowledge_risk_warning") {
            setKnowledgeRefreshVersion(version => version + 1);
            scheduleKnowledgeRefresh();
            if (message.popup) setKnowledgeWarning({ cardId: message.cardId, file: message.file, warningId: message.warningId });
          }
          if (message.type === "knowledge_anchor_needs_review") {
            setKnowledgeRefreshVersion(version => version + 1);
            showWorkspaceNotice(message.reason === "file-missing" ? `知识关联的文件 ${message.file} 不存在，请检查文件路径。` : "知识关联的代码需要复核，请打开卡片查看原因。");
            scheduleKnowledgeRefresh();
          }
          if (message.type === "knowledge_update_available") {
            setKnowledgeRefreshVersion(version => version + 1);
            setKnowledgeUpdateRuns(current => ({
              ...current,
              [message.runId]: [...new Set([...(current[message.runId] ?? []), message.cardId])]
            }));
            showWorkspaceNotice("有新的知识卡片可供当前 Agent 任务参考。");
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
            if (knowledgeEnabled && ["knowledge_injected", "knowledge_post_check", "knowledge_tool_call"].includes(message.event.type)) scheduleKnowledgeRefresh();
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
      knowledgeRequestVersionRef.current += 1;
      flushAllFileEdits();
      const connection = connectionRef.current;
      if (connection) {
        sendConnectionOffline(projectId, connection.connectionId);
      }
      socketRef.current?.close();
      if (workspaceRefreshTimerRef.current) {
        window.clearTimeout(workspaceRefreshTimerRef.current);
      }
      if (knowledgeRefreshTimerRef.current) {
        window.clearTimeout(knowledgeRefreshTimerRef.current);
      }
    };
  }, [displayName, identity.role, projectId, roomId]);

  useEffect(() => {
    window.localStorage.setItem(WORKSPACE_WIDTH_KEY, String(workspaceWidth));
  }, [workspaceWidth]);
  useEffect(() => {
    window.localStorage.setItem(COLLABORATION_WIDTH_KEY, String(collaborationWidth));
  }, [collaborationWidth]);
  useEffect(() => {
    window.localStorage.setItem(TERMINAL_HEIGHT_KEY, String(terminalHeight));
  }, [terminalHeight]);
  useEffect(() => {
    const original = document.title.replace(/^\(\d+\)\s*/, "");
    document.title = unseenApprovalIds.size > 0 ? `(${unseenApprovalIds.size}) ${original}` : original;
    return () => { document.title = original; };
  }, [unseenApprovalIds]);
  const onApprovalSeen = useCallback((approvalId: string) => {
    setUnseenApprovalIds((current) => {
      if (!current.has(approvalId)) return current;
      const next = new Set(current);
      next.delete(approvalId);
      return next;
    });
  }, []);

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
    if (!knowledgeEnabled || !member) {
      setKnowledgeCards([]);
      setKnowledgeResolutions([]);
      setKnowledgeCurrentSelection(undefined);
      return;
    }
    setKnowledgeResolutions([]);
    setKnowledgeCurrentSelection(undefined);
    void refreshKnowledgeState().catch(showWorkspaceError);
  }, [activePath, knowledgeEnabled, member?.id]);
  useEffect(() => {
    const handleNotice = (event: Event) => {
      const message = (event as CustomEvent<string>).detail;
      if (message) showWorkspaceNotice(message);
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
      showWorkspaceNotice(warning.summary);
    }
    for (const notice of state.agentNotices ?? []) {
      const id = `agent:${notice.id}`;
      if (seenT0WarningsRef.current.has(id)) continue;
      seenT0WarningsRef.current.add(id);
      showWorkspaceNotice(notice.summary);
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
      showWorkspaceNotice(`${change.fromPath} was renamed to ${change.path}`);
      return;
    }
    if (change.type === "unlink" || change.type === "unlinkDir") {
      closePath(change.path, false);
      pendingSavePathsRef.current.delete(change.path);
      if (pendingSavePathsRef.current.size === 0) setSaveState("Saved");
      showWorkspaceNotice(`${change.path} was deleted`);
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
    setTree(nodes => composeWorkspaceTree(directories.get("") ?? [], directories, nodes));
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

  function scheduleKnowledgeRefresh() {
    if (!knowledgeEnabled) return;
    if (knowledgeRefreshTimerRef.current) window.clearTimeout(knowledgeRefreshTimerRef.current);
    knowledgeRefreshTimerRef.current = window.setTimeout(() => {
      knowledgeRefreshTimerRef.current = undefined;
      void refreshKnowledgeState().catch(showWorkspaceError);
    }, 180);
  }

  useEffect(() => {
    if (!knowledgeEnabled) return;
    const refresh = () => scheduleKnowledgeRefresh();
    window.addEventListener("knowledge-pending-read", refresh);
    return () => window.removeEventListener("knowledge-pending-read", refresh);
  }, [knowledgeEnabled, projectId]);

  async function refreshKnowledgeState() {
    if (!knowledgeEnabled) return;
    const viewerMemberId = activeKnowledgeMemberIdRef.current;
    const path = activeKnowledgePathRef.current;
    const requestVersion = ++knowledgeRequestVersionRef.current;
    const [cards, fileCards, inbox, pending] = await Promise.all([
      getKnowledgeCards(projectId),
      path ? getKnowledgeCards(projectId, path) : Promise.resolve({ cards: [], resolutions: [] }),
      getKnowledgeInbox(projectId),
      getPendingKnowledgeTeamCards(projectId)
    ]);
    if (requestVersion !== knowledgeRequestVersionRef.current || path !== activeKnowledgePathRef.current) return;
    setKnowledgeCards(cards.cards);
    setKnowledgeResolutions(fileCards.resolutions);
    setKnowledgeUnread(inbox.suggestions.filter(item => !viewerMemberId || !item.seenBy?.includes(viewerMemberId)).length + pending.cards.filter(card => !viewerMemberId || !pendingKnowledgeSeen(projectId, viewerMemberId, card)).length);
  }

  async function openFile(path: string) {
    if (activePath && activePath !== path) flushFileEdit(activePath);
    if (!openFiles.some((file) => file.path === path)) {
      let result = await readWorkspaceFile(projectId, path);
      if (result.status === "binary") {
        window.alert(
          `${path} is a binary file (${formatBytes(result.size)}) and cannot be opened in the text editor.`
        );
        return;
      }
      if (result.status === "large") {
        const shouldLoad = window.confirm(
          `${path} is ${formatBytes(result.size)}. Large files may slow down collaboration. Open it anyway?`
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
    setKnowledgeCurrentSelection({
      file: path,
      selection: {
        startLineNumber: selection.startLineNumber,
        startColumn: selection.startColumn,
        endLineNumber: selection.endLineNumber,
        endColumn: selection.endColumn
      }
    });
    socketRef.current?.sendCursorChange(path, position, selection);
  }

  function pinKnowledge(file: string, selection: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }) {
    if (!knowledgeEnabled) return;
    setCollaborationVisible(true);
    setKnowledgePinSelection({ file, selection });
    setKnowledgeCurrentSelection({ file, selection });
  }

  async function savePinnedKnowledge(input: import("./types").KnowledgeCardInput) {
    const result = await createKnowledgeCard(projectId, input);
    setKnowledgeCards((current) => [result.card, ...current]);
    setKnowledgePinSelection(undefined);
    scheduleKnowledgeRefresh();
  }

  async function updateKnowledge(id: string, input: import("./types").KnowledgeCardInput) {
    await updateKnowledgeCard(projectId, id, { ...input });
    await refreshKnowledgeState();
  }

  async function confirmKnowledge(id: string, edited?: boolean, durationMs?: number, patch?: import("./types").KnowledgeCardInput) {
    await confirmKnowledgeCard(projectId, id, edited, durationMs, patch);
    await refreshKnowledgeState();
  }

  async function archiveKnowledge(id: string, reason?: string) {
    await archiveKnowledgeCard(projectId, id, reason);
    await refreshKnowledgeState();
  }

  async function reanchorKnowledge(id: string, anchorIndex: number, selection: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }) {
    await reanchorKnowledgeCard(projectId, id, anchorIndex, selection);
    await refreshKnowledgeState();
  }

  async function openKnowledgeAnchor(path: string, range?: { startLine: number; startColumn: number; endLine: number; endColumn: number }) {
    await openFile(path);
    if (!range) return;
    const normalizedPath = path.replace(/\\/g, "/").replace(/^\/+/, "");
    const reveal = (attempt: number) => {
      const editor = window.__simplercpEditors?.[path];
      const modelPath = editor?.getModel()?.uri.path.replace(/^\/+/, "");
      if (!editor || !modelPath || (modelPath !== normalizedPath && !modelPath.endsWith(`/${normalizedPath}`))) {
        if (attempt < 30) window.requestAnimationFrame(() => reveal(attempt + 1));
        return;
      }
      const selection = {
        startLineNumber: range.startLine,
        startColumn: range.startColumn,
        endLineNumber: range.endLine,
        endColumn: range.endColumn
      };
      editor.setSelection(selection);
      editor.revealRangeInCenter(selection);
    };
    window.requestAnimationFrame(() => reveal(0));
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
            <a href="/">Projects</a>
          ) : (
            <button type="button" onClick={() => window.location.reload()}>
              Retry
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={clearWorkspaceError}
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
            aria-label="Dismiss notification"
            onClick={clearWorkspaceNotice}
          >
            ×
          </button>
        </div>
      ) : null}
      {guardNotice ? (
        <div className={`guard-notification guard-notification-${guardNotice.tone}`} role="status" data-testid="guard-notification">
          <strong>{guardNotice.title}</strong>
          <span>{guardNotice.detail}</span>
          <button type="button" aria-label="Dismiss guard notification" onClick={() => setGuardNotice(undefined)}>×</button>
        </div>
      ) : null}
      <div className="conflict-warning-list">{conflictWarnings.map((warning) => (
        <div className="workspace-notice conflict-warning" role="status" data-testid="conflict-warning" key={warning.id}>
          <div className="conflict-warning-content"><div className="conflict-item-header"><strong className="conflict-warning-title"><ShieldAlert size={14} aria-hidden="true" />冲突预防提醒</strong><GuardBadge tone="warning">提醒</GuardBadge></div><ReadableText text={warning.summary} />{warning.suggestion ? <ReadableText text={`建议：${warning.suggestion}`} /> : null}{warning.modelLabel ? <small>{warning.modelLabel}</small> : null}<div className="conflict-relation"><span className="conflict-field-label">关联路径</span><ul className="conflict-relation-lines">{warning.path.split(" → ").map((line, index) => <li key={index}>{line}</li>)}</ul></div></div>
          <button type="button" onClick={() => void acknowledgeConflictWarning(projectId, warning.pairId, warning.revision, warning.warningKey).then(() => setConflictWarnings((previous) => previous.filter((entry) => entry.id !== warning.id))).catch(showWorkspaceError)}>我已了解</button>
          <button type="button" aria-label="关闭通知" onClick={() => setConflictWarnings((previous) => previous.filter((entry) => entry.id !== warning.id))}>×</button>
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
          onPinKnowledge={pinKnowledge}
          onReanchorKnowledge={(id, index, selection) => reanchorKnowledge(id, index, selection).catch(showWorkspaceError)}
          knowledgeEnabled={knowledgeEnabled}
          knowledgeResolutions={knowledgeResolutions}
          knowledgeCards={knowledgeCards}
          frozenRegions={conflictGuardState?.frozenFiles}
          analyzingRegions={conflictGuardState?.analyzingFiles}
          conflictCards={(conflictGuardState?.pairDecisions ?? []).filter((record) => humanConflict(record.pair) && record.status === "judged" && record.verdict?.decision === "lock").map((record) => ({
            pairId: record.pair.id,
            summary: record.verdict?.adjudication ? `${record.conflict?.explanationZh ?? record.verdict.adjudication.userExplanation} 建议：${record.conflict?.suggestionZh ?? record.verdict.adjudication.suggestedAction} · 由${record.verdict.adjudication.source === "fast" ? "快判" : "深判"}模型判定 · ${Math.round(record.verdict.adjudication.latencyMs)} ms` : record.conflict?.summaryZh ?? record.verdict?.summary ?? "修改之间存在冲突",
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
          knowledgeUpdateRuns={knowledgeUpdateRuns}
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
          guardApprovals={guardApprovals}
          scenarioRoles={scenarioRoles ?? []}
          unreadApprovalCount={unseenApprovalIds.size}
          llmJudging={llmJudging}
          onApprovalSeen={onApprovalSeen}
          onApprovalResolved={() => void listGuardApprovals(projectId).then((result) => { guardApprovalsRef.current = result.approvals; setGuardApprovals(result.approvals); }).catch(showWorkspaceError)}
          controlHolderMemberId={terminalControl.holderMemberId}
          onControlState={(holderMemberId: string | null) => setTerminalControl((current) => ({ ...current, holderMemberId }))}
          followingMemberId={followingMemberId}
          onFollowMember={followMember}
          onOpenFile={(path) => void openFile(path).catch(showWorkspaceError)}
          onOpenKnowledgeAnchor={(path, range) => void openKnowledgeAnchor(path, range).catch(showWorkspaceError)}
          onError={showWorkspaceError}
          onOpenSymbol={(path, lineNumber) => {
            void openFile(path).then(() => setSymbolNavigation((previous) => ({ path, lineNumber, sequence: (previous?.sequence ?? 0) + 1 }))).catch(showWorkspaceError);
          }}
          conflictState={conflictGuardState}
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
          knowledgeEnabled={knowledgeEnabled}
          activePath={activePath}
          knowledgeRefreshVersion={knowledgeRefreshVersion}
          knowledgeUnread={knowledgeUnread}
          knowledgeCards={knowledgeCards}
          knowledgeResolutions={knowledgeResolutions}
          knowledgePinSelection={knowledgePinSelection}
          knowledgeCurrentSelection={knowledgeCurrentSelection}
          onCreateKnowledgeCard={savePinnedKnowledge}
          onUpdateKnowledgeCard={updateKnowledge}
          onConfirmKnowledgeCard={confirmKnowledge}
          onRefreshKnowledge={refreshKnowledgeState}
          onArchiveKnowledgeCard={archiveKnowledge}
          onClearKnowledgePinSelection={() => setKnowledgePinSelection(undefined)}
          onGenerateKnowledgeDemo={async () => {
            await generateKnowledgeDemo(projectId);
            await refreshKnowledgeState();
          }}
        />
      </aside>
      {knowledgeWarning ? <div className="knowledge-warning workspace-dialog-actions" role="status" data-testid="knowledge-risk-warning">
        <span>风险提醒：{knowledgeCards.find(card => card.id === knowledgeWarning.cardId)?.title ?? knowledgeWarning.file}</span>
        <button onClick={() => { const card = knowledgeCards.find(candidate => candidate.id === knowledgeWarning.cardId); if (card) window.dispatchEvent(new CustomEvent("knowledge-open-card", { detail: card.id })); if (knowledgeWarning.warningId) void markKnowledgeWarningsRead(projectId, [knowledgeWarning.warningId]).catch(showWorkspaceError); setKnowledgeWarning(undefined); }}>打开卡片</button>
        <button onClick={() => setKnowledgeWarning(undefined)}>关闭</button>
      </div> : null}
      {terminalEnabled ? (
        <section className="terminal-pane" hidden={!terminalVisible}>
          <TerminalPanel
            projectId={projectId}
            theme={theme}
            canRun={Boolean(member)}
            memberId={member?.id ?? ""}
            controlHolderName={members.find((candidate) => candidate.id === terminalControl.holderMemberId)?.displayName}
            isOwner={scenarioRoles?.some((role) => role.role === member?.profileRole && role.level === "owner") ?? false}
            rolesLoaded={Boolean(scenarioRoles)}
            guardSettings={guardSettings}
            onLlmModeChange={async (mode) => {
              const settings = await updateGuardLlmMode(projectId, mode);
              setGuardSettings(settings);
              showWorkspaceNotice("Review mode updated for new project requests");
            }}
            onError={showWorkspaceError}
            onControlState={(holderMemberId, expiresAt, mode) => setTerminalControl({ holderMemberId, expiresAt, mode })}
          />
        </section>
      ) : null}
      <div className="status-bar" data-testid="status-bar">
        <span data-testid="connection-state">{connectionState}</span>
        {connectionState === "Offline" && !projectDeleted ? (
          <button
            className="connection-retry"
            type="button"
            onClick={() => socketRef.current?.retry()}
          >
            Reconnect
          </button>
        ) : null}
        <span>Room {roomId || "..."}</span>
        <span>{member?.displayName ?? "Joining"}</span>
        <span>{project.name}</span>
        {followingMemberId ? (
          <span>
            Following {members.find((candidate) => candidate.id === followingMemberId)?.displayName ?? "collaborator"}
          </span>
        ) : null}
        {terminalEnabled ? (
          <button
            className="status-tool"
            type="button"
            onClick={() => setTerminalVisible((visible) => !visible)}
            aria-label={`${terminalVisible ? "Hide" : "Show"} terminal`}
            title={`${terminalVisible ? "Hide" : "Show"} terminal`}
            data-testid="toggle-terminal"
          >
            <PanelBottom size={14} />
          </button>
        ) : null}
        <button
          className="status-tool"
          type="button"
          onClick={() => setCollaborationVisible((visible) => !visible)}
          aria-label={`${collaborationVisible ? "Hide" : "Show"} collaboration`}
          title={`${collaborationVisible ? "Hide" : "Show"} collaboration`}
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
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          data-testid="theme-toggle"
        >
          {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
        </button>
      </div>
      <div className="resize-handle resize-handle-workspace" role="separator" aria-orientation="vertical" aria-label="Resize workspace explorer" onPointerDown={(event) => startResize("workspace", event)} />
      {collaborationVisible ? (
        <div className="resize-handle resize-handle-collaboration" role="separator" aria-orientation="vertical" aria-label="Resize collaboration panel" onPointerDown={(event) => startResize("collaboration", event)} />
      ) : null}
      {terminalVisible && terminalEnabled ? (
        <div className={`resize-handle resize-handle-terminal${collaborationVisible ? "" : " collaboration-hidden"}`} role="separator" aria-orientation="horizontal" aria-label="Resize terminal panel" onPointerDown={(event) => startResize("terminal", event)} />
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
  const stored = window.localStorage.getItem(key);
  if (stored === null) return fallback;
  const value = Number(stored);
  return Number.isFinite(value) ? clampLayoutDimension(value, minimum, maximum) : fallback;
}

function clampLayoutDimension(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function approvalMatchesGuardAction(approval: GuardApproval, event: EventRecord) {
  if (approval.request.memberId !== event.memberId) return false;
  const payload = event.payload ?? {};
  if (payload.source && approval.request.source !== payload.source) return false;
  if (payload.runId && approval.request.agentRunId !== payload.runId) return false;
  if (typeof payload.command === "string") return approval.request.command === payload.command;
  if (Array.isArray(payload.paths)) return JSON.stringify(approval.request.paths ?? []) === JSON.stringify(payload.paths);
  return false;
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
