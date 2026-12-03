import { passed } from "./score.ts";

export function sheetNote(score: number): string {
  return passed(score) ? "pass" : "fail";
}
