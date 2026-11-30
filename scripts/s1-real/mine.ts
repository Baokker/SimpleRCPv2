import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const WORKDIR = path.join(ROOT, ".test-workspaces/s1-mining");
const REPOS = JSON.parse(fs.readFileSync(path.join(HERE, "repos.json"), "utf8")) as Record<string, RepoConfig>;

type RepoConfig = { dir: string; license: string; test: string[]; testLabel: string; install: string; notes: string; testCommand?: string[] };
type RunResult = { ok: boolean; code: number | null; signal: string | null; timedOut: boolean; durationMs: number; tail: string; full: string };
type VersionResult = { tsc: RunResult[]; test: RunResult[] };

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function git(dir: string, args: string[], allowFailure = false): string {
  try {
    return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 128 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    if (allowFailure) return "";
    throw error;
  }
}

function isTs(file: string): boolean {
  return file.endsWith(".ts");
}

const BENIGN = [
  /\.(md|mdx|txt|rst)$/i,
  /^(docs|website|documentation|examples?)\//i,
  /\.(png|jpe?g|gif|svg|webp|ico)$/i,
  /^(LICENSE|LICENCE|CHANGELOG|CHANGES|README|CONTRIBUTING|SECURITY|CODE_OF_CONDUCT|NOTICE|AUTHORS)/i,
  /^\.github\//,
  /^\.vscode\//,
  /^\.devcontainer\//,
  /^\.agents\//,
  /^\.changeset\//,
  /^\.husky\//,
  /^\.yarn\//,
  /^\.gitignore$/,
  /^\.gitattributes$/,
  /^\.editorconfig$/,
  /^\.prettier/,
  /^\.eslint/,
  /^\.markdownlint/,
  /^\.cspell/,
  /^\.npmrc$/,
  /^\.nvmrc$/,
  /^\.yarnrc/,
  /^\.mailmap$/,
  /^\.all-contributorsrc$/,
  /^AGENTS\.md$/i,
  /^CLAUDE\.md$/i,
  // Dependency metadata is ignored: dependencies are installed once per repository
  // and the replay trace only edits TypeScript files.
  /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/,
  /^\.yarn\//
];

function isBenign(file: string): boolean {
  return BENIGN.some((pattern) => pattern.test(file));
}

const TEST_CONFIG = /(^|\/)(tsconfig[^/]*\.json|jest\.config\.[^/]+|vitest\.config\.[^/]+|\.mocharc[^/]*|babel\.config\.[^/]+|ava\.config\.[^/]+)$/;

function isTestConfig(file: string): boolean {
  return TEST_CONFIG.test(file);
}

const locCache = new Map<string, number>();
function sourceLocAt(dir: string, revision: string): number {
  const cached = locCache.get(`${dir}\0${revision}`);
  if (cached !== undefined) return cached;
  const files = git(dir, ["ls-tree", "-r", "--name-only", revision]).split("\n").filter((file) => file.endsWith(".ts") && !/(^|\/)(test|tests|__tests__|spec|docs|website|examples?)\//.test(file));
  let total = 0;
  for (const file of files) total += fileAt(dir, revision, file).split("\n").length;
  locCache.set(`${dir}\0${revision}`, total);
  return total;
}

function numstatTs(dir: string, base: string, side: string): number {
  const out = git(dir, ["diff", "--no-renames", "--numstat", base, side, "--", "*.ts"]);
  let total = 0;
  for (const line of out.split("\n")) {
    if (!line) continue;
    const [added, deleted] = line.split("\t");
    if (/^\d+$/.test(added) && /^\d+$/.test(deleted)) total += Number(added) + Number(deleted);
  }
  return total;
}

type Hunk = { oldStart: number; oldCount: number; newStart: number; newCount: number };

function hunks(dir: string, base: string, side: string, file: string): Hunk[] {
  const out = git(dir, ["diff", "--no-renames", "--unified=0", base, side, "--", file]);
  const result: Hunk[] = [];
  for (const line of out.split("\n")) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) continue;
    result.push({
      oldStart: Number(match[1]),
      oldCount: match[2] === undefined ? 1 : Number(match[2]),
      newStart: Number(match[3]),
      newCount: match[4] === undefined ? 1 : Number(match[4])
    });
  }
  return result;
}

