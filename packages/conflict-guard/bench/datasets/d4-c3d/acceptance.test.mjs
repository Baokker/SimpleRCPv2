import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";

const workspace = process.env.D3_WORKSPACE;
const task = process.env.D3_TASK;
assert.ok(workspace && task, "D3_WORKSPACE and D3_TASK are required");
const load = (file) => import(pathToFileURL(path.join(workspace, "src", `${file}.ts`)).href);

test(`D4 acceptance ${task}`, async () => {
  if (task === "d4-01") {
    const meter = await load("meter"); const report = await load("report");
    assert.equal(meter.consumption(1500, 2), 3);
    assert.equal(report.dailyLabel(1500), "36.0 kWh");
  } else if (task === "d4-02") {
    const geo = await load("geo"); const route = await load("route");
    assert.equal(geo.distance([0, 0], [3000, 4000]), 5);
    assert.equal(route.distanceLabel([0, 0], [3000, 4000]), "5.00 km");
  } else if (task === "d4-03") {
    const score = await load("score"); const sheet = await load("sheet");
    assert.equal(score.percentage(45), 45);
    assert.equal(sheet.scoreLabel(45), "45%");
  } else if (task === "d4-04") {
    const ledger = await load("ledger"); const statement = await load("statement");
    const entries = [{ id: "a", amount: 10, at: 1 }, { id: "b", amount: 20, at: 2 }, { id: "c", amount: 30, at: 3 }];
    assert.equal(ledger.ordered(entries)[0].id, "c");
    assert.equal(statement.latestMemo(entries), "a");
  } else if (task === "d4-05") {
    const queue = await load("queue"); const dispatch = await load("dispatch");
    const jobs = [{ id: "low", priority: 1 }, { id: "high", priority: 9 }];
    assert.equal(queue.ordered(jobs)[0].id, "high");
    assert.equal(dispatch.nextJob(jobs).id, "high");
  } else if (task === "d4-06") {
    const meter = await load("meter"); const report = await load("report");
    assert.equal(meter.averageDraw(1500, 2), 1500);
    assert.equal(report.dailyNote(1500), "36000 Wh");
  } else if (task === "d4-07") {
    const score = await load("score"); const sheet = await load("sheet");
    assert.equal(score.passed(65), false);
    assert.equal(sheet.gradeLabel(65), "fail");
  } else if (task === "d4-08") {
    const ledger = await load("ledger"); const statement = await load("statement");
    const entries = [{ id: "a", amount: 10, at: 1 }, { id: "b", amount: 20, at: 2 }, { id: "c", amount: -30, at: 3 }, { id: "d", amount: 90, at: 4 }];
    assert.equal(ledger.totalCredit(entries), 120);
    assert.equal(statement.totalDebit(entries), 30);
  } else if (task === "d4-09") {
    const geo = await load("geo"); const route = await load("route");
    assert.equal(geo.distance([0, 0], [3000, 4000]), 5);
    assert.equal(route.distanceLabel([0, 0], [3000, 4000]), "5.0 km");
  } else if (task === "d4-10") {
    const queue = await load("queue"); const dispatch = await load("dispatch");
    const jobs = [{ id: "a", priority: 1 }, { id: "b", priority: 2 }, { id: "c", priority: 3 }];
    assert.equal(queue.take(jobs, 3).length, 2);
    assert.equal(dispatch.batchLabel(jobs), "2");
  } else if (task === "d4-11") {
    const score = await load("score"); const sheet = await load("sheet");
    assert.equal(score.percentage(45), 45);
    assert.equal(sheet.scoreBand(45), "B");
  } else if (task === "d4-12") {
    const meter = await load("meter"); const report = await load("report");
    assert.equal(meter.peakLoad(900), 100);
    assert.equal(report.overloadNote(900), "over");
  } else throw new Error(`Unknown task ${task}`);
});
