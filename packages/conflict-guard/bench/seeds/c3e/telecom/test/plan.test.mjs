import test from "node:test";
import assert from "node:assert/strict";
import { costPerGb } from "../src/plan.ts";
import { planName } from "../src/catalog.ts";

test("套餐输入与名称格式", () => {
  assert.throws(() => costPerGb(-1, 6), RangeError);
  assert.throws(() => costPerGb(30, 0), RangeError);
  assert.equal(typeof costPerGb(30, 6), "number");
  assert.equal(planName(" pro "), "PRO");
});