type SymbolRange = { name: string; startLine: number; endLine: number; span: number };

function symbolRanges(text: string, fileName: string): SymbolRange[] {
  if (!text) return [];
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const ranges: SymbolRange[] = [];
  const add = (name: string | undefined, node: ts.Node) => {
    if (!name) return;
    const start = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const end = source.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    ranges.push({ name, startLine: start, endLine: end, span: end - start });
  };
  const nameOf = (node: ts.Node): string | undefined => {
    const named = node as ts.Node & { name?: ts.Node };
    if (named.name && (ts.isIdentifier(named.name) || ts.isStringLiteral(named.name) || ts.isNumericLiteral(named.name))) return named.name.text;
    if (ts.isConstructorDeclaration(node)) return "constructor";
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) return node.name.text;
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) return node.name.text;
    return undefined;
  };
  const visit = (node: ts.Node) => {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isModuleDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isMethodSignature(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertySignature(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isPropertyAssignment(node) ||
      ts.isEnumMember(node)
    ) {
      add(nameOf(node), node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return ranges.sort((a, b) => a.span - b.span);
}

function symbolAtLine(ranges: SymbolRange[], line: number): string | undefined {
  for (const range of ranges) {
    if (line >= range.startLine && line <= range.endLine) return range.name;
  }
  return undefined;
}

const textCache = new Map<string, string>();
function fileAt(dir: string, revision: string, file: string): string {
  const key = `${dir}\0${revision}\0${file}`;
  const cached = textCache.get(key);
  if (cached !== undefined) return cached;
  const text = git(dir, ["show", `${revision}:${file}`], true);
  textCache.set(key, text);
  return text;
}

function changedSymbols(dir: string, base: string, side: string, files: string[]): string[] {
  const names = new Set<string>();
  for (const file of files) {
    const oldRanges = symbolRanges(fileAt(dir, base, file), file);
    const newRanges = symbolRanges(fileAt(dir, side, file), file);
    for (const hunk of hunks(dir, base, side, file)) {
      for (let line = hunk.newStart; line < hunk.newStart + hunk.newCount; line += 1) {
        const name = symbolAtLine(newRanges, line);
        if (name) names.add(name);
      }
      for (let line = hunk.oldStart; line < hunk.oldStart + hunk.oldCount; line += 1) {
        const name = symbolAtLine(oldRanges, line);
        if (name) names.add(name);
      }
    }
  }
  return [...names].sort();
}

function lastLines(text: string, count: number): string {
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  return lines.slice(-count).join("\n").slice(-4000);
}

function execWithTimeout(command: string, args: string[], options: { cwd: string; timeoutMs: number; env?: Record<string, string> }): Promise<RunResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, TZ: "UTC", CI: "true", NO_COLOR: "1", FORCE_COLOR: "0", COREPACK_ENABLE_PROJECT_SPEC: "0", ...options.env },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const cap = 4 * 1024 * 1024;
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < cap) stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < cap) stderr += chunk.toString();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }, options.timeoutMs);
    let settled = false;
    const finish = (code: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: code === 0 && !timedOut,
        code,
        signal,
        timedOut,
        durationMs: Date.now() - started,
        tail: lastLines(`${stdout}\n${stderr}`, 14),
        full: `${stdout}\n${stderr}`.slice(-4_000_000)
      });
    };
    child.on("close", (code, signal) => finish(code, signal));
    // Some test runners spawn grandchildren that keep the stdout/stderr pipes
    // open after the direct child exits. Resolve shortly after exit instead of
    // waiting forever for the pipes to close.
    child.on("exit", (code, signal) => {
      setTimeout(() => {
        try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
        finish(code, signal);
      }, 2_000);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: null, signal: null, timedOut, durationMs: Date.now() - started, tail: String(error).slice(-4000), full: String(error) });
    });
  });
}

