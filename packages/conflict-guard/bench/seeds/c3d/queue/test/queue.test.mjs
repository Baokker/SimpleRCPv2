import test from "node:test";
import assert from "node:assert/strict";
import { ordered, take } from "../src/queue.ts";
import { dispatchNote } from "../src/dispatch.ts";

const jobs = [
  { id: "low", priority: 1 },
  { id: "high", priority: 9 }
];

test("队列基线", () => {
  assert.deepEqual(ordered(jobs).map((job) => job.id), ["low", "high"]);
  assert.equal(take(jobs)[0].id, "low");
  assert.equal(dispatchNote(jobs), "low");
});
