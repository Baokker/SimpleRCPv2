// Language for conflict guard text that is produced on the server and shown to
// participants or sent to Agents. Chinese stays the default so the frozen
// experiments keep their output; the English capture sets CONFLICT_GUARD_LANG=en.
export type GuardLanguage = "zh" | "en";

export function guardLanguage(): GuardLanguage {
  return process.env.CONFLICT_GUARD_LANG === "en" ? "en" : "zh";
}

export function guardText(zh: string, en: string): string {
  return guardLanguage() === "en" ? en : zh;
}
