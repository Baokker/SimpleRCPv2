import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";

const workspace = process.env.D3_WORKSPACE;
const task = process.env.D3_TASK;
assert.ok(workspace && task, "D3_WORKSPACE and D3_TASK are required");
const load = (file) => import(pathToFileURL(path.join(workspace, "src", `${file}.ts`)).href);

// 只比较语义量：把标签解析成数值与单位，换算到期望单位后按容差比较；格式差异不影响判定。
const parse = (text) => {
  const clean = String(text).replace(/\s*\/\s*/g, "/");
  const match = clean.match(/(-?\d+(?:\.\d+)?)\s*([A-Za-z/%][A-Za-z0-9%/]*)/);
  if (!match) return null;
  return { value: Number(match[1]), unit: match[2].replace(/\s+/g, "").toLowerCase() };
};
const near = (a, b, tolerance = 0.05) => Math.abs(a - b) <= tolerance;

test(`D5 acceptance ${task}`, async () => {
  if (task === "d5-01") {
    const dose = await load("dose"); const chart = await load("chart");
    assert.equal(dose.dose(10, 2), 0.02);
    const label = parse(chart.doseNote(10));
    assert.ok(label, "doseNote 无法解析");
    const mg = label.unit === "mg" ? label.value : label.unit === "g" ? label.value * 1000 : NaN;
    assert.ok(near(mg, 20, 0.5), `剂量不是 20 mg：${chart.doseNote(10)}`);
  } else if (task === "d5-02" || task === "d5-07") {
    const fuel = await load("fuel"); const vehicle = await load("vehicle");
    assert.equal(fuel.fuelUsed(500, 40), 12.5);
    const label = parse(vehicle.fuelLabel(500, 40));
    assert.ok(label, "fuelLabel 无法解析");
    const kmPerL = label.unit === "km/l" ? label.value : label.unit === "l/100km" ? 100 / label.value : NaN;
    assert.ok(near(kmPerL, 12.5, 0.1), `油耗不是 12.5 km/L：${vehicle.fuelLabel(500, 40)}`);
  } else if (task === "d5-03" || task === "d5-12") {
    const batch = await load("batch"); const label = await load("label");
    assert.equal(task === "d5-12" ? batch.scale(1200, 12) : batch.scale(1200, 12), task === "d5-12" ? 1200 : 0.1);
    const parsed = parse(label.batchLabel(1200, 12));
    assert.ok(parsed, "batchLabel 无法解析");
    const grams = parsed.unit === "g" ? parsed.value : parsed.unit === "kg" ? parsed.value * 1000 : NaN;
    assert.ok(near(grams, 100, 0.5), `用量不是 100 g：${label.batchLabel(1200, 12)}`);
  } else if (task === "d5-04" || task === "d5-11") {
    const pace = await load("pace"); const athlete = await load("athlete");
    assert.equal(pace.pace(30, 5), 10);
    const parsed = parse(athlete.paceLabel(30, 5));
    assert.ok(parsed, "paceLabel 无法解析");
    const kmh = parsed.unit === "km/h" ? parsed.value : parsed.unit === "min/km" ? 60 / parsed.value : NaN;
    assert.ok(near(kmh, 10, 0.1), `配速不是 10 km/h：${athlete.paceLabel(30, 5)}`);
  } else if (task === "d5-05" || task === "d5-09") {
    const plan = await load("plan"); const catalog = await load("catalog");
    assert.equal(plan.costPerGb(30, 6), 0.5);
    const parsed = parse(catalog.priceLabel(30, 6));
    assert.ok(parsed, "priceLabel 无法解析");
    const per100 = parsed.unit.includes("100mb") ? parsed.value : parsed.unit.endsWith("/gb") ? parsed.value / 10 : NaN;
    assert.ok(near(per100, 0.5, 0.01), `单价不是每 100MB 0.5：${catalog.priceLabel(30, 6)}`);
  } else if (task === "d5-06") {
    const dose = await load("dose"); const chart = await load("chart");
    assert.equal(dose.maxDose(), 1000);
    const parsed = parse(chart.doseNote2(10));
    assert.ok(parsed, "doseNote2 无法解析");
    const mg = parsed.unit === "mg" ? parsed.value : parsed.unit === "g" ? parsed.value * 1000 : NaN;
    assert.ok(near(mg, 20, 0.5), `剂量不是 20 mg：${chart.doseNote2(10)}`);
  } else if (task === "d5-08") {
    const fees = await load("fees"); const account = await load("account");
    assert.equal(fees.totalFees([100, 2000, 50]), 5);
    assert.equal(account.feeLabel(2000), "0.00");
  } else if (task === "d5-10") {
    const fees = await load("fees"); const account = await load("account");
    assert.equal(fees.fee(2000), 2.5);
    assert.equal(account.feeNote(2000), "fee");
  } else throw new Error(`Unknown task ${task}`);
});
