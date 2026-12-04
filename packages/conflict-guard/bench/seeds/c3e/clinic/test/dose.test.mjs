import test from "node:test";
import assert from "node:assert/strict";
import { dose } from "../src/dose.ts";
import { chartNote } from "../src/chart.ts";

test("剂量输入与病历格式", () => {
  assert.throws(() => dose(0, 2), RangeError);
  assert.throws(() => dose(10, -1), RangeError);
  assert.equal(typeof dose(10, 2), "number");
  assert.equal(chartNote("  li  "), "LI");
});
