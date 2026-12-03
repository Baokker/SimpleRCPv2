import test from "node:test";
import assert from "node:assert/strict";
import { maximumScore, passed, percentage } from "../src/score.ts";
import { sheetNote } from "../src/sheet.ts";

test("成绩基线", () => {
  assert.equal(maximumScore, 100);
  assert.equal(percentage(45), 0.45);
  assert.equal(passed(60), true);
  assert.equal(passed(59), false);
  assert.equal(sheetNote(59), "fail");
});
