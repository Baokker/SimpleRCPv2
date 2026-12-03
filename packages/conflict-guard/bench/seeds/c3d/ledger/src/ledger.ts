export interface Entry { id: string; amount: number; at: number }

export function balance(entries: Entry[]): { amount: number; currency: string } {
  const amount = entries.reduce((sum, entry) => sum + entry.amount, 0);
  return { amount: Math.round(amount * 100) / 100, currency: "CNY" };
}

export function ordered(entries: Entry[]): Entry[] {
  return [...entries].sort((left, right) => left.at - right.at);
}
