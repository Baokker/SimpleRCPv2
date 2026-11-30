import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { synthesizeSafeTrace } from "./trace.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const WORKDIR = path.join(ROOT, ".test-workspaces/s1-mining");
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
  autoMergeTree: string;
  tsFiles1: string[];
  tsFiles2: string[];
  lines1: number;
  lines2: number;
  symbols1: string[];
  symbols2: string[];
  overlapFiles?: string[];
  overlapSymbols?: string[];
  label: string;
  versions: Record<string, Version>;
};

const { values } = parseArgs({
  args: process.argv.slice(2).filter((item) => item !== "--"),
  options: {
    results: { type: "string", default: path.join(WORKDIR, "results") },
    out: { type: "string", default: path.join(ROOT, "packages/conflict-guard/bench/datasets/s1-safe-v1") },
    seed: { type: "string", default: "20261130" },
    "max-per-repo": { type: "string", default: "40" },
    "label-source": { type: "string", default: "frozen-s1" }
  }
});

function git(dir: string, args: string[]): string {
  try {
    return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 }).trimEnd();
  } catch {
    return "";
  }
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function readScenarios(directory: string): Scenario[] {
  const out: Scenario[] = [];
  for (const file of fs.readdirSync(directory).filter((name) => name.endsWith(".jsonl")).sort()) {
    for (const line of fs.readFileSync(path.join(directory, file), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as Scenario);
      } catch {
        // ignore torn lines
      }
    }
  }
  return out;
}

function compactEvidence(versions: Record<string, Version>) {
  return Object.fromEntries(Object.entries(versions).map(([name, version]) => [name, {
    tscOk: version.tsc.map((run) => run.ok),
    testOk: version.test.map((run) => run.ok),
    testTail: version.test.map((run) => run.tail.slice(-800)),
    tscTail: version.tsc.map((run) => run.tail.slice(-400))
  }]));
}

