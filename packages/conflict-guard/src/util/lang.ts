// Language for conflict guard text that reaches participants. Chinese stays the
// default so frozen experiments keep their output; the English capture sets
// CONFLICT_GUARD_LANG=en. This only selects display text, never a decision.
export type GuardLanguage = "zh" | "en";

export function guardLanguage(): GuardLanguage {
  return process.env.CONFLICT_GUARD_LANG === "en" ? "en" : "zh";
}

export function guardText(zh: string, en: string): string {
  return guardLanguage() === "en" ? en : zh;
}
