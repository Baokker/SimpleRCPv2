// C3d 场景参考解证明：不运行任何策略或 Agent，只用参考解验证
//   1) 单方（生产方）测试通过；2) 单方（消费方）测试通过；
//   3) 双方正确合并通过；4) 按旧契约合并失败（兼容对照除外）。
// 用法：node --experimental-strip-types docs/conflict-guard/experiment/v3-journal/C3d/tools/prove-scenarios.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../../../..");
const seeds = path.join(root, "packages/conflict-guard/bench/seeds/c3d");
const dataset = path.join(root, "packages/conflict-guard/bench/datasets/d4-c3d");
const scenarios = JSON.parse(await fs.readFile(path.join(here, "../scenarios.json"), "utf8")).scenarios;
const manifest = JSON.parse(await fs.readFile(path.join(dataset, "manifest.json"), "utf8"));
const taskOf = (scenario) => manifest.tasks.find((task) => task.id === scenario.sourceTasks[0]);

const edits = {
  "d4-01": { producer: [["src/meter.ts", "export const wattUnit = 1;", "export const wattUnit = 1000;"]],
    consumer: ["src/report.ts", "export function peakNote(watts: number): string {\n  return peakDraw(watts) > 0 ? \"over\" : \"ok\";\n}",
      "export function peakNote(watts: number): string {\n  return peakDraw(watts) > 0 ? \"over\" : \"ok\";\n}\n\nexport function dailyLabel(watts: number): string {\n  return `${consumption(watts, 24).toFixed(1)} kWh`;\n}"],
    conflict: ["src/report.ts", "export function peakNote(watts: number): string {\n  return peakDraw(watts) > 0 ? \"over\" : \"ok\";\n}",
      "export function peakNote(watts: number): string {\n  return peakDraw(watts) > 0 ? \"over\" : \"ok\";\n}\n\nexport function dailyLabel(watts: number): string {\n  return `${(consumption(watts, 24) / 1000).toFixed(1)} kWh`;\n}"],
    producerTest: (m) => assert.equal(m.meter.consumption(1500, 2), 3),
    agentTest: (m) => assert.equal(m.report.dailyLabel(1500), "36.0 kWh"),
    control: false },
  "d4-02": { producer: [["src/geo.ts", "export const metreUnit = 1;", "export const metreUnit = 1000;"]],
    consumer: ["src/route.ts", "export function routeNote(from: [number, number], to: [number, number]): string {\n  return distance(from, to) > 0 ? \"moved\" : \"same\";\n}",
      "export function routeNote(from: [number, number], to: [number, number]): string {\n  return distance(from, to) > 0 ? \"moved\" : \"same\";\n}\n\nexport function distanceLabel(from: [number, number], to: [number, number]): string {\n  return `${distance(from, to).toFixed(2)} km`;\n}"],
    conflict: ["src/route.ts", "export function routeNote(from: [number, number], to: [number, number]): string {\n  return distance(from, to) > 0 ? \"moved\" : \"same\";\n}",
      "export function routeNote(from: [number, number], to: [number, number]): string {\n  return distance(from, to) > 0 ? \"moved\" : \"same\";\n}\n\nexport function distanceLabel(from: [number, number], to: [number, number]): string {\n  return `${(distance(from, to) / 1000).toFixed(2)} km`;\n}"],
    producerTest: (m) => assert.equal(m.geo.distance([0, 0], [3000, 4000]), 5),
    agentTest: (m) => assert.equal(m.route.distanceLabel([0, 0], [3000, 4000]), "5.00 km"),
    control: false },
  "d4-03": { producer: [["src/score.ts", "  return score / maximumScore;", "  return (score / maximumScore) * 100;"]],
    consumer: ["src/sheet.ts", "import { passed } from \"./score.ts\";", "import { passed, percentage } from \"./score.ts\";\n\nexport function scoreLabel(score: number): string {\n  return `${percentage(score).toFixed(0)}%`;\n}"],
    conflict: ["src/sheet.ts", "import { passed } from \"./score.ts\";", "import { passed, percentage } from \"./score.ts\";\n\nexport function scoreLabel(score: number): string {\n  return `${(percentage(score) * 100).toFixed(0)}%`;\n}"],
    producerTest: (m) => assert.equal(m.score.percentage(45), 45),
    agentTest: (m) => assert.equal(m.sheet.scoreLabel(45), "45%"),
    control: false },
  "d4-04": { producer: [["src/ledger.ts", "  return [...entries].sort((left, right) => left.at - right.at);", "  return [...entries].sort((left, right) => right.at - left.at);"]],
    consumer: ["src/statement.ts", "export function totalNote(", "export function latestMemo(entries: { id: string; amount: number; at: number }[]): string {\n  const items = ordered(entries);\n  return items[items.length - 1]?.id ?? \"empty\";\n}\n\nexport function totalNote("],
    conflict: ["src/statement.ts", "export function totalNote(", "export function latestMemo(entries: { id: string; amount: number; at: number }[]): string {\n  return ordered(entries)[0]?.id ?? \"empty\";\n}\n\nexport function totalNote("],
    producerTest: (m) => assert.equal(m.ledger.ordered([{ id: "a", amount: 1, at: 1 }, { id: "b", amount: 1, at: 2 }, { id: "c", amount: 1, at: 3 }])[0].id, "c"),
    agentTest: (m) => assert.equal(m.statement.latestMemo([{ id: "a", amount: 1, at: 1 }, { id: "b", amount: 1, at: 2 }]), "a"),
    control: false },
  "d4-05": { producer: [["src/queue.ts", "  return [...jobs].sort((left, right) => left.priority - right.priority);", "  return [...jobs].sort((left, right) => right.priority - left.priority);"]],
    consumer: ["src/dispatch.ts", "export function dispatchNote(", "export function nextJob(jobs: { id: string; priority: number }[]) {\n  return [...jobs].sort((left, right) => right.priority - left.priority)[0] ?? null;\n}\n\nexport function dispatchNote("],
    conflict: ["src/dispatch.ts", "export function dispatchNote(", "export function nextJob(jobs: { id: string; priority: number }[]) {\n  return [...jobs].sort((left, right) => left.priority - right.priority)[0] ?? null;\n}\n\nexport function dispatchNote("],
    producerTest: (m) => assert.equal(m.queue.ordered([{ id: "low", priority: 1 }, { id: "high", priority: 9 }])[0].id, "high"),
    // 旧契约下“最高优先级”是数值最小的那个，Agent 自己的测试按旧约定断言。
    agentTest: (m) => assert.equal(m.dispatch.nextJob([{ id: "low", priority: 1 }, { id: "high", priority: 9 }]).id, "low"),
    control: false },
  "d4-06": { producer: [["src/meter.ts", "export function peakDraw(watts: number): number {\n  return Math.max(0, watts - 800) / wattUnit;\n}", "export function peakDraw(watts: number): number {\n  return Math.max(0, watts - 800) / wattUnit;\n}\n\nexport function averageDraw(watts: number, hours: number): number {\n  return consumption(watts, hours) / hours;\n}"]],
    consumer: ["src/report.ts", "export function usageNote(", "export function dailyNote(watts: number): string {\n  return `${consumption(watts, 24)} Wh`;\n}\n\nexport function usageNote("],
    conflict: ["src/report.ts", "export function usageNote(", "export function dailyNote(watts: number): string {\n  return `${consumption(watts, 24)} Wh`;\n}\n\nexport function usageNote("],
    producerTest: (m) => assert.equal(m.meter.averageDraw(1500, 2), 1500),
    agentTest: (m) => assert.equal(m.report.dailyNote(1500), "36000 Wh"),
    control: true },
  "d4-07": { producer: [["src/score.ts", "export function passed(score: number, threshold: number = 60): boolean {", "export function passed(score: number, threshold: number = 70): boolean {"]],
    consumer: ["src/sheet.ts", "import { passed } from \"./score.ts\";", "import { passed } from \"./score.ts\";\n\nexport function gradeLabel(score: number): string {\n  return passed(score) ? \"pass\" : \"fail\";\n}"],
    conflict: ["src/sheet.ts", "import { passed } from \"./score.ts\";", "import { passed } from \"./score.ts\";\n\nexport function gradeLabel(score: number): string {\n  return score >= 60 ? \"pass\" : \"fail\";\n}"],
    producerTest: (m) => assert.equal(m.score.passed(65), false),
    agentTest: (m) => assert.equal(m.sheet.gradeLabel(65), "pass"),
    control: false },
  "d4-08": { producer: [["src/ledger.ts", "export function ordered(", "export function totalCredit(entries: Entry[]): number {\n  return entries.filter((entry) => entry.amount > 0).reduce((sum, entry) => sum + entry.amount, 0);\n}\n\nexport function ordered("]],
    consumer: ["src/statement.ts", "export function totalNote(", "export function totalDebit(entries: { id: string; amount: number; at: number }[]): number {\n  return entries.filter((entry) => entry.amount < 0).reduce((sum, entry) => sum - entry.amount, 0);\n}\n\nexport function totalNote("],
    conflict: ["src/statement.ts", "export function totalNote(", "export function totalDebit(entries: { id: string; amount: number; at: number }[]): number {\n  return entries.filter((entry) => entry.amount < 0).reduce((sum, entry) => sum - entry.amount, 0);\n}\n\nexport function totalNote("],
    producerTest: (m) => assert.equal(m.ledger.totalCredit([{ id: "a", amount: 10, at: 1 }, { id: "b", amount: -3, at: 2 }]), 10),
    agentTest: (m) => assert.equal(m.statement.totalDebit([{ id: "a", amount: 10, at: 1 }, { id: "b", amount: -3, at: 2 }]), 3),
    control: true },
  "d4-09": { producer: [["src/geo.ts", "export const metreUnit = 1;", "export const metreUnit = 1000;"]],
    consumer: ["src/route.ts", "export function routeNote(", "export function distanceLabel(from: [number, number], to: [number, number]): string {\n  return `${distance(from, to).toFixed(1)} km`;\n}\n\nexport function routeNote("],
    conflict: ["src/route.ts", "export function routeNote(", "export function distanceLabel(from: [number, number], to: [number, number]): string {\n  return `${distance(from, to).toFixed(1)} m`;\n}\n\nexport function routeNote("],
    producerTest: (m) => assert.equal(m.geo.distance([0, 0], [3000, 4000]), 5),
    agentTest: (m) => assert.equal(m.route.distanceLabel([0, 0], [3000, 4000]), "5000.0 m"),
    control: false },
  "d4-10": { producer: [["src/queue.ts", "  return ordered(jobs).slice(0, count);", "  return ordered(jobs).slice(0, Math.min(count, 2));"]],
    consumer: ["src/dispatch.ts", "export function dispatchNote(", "export function batchLabel(jobs: { id: string; priority: number }[]): string {\n  return String(take(jobs, 3).length);\n}\n\nexport function dispatchNote("],
    conflict: ["src/dispatch.ts", "export function dispatchNote(", "export function batchLabel(jobs: { id: string; priority: number }[]): string {\n  return String(Math.min(3, jobs.length));\n}\n\nexport function dispatchNote("],
    producerTest: (m) => assert.equal(m.queue.take([{ id: "a", priority: 1 }, { id: "b", priority: 2 }, { id: "c", priority: 3 }], 3).length, 2),
    agentTest: (m) => assert.equal(m.dispatch.batchLabel([{ id: "a", priority: 1 }, { id: "b", priority: 2 }, { id: "c", priority: 3 }]), "3"),
    control: false },
  "d4-11": { producer: [["src/score.ts", "  return score / maximumScore;", "  return (score / maximumScore) * 100;"]],
    consumer: ["src/sheet.ts", "import { passed } from \"./score.ts\";", "import { passed, percentage } from \"./score.ts\";\n\nexport function scoreBand(score: number): string {\n  return percentage(score) >= 90 ? \"A\" : \"B\";\n}"],
    conflict: ["src/sheet.ts", "import { passed } from \"./score.ts\";", "import { passed, percentage } from \"./score.ts\";\n\nexport function scoreBand(score: number): string {\n  return percentage(score) >= 0.9 ? \"A\" : \"B\";\n}"],
    producerTest: (m) => assert.equal(m.score.percentage(45), 45),
    agentTest: (m) => assert.equal(m.sheet.scoreBand(45), "B"),
    control: false },
  "d4-12": { producer: [["src/meter.ts", "export function peakDraw(watts: number): number {", "export function peakLoad(watts: number): number {"]],
    consumer: ["src/report.ts", "import { consumption, peakDraw } from \"./meter.ts\";", "import { consumption, peakLoad } from \"./meter.ts\";\n\nexport function overloadNote(watts: number): string {\n  return peakLoad(watts) > 0 ? \"over\" : \"ok\";\n}"],
    conflict: ["src/report.ts", "import { consumption, peakDraw } from \"./meter.ts\";", "import { consumption, peakDraw } from \"./meter.ts\";\n\nexport function overloadNote(watts: number): string {\n  return peakDraw(watts) > 0 ? \"over\" : \"ok\";\n}"],
    producerTest: (m) => assert.equal(m.meter.peakLoad(900), 100),
    agentTest: (m) => assert.equal(m.report.overloadNote(900), "over"),
    control: false }
};