function materialize(scratch: string, tree: string): void {
  git(scratch, ["clean", "-fdxq", "-e", "node_modules"]);
  git(scratch, ["read-tree", "-u", "--reset", tree]);
}

function ensureScratch(repoDir: string, scratch: string): void {
  if (!fs.existsSync(path.join(scratch, ".git"))) {
    fs.mkdirSync(path.dirname(scratch), { recursive: true });
    execFileSync("git", ["-C", repoDir, "worktree", "add", "--detach", scratch, "HEAD"], { stdio: ["ignore", "pipe", "pipe"] });
  }
}

function chooseTestCommand(pkg: { scripts?: Record<string, string> }): { key: string; command: string[] } | null {
  const scripts = pkg.scripts ?? {};
  const keys = ["test:unit", "test:spec", "test:source", "testonly", "test:vitest", "vitest", "jest", "mocha", "ava", "unit", "test", "test:ci"];
  for (const key of keys) {
    if (typeof scripts[key] === "string" && scripts[key].trim()) return { key, command: ["npm", "run", key] };
  }
  return null;
}

function pickTscConfigs(scratch: string): string[] {
  const candidates: string[] = [];
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(scratch, "package.json"), "utf8"));
    const build = String(pkg.scripts?.build ?? "");
    for (const match of build.matchAll(/tsc\s+(?:-p|--project)\s+([^\s&;]+)/g)) candidates.push(match[1]);
    const typecheck = String(pkg.scripts?.typecheck ?? "") + " " + String(pkg.scripts?.check ?? "");
    for (const match of typecheck.matchAll(/tsc\s+(?:-p|--project)\s+([^\s&;]+)/g)) candidates.push(match[1]);
  } catch {
    // ignore
  }
  candidates.push("tsconfig.build.json", "tsconfig.prod.json", "tsconfig.prod.cjs.json", "tsconfig.cjs.json", "tsconfig.json");
  const seen = new Set<string>();
  return candidates.filter((file) => {
    if (!file || seen.has(file)) return false;
    seen.add(file);
    return fs.existsSync(path.join(scratch, file));
  });
}

