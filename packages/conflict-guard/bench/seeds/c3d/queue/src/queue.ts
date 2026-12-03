export interface Job { id: string; priority: number }

export function ordered(jobs: Job[]): Job[] {
  return [...jobs].sort((left, right) => left.priority - right.priority);
}

export function take(jobs: Job[], count: number = 1): Job[] {
  return ordered(jobs).slice(0, count);
}
