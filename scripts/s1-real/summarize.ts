import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const WORKDIR = path.join(ROOT, ".test-workspaces/s1-mining");
const RESULTS = path.join(WORKDIR, "results");
const REPOS = JSON.parse(fs.readFileSync(path.join(HERE, "repos.json"), "utf8")) as Record<string, { dir: string; license: string }>;

type Run = { ok: boolean; tail: string };
type Version = { tsc: Run[]; test: Run[] };
type Scenario = {
  id: string;
  repo: string;
  license: string;
  merge: string;
  mergeDate: string;
  subject: string;
  base: string;
  p1: string;
  p2: string;
  files1: string[];
  files2: string[];
  tsFiles1: string[];
  tsFiles2: string[];
  ignored1: string[];
  ignored2: string[];
  lines1: number;
  lines2: number;
  symbols1: string[];
  symbols2: string[];
  testLabel: string;
  label: string;
  reason: string;
  detectability: string | null;
  versions: Record<string, Version>;
};

function readScenarios(): Scenario[] {
  if (!fs.existsSync(RESULTS)) return [];
  const out: Scenario[] = [];
  for (const file of fs.readdirSync(RESULTS).filter((name) => name.endsWith(".jsonl"))) {
    for (const line of fs.readFileSync(path.join(RESULTS, file), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // ignore a torn line
      }
    }
  }
  return out;
}

function firstFailure(scenario: Scenario): string {
  const version = scenario.versions.A;
  if (!version) return "";
  const run = version.tsc.find((item) => !item.ok) ?? version.test.find((item) => !item.ok);
  if (!run) return "";
  const lines = run.tail.split("\n").map((line) => line.trim()).filter(Boolean);
  const interesting = lines.find((line) => /error|fail|expected|received|assert|exception|timeout/i.test(line)) ?? lines[0] ?? "";
  return interesting.slice(0, 240);
}

function main(): void {
  const scenarios = readScenarios();
  const repos = Object.keys(REPOS);
  const perRepo = repos.map((repo) => {
    const rows = scenarios.filter((scenario) => scenario.repo === repo);
    const summaryPath = path.join(RESULTS, `${REPOS[repo].dir}.summary.json`);
    let summary: Record<string, unknown> | null = null;
    try {
      summary = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
    } catch {
      summary = null;
    }
    const reasons: Record<string, number> = {};
    for (const row of rows) {
      const key = row.label === "exclude" ? `exclude:${row.reason}` : row.label;
      reasons[key] = (reasons[key] ?? 0) + 1;
    }
    return {
      repo,
      license: REPOS[repo].license,
      mergesScanned: summary?.scan ?? null,
      scopePass: rows.length,
      shouldBlock: rows.filter((row) => row.label === "should-block").length,
      shouldAllow: rows.filter((row) => row.label === "should-allow").length,
      excluded: rows.filter((row) => row.label === "exclude").length,
      typecheck: rows.filter((row) => row.detectability === "typecheck").length,
      runtimeOnly: rows.filter((row) => row.detectability === "runtime-only").length,
      reasons
    };
  });
  const blocks = scenarios
    .filter((scenario) => scenario.label === "should-block")
    .map((scenario) => ({
      id: scenario.id,
      repo: scenario.repo,
      merge: scenario.merge,
      mergeDate: scenario.mergeDate,
      subject: scenario.subject,
      detectability: scenario.detectability,
      symbols1: scenario.symbols1,
      symbols2: scenario.symbols2,
      files1: scenario.tsFiles1,
      files2: scenario.tsFiles2,
      lines: [scenario.lines1, scenario.lines2],
      failure: firstFailure(scenario),
      testLabel: scenario.testLabel
    }));
  const allows = scenarios
    .filter((scenario) => scenario.label === "should-allow")
    .map((scenario) => ({
      id: scenario.id,
      repo: scenario.repo,
      mergeDate: scenario.mergeDate,
      subject: scenario.subject,
      symbols1: scenario.symbols1,
      symbols2: scenario.symbols2,
      files1: scenario.tsFiles1,
      files2: scenario.tsFiles2,
      lines: [scenario.lines1, scenario.lines2]
    }));
  const totals = {
    scenarios: scenarios.length,
    shouldBlock: blocks.length,
    shouldAllow: allows.length,
    excluded: scenarios.filter((scenario) => scenario.label === "exclude").length,
    typecheck: blocks.filter((block) => block.detectability === "typecheck").length,
    runtimeOnly: blocks.filter((block) => block.detectability === "runtime-only").length,
    reposWithScenarios: perRepo.filter((repo) => repo.scopePass > 0).length,
    reposWithBlock: perRepo.filter((repo) => repo.shouldBlock > 0).length
  };
  const output = { generatedAt: new Date().toISOString(), totals, perRepo, blocks, allows };
  fs.writeFileSync(path.join(WORKDIR, "summary.json"), `${JSON.stringify(output, null, 2)}\n`);

  const lines: string[] = [];
  lines.push("# S1 mining summary");
  lines.push("");
  lines.push(`- Scenarios executed: ${totals.scenarios}`);
  lines.push(`- should-block: ${totals.shouldBlock} (typecheck ${totals.typecheck}, runtime-only ${totals.runtimeOnly})`);
  lines.push(`- should-allow: ${totals.shouldAllow}`);
  lines.push(`- excluded: ${totals.excluded}`);
  lines.push("");
  lines.push("| Repository | License | Merges scanned | Scope pass | Block | Allow | Excluded | Typecheck | Runtime-only |");
  lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const row of perRepo) {
    if (row.scopePass === 0 && row.mergesScanned === null) continue;
    lines.push(`| ${row.repo} | ${row.license} | ${row.mergesScanned ?? "-"} | ${row.scopePass} | ${row.shouldBlock} | ${row.shouldAllow} | ${row.excluded} | ${row.typecheck} | ${row.runtimeOnly} |`);
  }
  lines.push("");
  lines.push("## Exclusions");
  for (const row of perRepo) {
    const entries = Object.entries(row.reasons).filter(([key]) => key.startsWith("exclude:"));
    if (entries.length === 0) continue;
    lines.push(`- ${row.repo}: ${entries.map(([key, value]) => `${key.replace("exclude:", "")}=${value}`).join(", ")}`);
  }
  lines.push("");
  lines.push("## should-block samples");
  for (const block of blocks) {
    lines.push(`- **${block.id}** (${block.mergeDate.slice(0, 10)}, ${block.detectability}) ${block.subject}`);
    lines.push(`  - P1 symbols: ${block.symbols1.join(", ") || "-"}; P2 symbols: ${block.symbols2.join(", ") || "-"}`);
    lines.push(`  - P1 files: ${block.files1.join(", ")}; P2 files: ${block.files2.join(", ")}`);
    lines.push(`  - Failure: ${block.failure}`);
  }
  fs.writeFileSync(path.join(WORKDIR, "summary.md"), `${lines.join("\n")}\n`);
  console.log(JSON.stringify(totals, null, 2));
}

main();
