import test from "node:test";
import assert from "node:assert/strict";
import { fuelUsed } from "../src/fuel.ts";
import { plate } from "../src/vehicle.ts";

test("油耗输入与车牌格式", () => {
  assert.throws(() => fuelUsed(0, 10), RangeError);
  assert.throws(() => fuelUsed(100, -1), RangeError);
  assert.equal(typeof fuelUsed(500, 40), "number");
  assert.equal(plate(" ab 123 "), "AB123");
});
