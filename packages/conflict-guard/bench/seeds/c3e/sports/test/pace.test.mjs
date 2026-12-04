import test from "node:test";
import assert from "node:assert/strict";
import { pace } from "../src/pace.ts";
import { athlete } from "../src/athlete.ts";

test("配速输入与运动员名", () => {
  assert.throws(() => pace(0, 5), RangeError);
  assert.throws(() => pace(30, 0), RangeError);
  assert.equal(typeof pace(30, 5), "number");
  assert.equal(athlete("  Li Na "), "li na");
});
