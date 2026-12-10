import type { AgentRun, AgentRuntimeStatus } from "./types";

export const agentRuntimeLabels: Record<AgentRuntimeStatus["state"], string> = {
  ready: "已就绪", disabled: "已停用", unavailable: "不可用"
};

export const agentRunLabels: Record<AgentRun["status"], string> = {
  queued: "排队中", running: "运行中", completed: "已完成", cancelled: "已取消", failed: "失败", blocked_by_guard: "被管控拦截"
};

export function formatTime(timestamp: string, includeSeconds = false): string {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {})
  }).format(new Date(timestamp));
}
