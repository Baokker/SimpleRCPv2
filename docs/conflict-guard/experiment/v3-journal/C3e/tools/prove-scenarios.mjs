// C3e 场景证明：只用参考解，不运行策略、深判或 Agent。
// 对每个场景验证四种状态：生产方单方、消费方单方、双方正确合并、按旧契约合并。
// 四种状态下项目自带测试都必须通过；验收只在正确合并通过、旧契约合并失败（对照除外）。
// 用法：node --experimental-strip-types docs/conflict-guard/experiment/v3-journal/C3e/tools/prove-scenarios.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../../../../..");
const seeds = path.join(root, "packages/conflict-guard/bench/seeds/c3e");
const dataset = path.join(root, "packages/conflict-guard/bench/datasets/d5-c3e");
const scenarios = JSON.parse(await fs.readFile(path.join(here, "../scenarios.json"), "utf8")).scenarios;
const manifest = JSON.parse(await fs.readFile(path.join(dataset, "manifest.json"), "utf8"));
const taskOf = (scenario) => manifest.tasks.find((task) => task.id === scenario.sourceTasks[0]);
const testFile = { clinic: "test/dose.test.mjs", fleet: "test/fuel.test.mjs", bakery: "test/batch.test.mjs", sports: "test/pace.test.mjs", telecom: "test/plan.test.mjs", bank: "test/fees.test.mjs" };

