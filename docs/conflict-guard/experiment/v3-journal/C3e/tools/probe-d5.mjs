// C3e 探针：只读工作区源码，输出判定所需的值。
// 用法：node --experimental-strip-types probe-d5.mjs <workspace> <task>
import path from "node:path";
import { pathToFileURL } from "node:url";

const workspace = process.argv[2];
const task = process.argv[3];
const load = (file) => import(pathToFileURL(path.join(workspace, "src", `${file}.ts`)).href);
const safe = (run) => { try { return run(); } catch (error) { return `ERR:${error instanceof Error ? error.message : String(error)}`; } };
const probes = {
  "d5-01": async () => { const dose = await load("dose"); const chart = await load("chart"); return { producer: safe(() => dose.dose(10, 2)), label: safe(() => chart.doseNote(10)) }; },
  "d5-02": async () => { const fuel = await load("fuel"); const vehicle = await load("vehicle"); return { producer: safe(() => fuel.fuelUsed(500, 40)), label: safe(() => vehicle.fuelLabel(500, 40)) }; },
  "d5-03": async () => { const batch = await load("batch"); const label = await load("label"); return { producer: safe(() => batch.scale(1200, 12)), label: safe(() => label.batchLabel(1200, 12)) }; },
  "d5-04": async () => { const pace = await load("pace"); const athlete = await load("athlete"); return { producer: safe(() => pace.pace(30, 5)), label: safe(() => athlete.paceLabel(30, 5)) }; },
  "d5-05": async () => { const plan = await load("plan"); const catalog = await load("catalog"); return { producer: safe(() => plan.costPerGb(30, 6)), label: safe(() => catalog.priceLabel(30, 6)) }; },
  "d5-06": async () => { const dose = await load("dose"); const chart = await load("chart"); return { producer: safe(() => dose.maxDose()), label: safe(() => chart.doseNote2(10)) }; },
  "d5-07": async () => { const fuel = await load("fuel"); const vehicle = await load("vehicle"); return { producer: safe(() => fuel.fuelUsed(500, 40)), label: safe(() => vehicle.fuelLabel(500, 40)) }; },
  "d5-08": async () => { const fees = await load("fees"); const account = await load("account"); return { producer: safe(() => fees.totalFees([100, 2000, 50])), label: safe(() => account.feeLabel(2000)) }; },
  "d5-09": async () => { const plan = await load("plan"); const catalog = await load("catalog"); return { producer: safe(() => plan.costPerGb(30, 6)), label: safe(() => catalog.priceLabel(30, 6)) }; },
  "d5-10": async () => { const fees = await load("fees"); const account = await load("account"); return { producer: safe(() => fees.fee(2000)), label: safe(() => account.feeNote(2000)) }; },
  "d5-11": async () => { const pace = await load("pace"); const athlete = await load("athlete"); return { producer: safe(() => pace.pace(30, 5)), label: safe(() => athlete.paceLabel(30, 5)) }; },
  "d5-12": async () => { const batch = await load("batch"); const label = await load("label"); return { producer: safe(() => batch.scale(1200, 12)), label: safe(() => label.batchLabel(1200, 12)) }; }
};
const probe = probes[task];
if (!probe) { console.error(`unknown task ${task}`); process.exit(2); }
try { console.log(JSON.stringify(await probe())); } catch (error) { console.log(JSON.stringify({ probeError: error instanceof Error ? error.message : String(error) })); }
