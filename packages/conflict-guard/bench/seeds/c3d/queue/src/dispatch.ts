import { take } from "./queue.ts";

export function dispatchNote(jobs: { id: string; priority: number }[]): string {
  return take(jobs)[0]?.id ?? "empty";
}