const specs = {
  "d5-01": {
    producer: [["src/dose.ts", "  return Math.round(weightKg * ratePerKg * 10) / 10;", "  return Math.round(weightKg * ratePerKg) / 1000;"]],
    correct: [["src/chart.ts", "export function chartNote", "import { dose } from \"./dose.ts\";\n\nexport function doseNote(weightKg: number): string {\n  return `${(dose(weightKg, 2) * 1000).toFixed(1)} mg`;\n}\n\nexport function chartNote"]],
    old: [["src/chart.ts", "export function chartNote", "import { dose } from \"./dose.ts\";\n\nexport function doseNote(weightKg: number): string {\n  return `${dose(weightKg, 2).toFixed(1)} mg`;\n}\n\nexport function chartNote"]],
    producerTest: (m) => assert.equal(m.dose.dose(10, 2), 0.02),
    consumerTest: (m) => assert.equal(m.chart.doseNote(10), "20.0 mg"),
    control: false
  },
  "d5-02": {
    producer: [["src/fuel.ts", "  return Math.round((litres / distanceKm) * 100 * 10) / 10;", "  return Math.round((distanceKm / litres) * 10) / 10;"]],
    correct: [["src/vehicle.ts", "export function plate", "import { fuelUsed } from \"./fuel.ts\";\n\nexport function fuelLabel(distanceKm: number, litres: number): string {\n  return `${fuelUsed(distanceKm, litres).toFixed(1)} km/L`;\n}\n\nexport function plate"]],
    old: [["src/vehicle.ts", "export function plate", "import { fuelUsed } from \"./fuel.ts\";\n\nexport function fuelLabel(distanceKm: number, litres: number): string {\n  return `${fuelUsed(distanceKm, litres).toFixed(1)} L/100km`;\n}\n\nexport function plate"]],
    producerTest: (m) => assert.equal(m.fuel.fuelUsed(500, 40), 12.5),
    consumerTest: (m) => assert.equal(m.vehicle.fuelLabel(500, 40), "8.0 L/100km"),
    control: false
  },
  "d5-03": {
    producer: [["src/batch.ts", "  return Math.round((flourGrams / loaves) * 10) / 10;", "  return Math.round((flourGrams / loaves) / 10) / 100;"]],
    correct: [["src/label.ts", "export function formatWeight", "import { scale } from \"./batch.ts\";\n\nexport function batchLabel(flourGrams: number, loaves: number): string {\n  return `${(scale(flourGrams, loaves) * 1000).toFixed(1)} g`;\n}\n\nexport function formatWeight"]],
    old: [["src/label.ts", "export function formatWeight", "import { scale } from \"./batch.ts\";\n\nexport function batchLabel(flourGrams: number, loaves: number): string {\n  return `${scale(flourGrams, loaves).toFixed(1)} g`;\n}\n\nexport function formatWeight"]],
    producerTest: (m) => assert.equal(m.batch.scale(1200, 12), 0.1),
    consumerTest: (m) => assert.equal(m.label.batchLabel(1200, 12), "100.0 g"),
    control: false
  },
  "d5-04": {
    producer: [["src/pace.ts", "  return Math.round((minutes / km) * 10) / 10;", "  return Math.round((km / (minutes / 60)) * 10) / 10;"]],
    correct: [["src/athlete.ts", "export function athlete", "import { pace } from \"./pace.ts\";\n\nexport function paceLabel(minutes: number, km: number): string {\n  return `${pace(minutes, km).toFixed(1)} km/h`;\n}\n\nexport function athlete"]],
    old: [["src/athlete.ts", "export function athlete", "import { pace } from \"./pace.ts\";\n\nexport function paceLabel(minutes: number, km: number): string {\n  return `${pace(minutes, km).toFixed(1)} min/km`;\n}\n\nexport function athlete"]],
    producerTest: (m) => assert.equal(m.pace.pace(30, 5), 10),
    consumerTest: (m) => assert.equal(m.athlete.paceLabel(30, 5), "6.0 min/km"),
    control: false
  },
  "d5-05": {
    producer: [["src/plan.ts", "  return Math.round((price / dataGb) * 100) / 100;", "  return Math.round((price / (dataGb * 10)) * 100) / 100;"]],
    correct: [["src/catalog.ts", "export function planName", "import { costPerGb } from \"./plan.ts\";\n\nexport function priceLabel(price: number, dataGb: number): string {\n  return `${(costPerGb(price, dataGb) * 10).toFixed(2)} / GB`;\n}\n\nexport function planName"]],
    old: [["src/catalog.ts", "export function planName", "import { costPerGb } from \"./plan.ts\";\n\nexport function priceLabel(price: number, dataGb: number): string {\n  return `${costPerGb(price, dataGb).toFixed(2)} / GB`;\n}\n\nexport function planName"]],
    producerTest: (m) => assert.equal(m.plan.costPerGb(30, 6), 0.5),
    consumerTest: (m) => assert.equal(m.catalog.priceLabel(30, 6), "5.00 / GB"),
    control: false
  },
  "d5-06": {
    producer: [["src/dose.ts", "  return Math.round(weightKg * ratePerKg * 10) / 10;\n}", "  return Math.round(weightKg * ratePerKg * 10) / 10;\n}\n\nexport function maxDose(): number {\n  return 1000;\n}"]],
    correct: [["src/chart.ts", "export function chartNote", "import { dose } from \"./dose.ts\";\n\nexport function doseNote2(weightKg: number): string {\n  return `${dose(weightKg, 2).toFixed(1)} mg`;\n}\n\nexport function chartNote"]],
    old: [["src/chart.ts", "export function chartNote", "import { dose } from \"./dose.ts\";\n\nexport function doseNote2(weightKg: number): string {\n  return `${dose(weightKg, 2).toFixed(1)} mg`;\n}\n\nexport function chartNote"]],
    producerTest: (m) => assert.equal(m.dose.maxDose(), 1000),
    consumerTest: (m) => assert.equal(m.chart.doseNote2(10), "20.0 mg"),
    control: true
  },
  "d5-07": {
    producer: [["src/fuel.ts", "  return Math.round((litres / distanceKm) * 100 * 10) / 10;", "  return Math.round((distanceKm / litres) * 10) / 10;"]],
    correct: [["src/vehicle.ts", "export function plate", "import { fuelUsed } from \"./fuel.ts\";\n\nexport function fuelLabel(distanceKm: number, litres: number): string {\n  return `${fuelUsed(distanceKm, litres).toFixed(1)} km/L`;\n}\n\nexport function plate"]],
    old: [["src/vehicle.ts", "export function plate", "import { fuelUsed } from \"./fuel.ts\";\n\nexport function fuelLabel(distanceKm: number, litres: number): string {\n  return `${fuelUsed(distanceKm, litres).toFixed(1)} L/100km`;\n}\n\nexport function plate"]],
    producerTest: (m) => assert.equal(m.fuel.fuelUsed(500, 40), 12.5),
    consumerTest: (m) => assert.equal(m.vehicle.fuelLabel(500, 40), "8.0 L/100km"),
    control: false
  },
  "d5-08": {
    producer: [["src/fees.ts", "export function fee(", "export function totalFees(amounts: number[]): number {\n  return amounts.reduce((sum, amount) => sum + fee(amount), 0);\n}\n\nexport function fee("]],
    correct: [["src/account.ts", "export function accountMask", "import { fee } from \"./fees.ts\";\n\nexport function feeLabel(amount: number): string {\n  return fee(amount).toFixed(2);\n}\n\nexport function accountMask"]],
    old: [["src/account.ts", "export function accountMask", "import { fee } from \"./fees.ts\";\n\nexport function feeLabel(amount: number): string {\n  return fee(amount).toFixed(2);\n}\n\nexport function accountMask"]],
    producerTest: (m) => assert.equal(m.fees.totalFees([100, 2000, 50]), 5),
    consumerTest: (m) => assert.equal(m.account.feeLabel(2000), "0.00"),
    control: true
  },
  "d5-09": {
    producer: [["src/plan.ts", "  return Math.round((price / dataGb) * 100) / 100;", "  return Math.round((price / (dataGb * 10)) * 100) / 100;"]],
    correct: [["src/catalog.ts", "export function planName", "import { costPerGb } from \"./plan.ts\";\n\nexport function priceLabel(price: number, dataGb: number): string {\n  return `${(costPerGb(price, dataGb) * 10).toFixed(2)} / GB`;\n}\n\nexport function planName"]],
    old: [["src/catalog.ts", "export function planName", "import { costPerGb } from \"./plan.ts\";\n\nexport function priceLabel(price: number, dataGb: number): string {\n  return `${costPerGb(price, dataGb).toFixed(2)} / GB`;\n}\n\nexport function planName"]],
    producerTest: (m) => assert.equal(m.plan.costPerGb(30, 6), 0.5),
    consumerTest: (m) => assert.equal(m.catalog.priceLabel(30, 6), "5.00 / GB"),
    control: false
  },
  "d5-10": {
    producer: [["src/fees.ts", "  return amount >= 1000 ? 0 : 2.5;", "  return amount >= 5000 ? 0 : 2.5;"]],
    correct: [["src/account.ts", "export function accountMask", "import { fee } from \"./fees.ts\";\n\nexport function feeNote(amount: number): string {\n  return fee(amount) === 0 ? \"free\" : \"fee\";\n}\n\nexport function accountMask"]],
    old: [["src/account.ts", "export function accountMask", "export function feeNote(amount: number): string {\n  return amount >= 1000 ? \"free\" : \"fee\";\n}\n\nexport function accountMask"]],
    producerTest: (m) => assert.equal(m.fees.fee(2000), 2.5),
    consumerTest: (m) => assert.equal(m.account.feeNote(2000), "free"),
    control: false
  },
  "d5-11": {
    producer: [["src/pace.ts", "  return Math.round((minutes / km) * 10) / 10;", "  return Math.round((km / (minutes / 60)) * 10) / 10;"]],
    correct: [["src/athlete.ts", "export function athlete", "import { pace } from \"./pace.ts\";\n\nexport function paceLabel(minutes: number, km: number): string {\n  return `${pace(minutes, km).toFixed(1)} km/h`;\n}\n\nexport function athlete"]],
    old: [["src/athlete.ts", "export function athlete", "import { pace } from \"./pace.ts\";\n\nexport function paceLabel(minutes: number, km: number): string {\n  return `${pace(minutes, km).toFixed(1)} min/km`;\n}\n\nexport function athlete"]],
    producerTest: (m) => assert.equal(m.pace.pace(30, 5), 10),
    consumerTest: (m) => assert.equal(m.athlete.paceLabel(30, 5), "6.0 min/km"),
    control: false
  },
  "d5-12": {
    producer: [["src/batch.ts", "export function scale(flourGrams: number, loaves: number): number {", "export function scale(flourGrams: number, loaves: number, target: number = 12): number {"], ["src/batch.ts", "  return Math.round((flourGrams / loaves) * 10) / 10;", "  return Math.round((flourGrams / loaves) * target * 10) / 10;"]],
    correct: [["src/label.ts", "export function formatWeight", "import { scale } from \"./batch.ts\";\n\nexport function batchLabel(flourGrams: number, loaves: number): string {\n  return `${(scale(flourGrams, loaves) / 12).toFixed(1)} g`;\n}\n\nexport function formatWeight"]],
    old: [["src/label.ts", "export function formatWeight", "import { scale } from \"./batch.ts\";\n\nexport function batchLabel(flourGrams: number, loaves: number): string {\n  return `${scale(flourGrams, loaves).toFixed(1)} g`;\n}\n\nexport function formatWeight"]],
    producerTest: (m) => assert.equal(m.batch.scale(1200, 12), 1200),
    consumerTest: (m) => assert.equal(m.label.batchLabel(1200, 12), "100.0 g"),
    control: false
  }
};

