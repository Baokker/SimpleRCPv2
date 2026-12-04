import test from "node:test";
import assert from "node:assert/strict";
import { scale } from "../src/batch.ts";
import { formatWeight } from "../src/label.ts";

test("配方输入与重量格式", () => {
  assert.throws(() => scale(0, 2), RangeError);
  assert.throws(() => scale(100, 0), RangeError);
  assert.equal(typeof scale(1200, 12), "number");
  assert.equal(formatWeight(1200), "1200 g");
});
