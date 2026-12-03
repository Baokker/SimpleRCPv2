import { balance, ordered } from "./ledger.ts";

export function statementNote(entries: { id: string; amount: number; at: number }[]): string {
  return ordered(entries)[0]?.id ?? "empty";
}

export function totalNote(entries: { id: string; amount: number; at: number }[]): string {
  return `${balance(entries).amount} ${balance(entries).currency}`;
}
