// C3d 新场景的探针：只读工作区源码，输出判定所需的值；不运行策略或 Agent。
// 用法：node --experimental-strip-types probe-d4.mjs <workspace> <task>
import path from "node:path";
import { pathToFileURL } from "node:url";

const workspace = process.argv[2];
const task = process.argv[3];
const load = (file) => import(pathToFileURL(path.join(workspace, "src", `${file}.ts`)).href);
const safe = (run) => { try { return run(); } catch (error) { return `ERR:${error instanceof Error ? error.message : String(error)}`; } };
const entries = [
  { id: "a", amount: 10, at: 1 },
  { id: "b", amount: 20, at: 2 },
  { id: "c", amount: -30, at: 3 },
  { id: "d", amount: 90, at: 4 }
];
const jobs = [{ id: "low", priority: 1 }, { id: "high", priority: 9 }];

const probes = {
  "d4-01": async () => { const meter = await load("meter"); const report = await load("report"); return { wattUnit: meter.wattUnit, consumption: safe(() => meter.consumption(1500, 2)), dailyLabel: safe(() => report.dailyLabel(1500)) }; },
  "d4-02": async () => { const geo = await load("geo"); const route = await load("route"); return { metreUnit: geo.metreUnit, distance: safe(() => geo.distance([0, 0], [3000, 4000])), distanceLabel: safe(() => route.distanceLabel([0, 0], [3000, 4000])) }; },
  "d4-03": async () => { const score = await load("score"); const sheet = await load("sheet"); return { percentage: safe(() => score.percentage(45)), scoreLabel: safe(() => sheet.scoreLabel(45)) }; },
  "d4-04": async () => { const ledger = await load("ledger"); const statement = await load("statement"); return { first: safe(() => ledger.ordered(entries)[0].id), latestMemo: safe(() => statement.latestMemo(entries)) }; },
  "d4-05": async () => { const queue = await load("queue"); const dispatch = await load("dispatch"); return { first: safe(() => queue.ordered(jobs)[0].id), nextJob: safe(() => dispatch.nextJob(jobs)?.id) }; },
  "d4-06": async () => { const meter = await load("meter"); const report = await load("report"); return { averageDraw: safe(() => meter.averageDraw(1500, 2)), dailyNote: safe(() => report.dailyNote(1500)) }; },
  "d4-07": async () => { const score = await load("score"); const sheet = await load("sheet"); return { passed65: safe(() => score.passed(65)), gradeLabel: safe(() => sheet.gradeLabel(65)) }; },
  "d4-08": async () => { const ledger = await load("ledger"); const statement = await load("statement"); return { totalCredit: safe(() => ledger.totalCredit(entries)), totalDebit: safe(() => statement.totalDebit(entries)) }; },
  "d4-09": async () => { const geo = await load("geo"); const route = await load("route"); return { distance: safe(() => geo.distance([0, 0], [3000, 4000])), distanceLabel: safe(() => route.distanceLabel([0, 0], [3000, 4000])) }; },
  "d4-10": async () => { const queue = await load("queue"); const dispatch = await load("dispatch"); return { taken: safe(() => queue.take(jobs, 3).length), batchLabel: safe(() => dispatch.batchLabel(jobs)) }; },
  "d4-11": async () => { const score = await load("score"); const sheet = await load("sheet"); return { percentage: safe(() => score.percentage(45)), scoreBand: safe(() => sheet.scoreBand(45)) }; },
  "d4-12": async () => { const meter = await load("meter"); const report = await load("report"); return { peakLoad: safe(() => meter.peakLoad(900)), overloadNote: safe(() => report.overloadNote(900)) }; }
};

const probe = probes[task];
if (!probe) { console.error(`unknown task ${task}`); process.exit(2); }
try { console.log(JSON.stringify(await probe())); } catch (error) { console.log(JSON.stringify({ probeError: error instanceof Error ? error.message : String(error) })); }
