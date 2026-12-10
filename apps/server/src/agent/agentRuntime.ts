import type {
  AgentFileChange,
  AgentRuntimeStatus,
  AgentRunUsage
} from "@simplercp/shared";

export interface AgentRuntimeEvent {
  type: string;
  data: Record<string, unknown>;
}

export interface AgentRuntime {
  status(): Promise<AgentRuntimeStatus>;
  prepareWorkspace?(workspacePath: string): Promise<boolean>;
  getWorktree?(workspacePath: string): Promise<string>;
  prepareRun?(input: { workspacePath: string; sessionId: string; runPrompt: string }): Promise<void>;
  createSession(input: {
    workspacePath: string;
    title: string;
  }): Promise<{ id: string }>;
  run(input: {
    workspacePath: string;
    sessionId: string;
    prompt: string;
    system?: string;
    purpose?: "knowledge-recap";
    model?: string;
  }): Promise<{ text: string; messageId?: string; usage?: AgentRunUsage }>;
  getDiff(input: {
    workspacePath: string;
    sessionId: string;
    messageId?: string;
  }): Promise<AgentFileChange[]>;
  replyPermission(input: {
    workspacePath: string;
    sessionId?: string;
    requestId: string;
    reply: "once" | "reject";
    message?: string;
  }): Promise<void>;
  cancel(input: {
    workspacePath: string;
    sessionId: string;
    signal?: AbortSignal;
  }): Promise<void>;
  replyQuestion?(input: { workspacePath: string; requestId: string; answers: string[][]; signal?: AbortSignal }): Promise<void>;
  rejectQuestion?(input: { workspacePath: string; requestId: string; signal?: AbortSignal }): Promise<void>;
  getToolInput?(input: { workspacePath: string; sessionId: string; messageId: string; callId: string }): Promise<{ tool: string; input: Record<string, unknown> } | undefined>;
  subscribe(
    input: { workspacePath: string; sessionId: string },
    listener: (event: AgentRuntimeEvent) => void | Promise<void>,
    onListenerError?: (error: unknown) => void | Promise<void>
  ): Promise<() => Promise<void>>;
  dispose(): Promise<void>;
  acquireRun?(): () => void;
  setActiveRunCount?(count: number): void;
  getCurrentModel?(): string;
}