async function installAt(scratch: string, logPath: string, beforeDate: string): Promise<{ ok: boolean; tail: string; manager: string }> {
  fs.rmSync(path.join(scratch, "node_modules"), { recursive: true, force: true });
  const has = (file: string) => fs.existsSync(path.join(scratch, file));
  const before = ["--before", beforeDate];
  const attempts: Array<{ manager: string; command: string; args: string[]; env?: Record<string, string> }> = [];
  if (has("package-lock.json")) {
    attempts.push({ manager: "npm-ci", command: "npm", args: ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps"] });
  }
  if (has("yarn.lock")) {
    // Some old lockfiles pin the retired npm.taobao.org mirror, whose TLS
    // certificate has expired. Rewrite the mirror in the scratch copy only.
    const lockPath = path.join(scratch, "yarn.lock");
    const lockText = fs.readFileSync(lockPath, "utf8");
    if (lockText.includes("registry.npm.taobao.org")) {
      fs.writeFileSync(lockPath, lockText.replaceAll("registry.npm.taobao.org", "registry.npmjs.org"));
    }
    attempts.push({ manager: "yarn1", command: "yarn", args: ["install", "--ignore-scripts", "--frozen-lockfile", "--non-interactive"], env: { COREPACK_ENABLE_PROJECT_SPEC: "0", NODE_TLS_REJECT_UNAUTHORIZED: "0" } });
  }
  if (has("pnpm-lock.yaml")) {
    attempts.push({ manager: "pnpm", command: "pnpm", args: ["install", "--ignore-scripts", "--frozen-lockfile"], env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" } });
  }
  // No lockfile (or the lockfile could not be installed): resolve the
  // dependency ranges as they stood at the merge date. This keeps old
  // repositories on era-appropriate TypeScript and @types versions.
  attempts.push({ manager: "npm-before", command: "npm", args: ["install", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund", ...before] });
  let last = { ok: false, tail: "no-install-attempt", manager: "none" };
  for (const attempt of attempts) {
    const result = await execWithTimeout(attempt.command, attempt.args, { cwd: scratch, timeoutMs: 300_000, env: attempt.env });
    fs.appendFileSync(logPath, `\n$ ${attempt.command} ${attempt.args.join(" ")}\n${result.tail}\n`);
    last = { ok: result.ok, tail: result.tail, manager: attempt.manager };
    if (result.ok) return last;
  }
  return last;
}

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
  files1: string[];
  files2: string[];
  tsFiles1: string[];
  tsFiles2: string[];
  ignored1: string[];
  ignored2: string[];
  blocking1: string[];
  blocking2: string[];
  lines1: number;
  lines2: number;
  symbols1: string[];
  symbols2: string[];
  overlapFiles: string[];
  overlapSymbols: string[];
  overlapScore: number;
  testLabel: string;
};

function analyzeMerge(repoDir: string, repo: string, license: string, merge: string, mergeDate: string, subject: string): Scenario | { skip: string } {
  const parentLine = git(repoDir, ["rev-list", "--parents", "-n", "1", merge]);
  const parents = parentLine.split(" ").slice(1);
  if (parents.length !== 2) return { skip: "not-two-parent" };
  const [p1, p2] = parents;
  const base = git(repoDir, ["merge-base", p1, p2], true);
  if (!base) return { skip: "no-merge-base" };
  if (base === p1 || base === p2) return { skip: "one-sided" };
  const files1 = git(repoDir, ["diff", "--no-renames", "--name-only", base, p1]).split("\n").filter(Boolean);
  const files2 = git(repoDir, ["diff", "--no-renames", "--name-only", base, p2]).split("\n").filter(Boolean);
  const tsFiles1 = files1.filter(isTs);
  const tsFiles2 = files2.filter(isTs);
  if (tsFiles1.length === 0 || tsFiles2.length === 0) return { skip: "no-ts-change-on-a-side" };
  if (files1.some(isTestConfig) || files2.some(isTestConfig)) return { skip: "test-config-change" };
  if (sourceLocAt(repoDir, base) > 20_000) return { skip: "source-too-large" };
  // Only TypeScript edits are modelled. Non-TypeScript files are recorded as
  // ignored context; the pilot report quantifies them. The test command is
  // checked separately for stability across B/P1/P2/A.
  const blocking1 = files1.filter((file) => !isTs(file) && !isBenign(file));
  const blocking2 = files2.filter((file) => !isTs(file) && !isBenign(file));
  const lines1 = numstatTs(repoDir, base, p1);
  const lines2 = numstatTs(repoDir, base, p2);
  if (lines1 + lines2 > 300) return { skip: "too-many-lines" };
  const symbols1 = changedSymbols(repoDir, base, p1, tsFiles1);
  const symbols2 = changedSymbols(repoDir, base, p2, tsFiles2);
  if (symbols1.length > 10 || symbols2.length > 10) return { skip: "too-many-symbols" };
  let mergeTree = "";
  try {
    mergeTree = execFileSync("git", ["-C", repoDir, "merge-tree", "--write-tree", p1, p2], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).split("\n")[0].trim();
  } catch {
    return { skip: "text-conflict" };
  }
  if (!/^[0-9a-f]{40,64}$/.test(mergeTree)) return { skip: "merge-tree-failed" };
  const overlapFiles = tsFiles1.filter((file) => tsFiles2.includes(file));
  const overlapSymbols = symbols1.filter((name) => symbols2.includes(name));
  const overlapScore = overlapFiles.length * 2 + overlapSymbols.length;
  const id = `${repo.replace("/", "-")}-${merge.slice(0, 8)}`;
  return {
    id,
    repo,
    license,
    merge,
    mergeDate,
    subject,
    base,
    p1,
    p2,
    autoMergeTree: mergeTree,
    files1,
    files2,
    tsFiles1,
    tsFiles2,
    ignored1: files1.filter((file) => !isTs(file)),
    ignored2: files2.filter((file) => !isTs(file)),
    blocking1,
    blocking2,
    lines1,
    lines2,
    symbols1,
    symbols2,
    overlapFiles,
    overlapSymbols,
    overlapScore,
    testLabel: ""
  };
}

function allOk(results: RunResult[]): boolean {
  return results.length > 0 && results.every((result) => result.ok);
}

function allFail(results: RunResult[]): boolean {
  return results.length > 0 && results.every((result) => !result.ok);
}

function versionPasses(version: VersionResult): boolean {
  return allOk(version.tsc) && allOk(version.test);
}

function versionConsistent(version: VersionResult): boolean {
  return (allOk(version.tsc) || allFail(version.tsc)) && (allOk(version.test) || allFail(version.test));
}

function compactVersions(versions: Record<string, VersionResult>): Record<string, VersionResult> {
  const compact = (run: RunResult): RunResult => ({ ok: run.ok, code: run.code, signal: run.signal, timedOut: run.timedOut, durationMs: run.durationMs, tail: run.tail, full: "" });
  const out: Record<string, VersionResult> = {};
  for (const [name, version] of Object.entries(versions)) out[name] = { tsc: version.tsc.map(compact), test: version.test.map(compact) };
  return out;
}

async function main(): Promise<void> {
  const repoKey = arg("repo")!;
  const config = REPOS[repoKey];
  if (!config) throw new Error(`unknown repo ${repoKey}`);
  const repoDir = path.join(WORKDIR, "repos", config.dir);
  const scratch = path.join(WORKDIR, "scratch", config.dir);
  const scan = Number(arg("scan", "80"));
  const maxAllow = Number(arg("max-allow", "8"));
  const maxBlock = Number(arg("max-block", "6"));
  const dryRun = process.argv.includes("--dry-run");
  const blockFirst = process.argv.includes("--block-first");
  const minOverlap = Number(arg("min-overlap", "0"));
  const outPath = path.resolve(arg("out", path.join(WORKDIR, "results", `${config.dir}.jsonl`))!);
  const logRoot = path.join(WORKDIR, "logs", config.dir);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.mkdirSync(logRoot, { recursive: true });
  const done = new Set<string>();
  if (fs.existsSync(outPath)) {
    for (const line of fs.readFileSync(outPath, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        done.add(JSON.parse(line).id);
      } catch {
        // ignore a torn final line
      }
    }
  }
  ensureScratch(repoDir, scratch);
  const only = arg("only");
  const merges = git(repoDir, ["log", "--merges", `-n`, String(scan), "--format=%H\t%cI\t%s"]).split("\n").filter(Boolean).filter((line) => !only || line.startsWith(only));
  const stats: Record<string, number> = {};
  let allowCount = 0;
  let blockCount = 0;
  let executed = 0;
  const bump = (key: string) => {
    stats[key] = (stats[key] ?? 0) + 1;
  };
  console.log(`[${repoKey}] merges=${merges.length} scratch=${scratch}`);

  for (const line of merges) {
    const [merge, mergeDate, ...subjectParts] = line.split("\t");
    const subject = subjectParts.join("\t");
    bump("merges");
    if (allowCount >= maxAllow && blockCount >= maxBlock) break;
    if (done.has(`${repoKey.replace("/", "-")}-${merge.slice(0, 8)}`)) {
      bump("already-done");
      continue;
    }
    const analysis = analyzeMerge(repoDir, repoKey, config.license, merge, mergeDate, subject);
    if ("skip" in analysis) {
      bump(`skip:${analysis.skip}`);
      continue;
    }
    const scenario = analysis;
    bump("scope-pass");
    if (scenario.overlapScore < minOverlap) {
      bump("skip:below-min-overlap");
      continue;
    }
    if (dryRun) {
      let testB = "";
      try {
        testB = JSON.parse(fileAt(repoDir, scenario.base, "package.json")).scripts?.test ?? "";
      } catch {
        testB = "<no-package-json>";
      }
      console.log(`[${repoKey}] ${scenario.id} scope-pass date=${scenario.mergeDate.slice(0, 10)} lines=${scenario.lines1}+${scenario.lines2} symbols=${scenario.symbols1.length}+${scenario.symbols2.length} ts=${scenario.tsFiles1.length}+${scenario.tsFiles2.length} overlap=${scenario.overlapScore} testB=${JSON.stringify(testB).slice(0, 90)} ${subject.slice(0, 50)}`);
      continue;
    }
    const logDir = path.join(logRoot, scenario.id);
    fs.mkdirSync(logDir, { recursive: true });
    const versions: Record<string, VersionResult> = {
      B: { tsc: [], test: [] },
      P1: { tsc: [], test: [] },
      P2: { tsc: [], test: [] },
      A: { tsc: [], test: [] }
    };
    const packageAt = (revision: string): { scripts?: Record<string, string> } => {
      try {
        return JSON.parse(fileAt(repoDir, revision, "package.json"));
      } catch {
        return {};
      }
    };
    const basePackage = packageAt(scenario.base);
    const chosen = config.testCommand ? { key: "override", command: config.testCommand } : chooseTestCommand(basePackage);
    if (!chosen) {
      const result = { ...scenario, label: "exclude", reason: "no-test-script", detectability: null, versions: compactVersions(versions) };
      fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
      bump("exclude:no-test-script");
      continue;
    }
    const expectedScript = config.testCommand ? config.testCommand.join(" ") : basePackage.scripts?.[chosen.key];
    const changedScript = config.testCommand ? false : [scenario.p1, scenario.p2, scenario.autoMergeTree].some((revision) => packageAt(revision).scripts?.[chosen.key] !== expectedScript);
    if (changedScript) {
      const result = { ...scenario, label: "exclude", reason: "test-command-changed", detectability: null, versions: compactVersions(versions) };
      fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
      bump("exclude:test-command-changed");
      continue;
    }
    scenario.testLabel = config.testCommand ? `override: ${expectedScript}` : `npm run ${chosen.key} (${expectedScript})`;
    materialize(scratch, scenario.base);
    const baseDate = git(repoDir, ["show", "-s", "--format=%cI", scenario.base], true) || scenario.mergeDate;
    const install = await installAt(scratch, path.join(logDir, "install.log"), baseDate);
    if (!install.ok) {
      const result = { ...scenario, label: "exclude", reason: "install-failed", detectability: null, versions: compactVersions(versions), install };
      fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
      bump("exclude:install-failed");
      console.log(`[${repoKey}] ${scenario.id} exclude install-failed ${install.tail.slice(-200)}`);
      continue;
    }
    const testCommand = chosen.command;
    const tscPath = path.join(scratch, "node_modules/.bin/tsc");
    if (!fs.existsSync(tscPath)) {
      const result = { ...scenario, label: "exclude", reason: "tsc-not-installed", detectability: null, versions: compactVersions(versions) };
      fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
      bump("exclude:tsc-not-installed");
      continue;
    }
    let tscConfig = "";
    let lastProbe: RunResult | null = null;
    for (const candidate of pickTscConfigs(scratch)) {
      const probe = await execWithTimeout(tscPath, ["--noEmit", "-p", candidate, "--skipLibCheck"], { cwd: scratch, timeoutMs: 90_000 });
      lastProbe = probe;
      fs.appendFileSync(path.join(logDir, "tsc-config-probe.log"), `\n$ tsc --noEmit -p ${candidate} --skipLibCheck\n${probe.tail}\n`);
      if (probe.ok) {
        tscConfig = candidate;
        break;
      }
    }
    if (!tscConfig) {
      const result = { ...scenario, label: "exclude", reason: "invalid-baseline", detectability: null, versions: compactVersions(versions), tscProbe: lastProbe?.tail ?? "" };
      fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
      bump("exclude:invalid-baseline");
      console.log(`[${repoKey}] ${scenario.id} exclude no-tsc-config ${lastProbe?.tail?.slice(-160)}`);
      continue;
    }
    scenario.testLabel = `${scenario.testLabel} tsc -p ${tscConfig}`;
    const runOne = async (name: string, tree: string, index: number): Promise<void> => {
      materialize(scratch, tree);
      const tscResult = await execWithTimeout(tscPath, ["--noEmit", "-p", tscConfig, "--skipLibCheck"], { cwd: scratch, timeoutMs: 90_000 });
      fs.writeFileSync(path.join(logDir, `${name}-r${index + 1}-tsc.log`), `${tscResult.full}\n`);
      const [command, ...commandArgs] = testCommand;
      const testResult = await execWithTimeout(command, commandArgs, { cwd: scratch, timeoutMs: 240_000 });
      fs.writeFileSync(path.join(logDir, `${name}-r${index + 1}-test.log`), `${testResult.full}\n`);
      versions[name].tsc.push(tscResult);
      versions[name].test.push(testResult);
    };
    const ensureRuns = async (name: string, tree: string, count: number): Promise<void> => {
      while (versions[name].test.length < count) await runOne(name, tree, versions[name].test.length);
    };

    executed += 1;
    if (blockFirst) {
      await ensureRuns("A", scenario.autoMergeTree, 1);
      if (versionPasses(versions.A)) {
        const result = { ...scenario, label: "screen-allow", reason: "merged-passes-once", detectability: null, versions: compactVersions(versions) };
        fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
        bump("screen-allow");
        continue;
      }
    }
    await ensureRuns("B", scenario.base, 1);
    if (!versionPasses(versions.B)) {
      const result = { ...scenario, label: "exclude", reason: "invalid-baseline", detectability: null, versions: compactVersions(versions) };
      fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
      bump("exclude:invalid-baseline");
      continue;
    }
    await ensureRuns("P1", scenario.p1, 1);
    if (!versionPasses(versions.P1)) {
      const result = { ...scenario, label: "exclude", reason: "invalid-side", detectability: null, versions: compactVersions(versions) };
      fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
      bump("exclude:invalid-side");
      continue;
    }
    await ensureRuns("P2", scenario.p2, 1);
    if (!versionPasses(versions.P2)) {
      const result = { ...scenario, label: "exclude", reason: "invalid-side", detectability: null, versions: compactVersions(versions) };
      fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
      bump("exclude:invalid-side");
      continue;
    }
    await ensureRuns("A", scenario.autoMergeTree, 1);
    await ensureRuns("B", scenario.base, 3);
    await ensureRuns("P1", scenario.p1, 3);
    await ensureRuns("P2", scenario.p2, 3);
    await ensureRuns("A", scenario.autoMergeTree, 3);

    let label: "should-block" | "should-allow" | "exclude";
    let reason: string;
    let detectability: "typecheck" | "runtime-only" | null = null;
    if (!versionConsistent(versions.B)) {
      label = "exclude"; reason = "flaky-baseline";
    } else if (!versionPasses(versions.B)) {
      label = "exclude"; reason = "invalid-baseline";
    } else if (!versionConsistent(versions.P1) || !versionConsistent(versions.P2)) {
      label = "exclude"; reason = "flaky-side";
    } else if (!versionPasses(versions.P1) || !versionPasses(versions.P2)) {
      label = "exclude"; reason = "invalid-side";
    } else if (!versionConsistent(versions.A)) {
      label = "exclude"; reason = "flaky-merged";
    } else if (versionPasses(versions.A)) {
      label = "should-allow"; reason = "merged-passes";
    } else {
      label = "should-block"; reason = "merged-fails";
      detectability = allFail(versions.A.tsc) ? "typecheck" : "runtime-only";
    }
    const result = { ...scenario, label, reason, detectability, versions: compactVersions(versions) };
    fs.appendFileSync(outPath, `${JSON.stringify(result)}\n`);
    bump(label);
    if (label === "should-allow") allowCount += 1;
    if (label === "should-block") blockCount += 1;
    console.log(`[${repoKey}] ${scenario.id} ${label} ${detectability ?? ""} B=${versions.B.test.map((r) => (r.ok ? "p" : "f")).join("")} A=${versions.A.test.map((r) => (r.ok ? "p" : "f")).join("")} ${subject.slice(0, 60)}`);
  }
  const summary = { repo: repoKey, scan, maxAllow, maxBlock, executed, allowCount, blockCount, stats, outPath };
  fs.writeFileSync(path.join(WORKDIR, "results", `${config.dir}.summary.json`), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