function main(): void {
  const seed = Number(values.seed);
  const maxPerRepo = Number(values["max-per-repo"]);
  const out = path.resolve(values.out!);
  const scenarios = readScenarios(path.resolve(values.results!))
    .filter((scenario) => scenario.label === "should-allow")
    .sort((left, right) => left.repo.localeCompare(right.repo) || left.mergeDate.localeCompare(right.mergeDate) || left.id.localeCompare(right.id));
  const seen = new Set<string>();
  const byRepo = new Map<string, Scenario[]>();
  for (const scenario of scenarios) {
    if (seen.has(scenario.id)) continue;
    seen.add(scenario.id);
    const list = byRepo.get(scenario.repo) ?? [];
    list.push(scenario);
    byRepo.set(scenario.repo, list);
  }
  const selected: Scenario[] = [];
  for (const [repo, list] of byRepo) {
    const ordered = [...list].sort((left, right) => hash(`${seed}:${left.id}`).localeCompare(hash(`${seed}:${right.id}`)));
    selected.push(...ordered.slice(0, maxPerRepo));
    void repo;
  }
  selected.sort((left, right) => left.repo.localeCompare(right.repo) || left.mergeDate.localeCompare(right.mergeDate) || left.id.localeCompare(right.id));

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "traces"), { recursive: true });
  const groups: Array<Record<string, unknown>> = [];
  const labels: Array<Record<string, unknown>> = [];
  const traces: Record<string, string> = {};
  const traceRows: Array<{ id: string; repo: string; merge: string; mergeDate: string; files: string[]; lines: number[]; symbols: number[]; overlap: number; pairs: number | null }> = [];

  for (const [index, scenario] of selected.entries()) {
    const config = REPOS[scenario.repo];
    if (!config) throw new Error(`未知仓库 ${scenario.repo}`);
    const repoDir = path.join(WORKDIR, "repos", config.dir);
    const changed = [...new Set([...scenario.tsFiles1, ...scenario.tsFiles2])].sort();
    const baseline: Record<string, string> = {};
    const left: Record<string, string> = {};
    const right: Record<string, string> = {};
    const merged: Record<string, string> = {};
    for (const file of changed) {
      baseline[file] = git(repoDir, ["show", `${scenario.base}:${file}`]);
      left[file] = git(repoDir, ["show", `${scenario.p1}:${file}`]);
      right[file] = git(repoDir, ["show", `${scenario.p2}:${file}`]);
      merged[file] = git(repoDir, ["show", `${scenario.autoMergeTree}:${file}`]);
    }
    const overlapFiles = scenario.overlapFiles ?? scenario.tsFiles1.filter((file) => scenario.tsFiles2.includes(file));
    const overlapSymbols = scenario.overlapSymbols ?? scenario.symbols1.filter((name) => scenario.symbols2.includes(name));
    const id = `s1-${String(index + 1).padStart(4, "0")}`;
    const trace = synthesizeSafeTrace(baseline, left, right, { seed: seed + index, chunkCharacters: 32, startGapMs: [0, 60_000] });
    const traceText = `${trace.map((event) => JSON.stringify(event)).join("\n")}\n`;
    const traceFile = `traces/${id}.jsonl`;
    fs.writeFileSync(path.join(out, traceFile), traceText, "utf8");
    traces[traceFile] = traceText;
    const variantId = `${id}-safe`;
    const group = {
      id,
      project: scenario.repo,
      operator: {
        id: "SAFE",
        family: "SF",
        conflictPattern: "real-merge",
        expectedTruth: "allow",
        expectedDetectability: "none",
        description: `真实合并：${scenario.subject.slice(0, 200)}`
      },
      split: "holdout",
      seed: seed + index,
      variants: {
        safe: {
          id: variantId,
          kind: "safe",
          operatorId: "SAFE",
          dependencyMode: "new-behavior",
          probes: [],
          truth: "allow",
          detectability: "none",
          baseline,
          leftOnly: left,
          rightOnly: right,
          merged,
          trace: [],
          traceFile,
          traceHash: hash(traceText)
        },
        conflict: {
          id: `${id}-conflict`,
          kind: "safe",
          operatorId: "SAFE",
          truth: "allow",
          detectability: "none",
          aliasOf: variantId,
          baseline: {},
          leftOnly: {},
          rightOnly: {},
          merged: {},
          trace: []
        }
      },
      source: {
        repo: scenario.repo,
        license: config.license,
        merge: scenario.merge,
        mergeDate: scenario.mergeDate,
        subject: scenario.subject,
        base: scenario.base,
        p1: scenario.p1,
        p2: scenario.p2,
        autoMergeTree: scenario.autoMergeTree,
        files: changed,
        tsFiles1: scenario.tsFiles1,
        tsFiles2: scenario.tsFiles2,
        lines: [scenario.lines1, scenario.lines2],
        symbols: [scenario.symbols1, scenario.symbols2],
        overlapFiles,
        overlapSymbols,
        labelSource: values["label-source"],
        evidence: compactEvidence(scenario.versions)
      }
    };
    groups.push(group);
    labels.push({
      id: variantId,
      relationGroupId: id,
      variant: "safe",
      label: "allow",
      reason: "compatible",
      detectability: "none",
      states: { baseline: [], leftOnly: [], rightOnly: [], merged: [] }
    });
    traceRows.push({
      id,
      repo: scenario.repo,
      merge: scenario.merge,
      mergeDate: scenario.mergeDate,
      files: changed,
      lines: [scenario.lines1, scenario.lines2],
      symbols: [scenario.symbols1.length, scenario.symbols2.length],
      overlap: overlapFiles.length + overlapSymbols.length,
      pairs: null
    });
  }

  const manifest = {
    version: "s1-safe-v1",
    seed,
    generatedBy: "@simplercp/conflict-guard s1-real/build-dataset",
    generationCommand: `node --experimental-strip-types scripts/s1-real/build-dataset.ts --results ${values.results} --out ${values.out} --seed ${seed} --max-per-repo ${maxPerRepo} --label-source ${values["label-source"]}`,
    codeCommit: git(ROOT, ["rev-parse", "HEAD"]),
    typing: {
      characterIntervalMs: 150,
      pauseEveryCharacters: 24,
      pauseMs: 1800,
      startGapMs: [0, 60_000],
      intervalDistribution: "四次均匀采样之和生成对数对称间隔，中位数为 150 ms",
      intervalRangeMs: [65, 350],
      thoughtPauseRangeMs: [1800, 7000],
      chunkCharacters: 32,
      schedules: ["simultaneous", "sequential", "alternating"]
    },
    projects: [...new Set(selected.map((scenario) => scenario.repo))].sort(),
    groups,
    split: { development: [], holdout: groups.map((group) => String(group.id)) }
  };
  fs.writeFileSync(path.join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(out, "labels.json"), `${JSON.stringify(labels, null, 2)}\n`);
  fs.writeFileSync(path.join(out, "excluded.json"), "[]\n");
  const dataset = { manifest, labels, excluded: [], traces };
  const compressed = gzipSync(`${JSON.stringify(dataset)}\n`);
  fs.writeFileSync(path.join(out, "dataset.json.gz"), compressed);
  fs.writeFileSync(path.join(out, "archive-sha256.json"), `${JSON.stringify({ sha256: createHash("sha256").update(compressed).digest("hex"), bytes: compressed.length, traces: Object.keys(traces).length }, null, 2)}\n`);
  fs.writeFileSync(path.join(out, "samples.json"), `${JSON.stringify(traceRows, null, 2)}\n`);
  console.log(JSON.stringify({ out, samples: selected.length, repos: manifest.projects.length, traces: Object.keys(traces).length }));
}

main();