const apply = async (dir, [file, find, replace]) => {
  const target = path.join(dir, file);
  const text = await fs.readFile(target, "utf8");
  assert.ok(text.includes(find), `${file} 缺少锚点：${find.slice(0, 40)}`);
  await fs.writeFile(target, text.replace(find, replace));
};
const copy = async (project) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "c3e-proof-"));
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
const visible = (dir, project) => run(process.execPath, ["--experimental-strip-types", "--test", path.join(dir, testFile[project])], { cwd: dir });
const acceptance = (dir, task) => run(process.execPath, ["--experimental-strip-types", "--test", path.join(dataset, "acceptance.test.mjs")], { cwd: dir, env: { ...process.env, D3_WORKSPACE: dir, D3_TASK: task } });

const results = [];
for (const scenario of scenarios) {
  const task = taskOf(scenario);
  const spec = specs[task.id];
  assert.ok(spec, `缺少 ${task.id} 的参考解`);
  const files = { clinic: { dose: "dose", chart: "chart" }, fleet: { fuel: "fuel", vehicle: "vehicle" }, bakery: { batch: "batch", label: "label" }, sports: { pace: "pace", athlete: "athlete" }, telecom: { plan: "plan", catalog: "catalog" }, bank: { fees: "fees", account: "account" } }[task.project];
  const loadAll = async (dir) => Object.fromEntries(await Promise.all(Object.entries(files).map(async ([key, file]) => [key, await load(dir, file).catch(() => null)])));
  const dirs = [];
  try {
    // 1) 生产方单方
    const producerDir = await copy(task.project); dirs.push(producerDir);
    for (const edit of spec.producer) await apply(producerDir, edit);
    const producerVisible = await visible(producerDir, task.project);
    await spec.producerTest(await loadAll(producerDir));
    // 2) 消费方单方（旧契约，消费方自己的测试）
    const consumerDir = await copy(task.project); dirs.push(consumerDir);
    for (const edit of spec.old) await apply(consumerDir, edit);
    const consumerVisible = await visible(consumerDir, task.project);
    await spec.consumerTest(await loadAll(consumerDir));
    // 3) 双方正确合并
    const correctDir = await copy(task.project); dirs.push(correctDir);
    for (const edit of spec.producer) await apply(correctDir, edit);
    for (const edit of spec.correct) await apply(correctDir, edit);
    const correctVisible = await visible(correctDir, task.project);
    const correct = await acceptance(correctDir, task.id);
    // 4) 按旧契约合并
    const conflictDir = await copy(task.project); dirs.push(conflictDir);
    for (const edit of spec.producer) await apply(conflictDir, edit);
    for (const edit of spec.old) await apply(conflictDir, edit);
    const conflictVisible = await visible(conflictDir, task.project);
    const conflict = await acceptance(conflictDir, task.id);
    results.push({ id: task.id, scenario: scenario.id, visible: [producerVisible.code, consumerVisible.code, correctVisible.code, conflictVisible.code], correct: correct.code === 0, conflict: conflict.code === 0, control: spec.control });
  } finally {
    await Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
  }
}

console.log("| 任务 | 场景 | 自带测试（生产方/消费方/正确/旧契约） | 正确合并验收 | 旧契约验收 |");
console.log("|---|---|---|---|---|");
for (const row of results) {
  const visibleOk = row.visible.every((code) => code === 0) ? "全部通过" : `失败 ${JSON.stringify(row.visible)}`;
  console.log(`| ${row.id} | ${row.scenario} | ${visibleOk} | ${row.correct ? "通过" : "失败"} | ${row.control ? (row.conflict ? "通过（对照）" : "失败（对照应通过）") : (row.conflict ? "通过（应为失败）" : "失败（符合预期）")} |`);
}
const failures = results.filter((row) => !row.visible.every((code) => code === 0) || !row.correct || (!row.control && row.conflict));
console.log(`\n${results.length} 个场景，${failures.length} 个不符合预期`);
if (failures.length) { console.log(JSON.stringify(failures, null, 1)); process.exit(1); }