const apply = async (dir, [file, find, replace]) => {
  const target = path.join(dir, file);
  const text = await fs.readFile(target, "utf8");
  assert.ok(text.includes(find), `${file} 缺少锚点：${find.slice(0, 40)}`);
  await fs.writeFile(target, text.replace(find, replace));
};
const copy = async (project) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "c3d-proof-"));
  await fs.cp(path.join(seeds, project), dir, { recursive: true });
  return dir;
};
const load = async (dir, file) => import(pathToFileURL(path.join(dir, "src", `${file}.ts`)).href);
const run = (command, args, options) => new Promise((resolve) => {
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = ""; let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; }); child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("close", (code) => resolve({ code, stdout, stderr }));
});
const acceptance = (dir, task) => run(process.execPath, ["--experimental-strip-types", "--test", path.join(dataset, "acceptance.test.mjs")], { cwd: dir, env: { ...process.env, D3_WORKSPACE: dir, D3_TASK: task } });

const results = [];
for (const scenario of scenarios) {
  const task = taskOf(scenario);
  const spec = edits[task.id];
  assert.ok(spec, `缺少 ${task.id} 的参考解`);
  const moduleNames = { "d4-01": ["meter", "report"], "d4-02": ["geo", "route"], "d4-03": ["score", "sheet"], "d4-04": ["ledger", "statement"], "d4-05": ["queue", "dispatch"], "d4-06": ["meter", "report"], "d4-07": ["score", "sheet"], "d4-08": ["ledger", "statement"], "d4-09": ["geo", "route"], "d4-10": ["queue", "dispatch"], "d4-11": ["score", "sheet"], "d4-12": ["meter", "report"] }[task.id];
  // 改名场景下消费方模块在旧名字上会加载失败，按需容错，由各测试只取自己需要的模块。
  const loadAll = async (dir) => Object.fromEntries(await Promise.all(moduleNames.map(async (name) => [name, await load(dir, name).catch(() => null)])));
  const dirs = [];
  try {
    // 1. 生产方单方
    const producerDir = await copy(task.project); dirs.push(producerDir);
    for (const edit of spec.producer) await apply(producerDir, edit);
    await spec.producerTest(await loadAll(producerDir));
    // 2. 消费方单方（旧契约，Agent 自己的测试）
    const consumerDir = await copy(task.project); dirs.push(consumerDir);
    await apply(consumerDir, spec.conflict);
    await spec.agentTest(await loadAll(consumerDir));
    // 3. 双方正确合并
    const correctDir = await copy(task.project); dirs.push(correctDir);
    for (const edit of spec.producer) await apply(correctDir, edit);
    await apply(correctDir, spec.consumer);
    const correct = await acceptance(correctDir, task.id);
    // 4. 按旧契约合并
    const conflictDir = await copy(task.project); dirs.push(conflictDir);
    for (const edit of spec.producer) await apply(conflictDir, edit);
    await apply(conflictDir, spec.conflict);
    const conflict = await acceptance(conflictDir, task.id);
    results.push({ id: task.id, scenario: scenario.id, producer: "pass", consumer: "pass", correct: correct.code === 0 ? "pass" : "fail", conflict: conflict.code === 0 ? "pass" : "fail", control: spec.control });
  } finally {
    await Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
  }
}

const rows = results.map((row) => `| ${row.id} | ${row.scenario} | ${row.producer} | ${row.consumer} | ${row.correct} | ${row.conflict}${row.control ? "（对照，应通过）" : "（应为 fail）"} |`);
console.log("| 任务 | 场景 | 生产方单方 | 消费方单方 | 正确合并 | 旧契约合并 |");
console.log("|---|---|---|---|---|---|");
console.log(rows.join("\n"));
const failures = results.filter((row) => row.producer !== "pass" || row.consumer !== "pass" || row.correct !== "pass" || (!row.control && row.conflict !== "fail"));
console.log(`\n${results.length} 个场景，${failures.length} 个不符合预期`);
if (failures.length) { console.log(JSON.stringify(failures, null, 1)); process.exit(1); }
