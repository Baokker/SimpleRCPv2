import test from "node:test";
import assert from "node:assert/strict";
import { consumption, peakDraw } from "../src/meter.ts";
import { peakNote, usageNote } from "../src/report.ts";

test("计量基线", () => {
  assert.equal(consumption(1500, 2), 3000);
  assert.equal(peakDraw(900), 100);
  assert.equal(peakNote(900), "over");
  assert.equal(peakNote(700), "ok");
  assert.equal(usageNote(1500), "1500 Wh");
});
